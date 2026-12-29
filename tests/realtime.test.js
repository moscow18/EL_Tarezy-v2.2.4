// Live updates really arrive: the customer app's realtime client joins the
// shop's channel, the shop broadcasts a change, and the page hears it without
// asking for anything.
//
// This talks to the real cloud project with the app's own public anon key, so a
// pass means the whole path works: socket, channel, broadcast endpoint.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const { app, BrowserWindow } = require('electron');

const ROOT = path.join(__dirname, '..');
app.on('window-all-closed', () => {});

const CFG = (() => {
  const src = fs.readFileSync(path.join(ROOT, 'customer-app', 'config.js'), 'utf8');
  const url = (src.match(/supabaseUrl:\s*'([^']+)'/) || [])[1];
  const key = (src.match(/anonKey:\s*'([^']+)'/) || [])[1];
  const shopId = (src.match(/shopId:\s*'([^']+)'/) || [])[1];
  return { url, key, shopId };
})();

function broadcast(payload) {
  const u = new URL(CFG.url + '/realtime/v1/api/broadcast');
  const body = JSON.stringify({ messages: [{ topic: 'shop:' + CFG.shopId, event: 'change', payload: payload }] });
  return new Promise((resolve) => {
    const req = https.request({ hostname: u.hostname, path: u.pathname, method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: CFG.key, Authorization: 'Bearer ' + CFG.key,
        'Content-Length': Buffer.byteLength(body) } }, (res) => {
      let d = ''; res.on('data', c => d += c); res.on('end', () => resolve({ status: res.statusCode, body: d }));
    });
    req.on('error', (e) => resolve({ status: 0, body: e.message }));
    req.write(body); req.end();
  });
}

app.whenReady().then(async () => {
  let failed = null;
  try {
    assert.ok(CFG.url && CFG.key && CFG.shopId, 'config.js is missing the cloud settings');
    const page = path.join(os.tmpdir(), 'elt-realtime-page.html');
    fs.writeFileSync(page, '<!doctype html><meta charset="utf-8"><script src="file://' +
      path.join(ROOT, 'customer-app', 'realtime.js') + '"></script><body>ready</body>');

    const win = new BrowserWindow({ show: false, webPreferences: { nodeIntegration: false } });
    await win.loadFile(page);
    await new Promise(r => setTimeout(r, 300));

    const joined = await win.webContents.executeJavaScript(`
      window.__events = [];
      window.__rt = ElRealtime.create({
        url: ${JSON.stringify(CFG.url)}, key: ${JSON.stringify(CFG.key)},
        topic: 'shop:' + ${JSON.stringify(CFG.shopId)},
        onEvent: function (p) { window.__events.push(p); }
      });
      window.__rt.start();
      new Promise(function (done) {
        var tries = 0;
        var t = setInterval(function () {
          tries += 1;
          if (window.__rt.isJoined()) { clearInterval(t); done(true); }
          else if (tries > 40) { clearInterval(t); done(false); }
        }, 250);
      })`);

    if (!joined) {
      // Not fatal on its own: say it plainly, the app falls back to its own pull.
      throw new Error('the realtime socket did not join the shop channel (cloud refused or unreachable)');
    }

    const sent = await broadcast({ kind: 'test', at: Date.now() });
    assert.ok(sent.status >= 200 && sent.status < 300, 'the broadcast was refused: ' + sent.status + ' ' + sent.body);

    const got = await win.webContents.executeJavaScript(`
      new Promise(function (done) {
        var tries = 0;
        var t = setInterval(function () {
          tries += 1;
          if (window.__events.length) { clearInterval(t); done(window.__events[0]); }
          else if (tries > 40) { clearInterval(t); done(null); }
        }, 250);
      })`);

    assert.ok(got, 'the page never heard the broadcast');
    assert.strictEqual(got.kind, 'test');
    console.log('realtime ok: joined shop:' + CFG.shopId.slice(0, 8) + ' and received the broadcast in under 10s');
  } catch (e) { failed = e; }
  if (failed) { console.error('FAIL realtime: ' + failed.message); process.exitCode = 1; }
  app.quit();
});
