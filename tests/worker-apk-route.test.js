// The craftsman app has to install from the shop's own server: his phone opens
// http://<shop-lan>:3737/app.apk and taps install, no GitHub sign-in on a phone.
// The page that cannot use the camera offers exactly that link.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { createHandler } = require('../api-server');

function get(port, urlPath) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port, path: urlPath }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.setTimeout(4000, () => req.destroy(new Error('timeout')));
  });
}

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'apk-'));
  const apk = path.join(dir, 'El-Tarzy-Craftsman.apk');
  fs.writeFileSync(apk, Buffer.from('PK\u0003\u0004fake-apk-bytes'));

  const server = http.createServer(createHandler({}, { apkPath: apk }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;

  const ok = await get(port, '/app.apk');
  assert.strictEqual(ok.status, 200, 'app.apk did not serve, status ' + ok.status);
  assert.strictEqual(ok.headers['content-type'], 'application/vnd.android.package-archive');
  assert.ok(String(ok.headers['content-disposition'] || '').includes('El-Tarzy-Craftsman.apk'));
  assert.ok(ok.body.length > 0, 'app.apk served no bytes');
  server.close();

  const server2 = http.createServer(createHandler({}, { apkPath: path.join(dir, 'missing.apk') }));
  await new Promise((r) => server2.listen(0, '127.0.0.1', r));
  const miss = await get(server2.address().port, '/app.apk');
  assert.strictEqual(miss.status, 404, 'a missing apk must answer 404, not crash');
  server2.close();

  const page = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'apps', 'worker.html'), 'utf8');
  assert.ok(/href="\/app\.apk"/.test(page), 'the scanner screen does not offer the app');
  assert.ok(/isSecureContext/.test(page), 'the scanner no longer checks for a secure context');

  console.log('worker apk route ok: the shop serves the app, and the blocked camera points at it');
})().catch((e) => { console.log('TEST FAILED: ' + (e.stack || e.message)); process.exit(1); });
