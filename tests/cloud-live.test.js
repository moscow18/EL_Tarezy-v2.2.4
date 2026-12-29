// The shop's ear: a customer's message reaches the shop without the timer.
//
// The real cloud project is used for the socket (it is the only place that can
// answer), but the sync itself is stubbed, so this never pushes or pulls shop
// data. What is proved: the shop joins the shop's channel, hears a broadcast
// the customer app would send, and asks for a pull straight away.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');
const WebSocket = require('ws');
const { app } = require('electron');

const ROOT = path.join(__dirname, '..');
app.on('window-all-closed', () => {});

const CFG = JSON.parse(fs.readFileSync(path.join(ROOT, 'cloud-defaults.json'), 'utf8'));

setTimeout(() => { console.error('FAIL cloud-live: timed out at ' + (global.__step || 'start')); process.exit(1); }, 25000);

app.whenReady().then(async () => {
  let failed = null;
  let sync = null;
  let client = null;
  try {
    const db = new Database(':memory:');
    db.exec(fs.readFileSync(path.join(ROOT, 'database', 'schema.sql'), 'utf8'));
    const runSafe = (sql) => { try { db.exec(sql); } catch (e) {} };
    require('../database/sync-cloud').migrate(db, runSafe);
    sync = require('../cloud-sync').create(db, {});
    sync.setConfig({
      enabled: '1',
      cloud_url: CFG.cloud_url,
      anon_key: CFG.anon_key,
      shop_id: CFG.shop_id,
      sync_token: CFG.sync_token || ''
    });

    // Never touch shop data from a test: the pull is counted, not performed.
    let pulled = 0;
    sync.tick = () => { pulled += 1; };

    let heard = null;
    sync.onLiveChange = (p) => { heard = p; };
    global.__step = 'startLive';
    sync.startLive();
    console.log('step: live started');

    // The test client is the customer app: it joins the same channel and sends
    // the same frame the app sends after a message.
    const endpoint = String(CFG.cloud_url).replace(/^http/, 'ws').replace(/\/+$/, '') +
      '/realtime/v1/websocket?apikey=' + encodeURIComponent(CFG.anon_key) + '&vsn=1.0.0';
    const topic = 'realtime:shop:' + CFG.shop_id;
    client = new WebSocket(endpoint);
    const clientReady = new Promise((resolve) => {
      client.on('open', () => {
        client.send(JSON.stringify({ topic, event: 'phx_join', ref: '1',
          payload: { config: { broadcast: { self: false, ack: false }, presence: { key: '' }, postgres_changes: [] }, private: false, access_token: CFG.anon_key } }));
      });
      client.on('message', (raw) => { if (String(raw).indexOf('"status":"ok"') > -1) resolve(true); });
      client.on('error', () => resolve(false));
    });

    const joined = await new Promise((resolve) => {
      let tries = 0;
      const t = setInterval(() => {
        tries += 1;
        if (sync.ws && sync.ws.readyState === 1) { clearInterval(t); resolve(true); }
        else if (tries > 40) { clearInterval(t); resolve(false); }
      }, 250);
    });
    console.log('step: shop joined=' + joined);
    assert.ok(joined, 'the shop could not open its live socket');
    assert.ok(await clientReady, 'the test client could not join the channel');

    client.send(JSON.stringify({ topic, event: 'broadcast', ref: '2',
      payload: { type: 'broadcast', event: 'change', payload: { kind: 'chat' } } }));
    console.log('step: broadcast sent');

    const got = await new Promise((resolve) => {
      let tries = 0;
      const t = setInterval(() => {
        tries += 1;
        if (heard) { clearInterval(t); resolve(heard); }
        else if (tries > 40) { clearInterval(t); resolve(null); }
      }, 250);
    });
    assert.ok(got, 'the shop never heard the customer app');
    assert.strictEqual(got.kind, 'chat');

    const kicked = await new Promise((resolve) => {
      let tries = 0;
      const t = setInterval(() => {
        tries += 1;
        if (pulled > 0) { clearInterval(t); resolve(true); }
        else if (tries > 20) { clearInterval(t); resolve(false); }
      }, 250);
    });
    assert.ok(kicked, 'the shop did not pull after hearing the change');
    console.log('cloud-live ok: shop heard the customer app and pulled at once');
  } catch (e) { failed = e; }
  if (client) { try { client.close(); } catch (e) {} }
  if (sync) { try { sync.stopLive(); } catch (e) {} }
  if (failed) { console.error('FAIL cloud-live: ' + failed.message); process.exitCode = 1; }
  app.quit();
});
