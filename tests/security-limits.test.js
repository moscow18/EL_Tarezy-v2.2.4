// The shop's local API has to refuse a script, and still serve a phone.
// Runs against an in-memory DB with dummy data only.
const Database = require('better-sqlite3');
const fs = require('fs');
const http = require('http');
const assert = require('assert');
const v14 = require('../database/redesign-v14');
const { createHandler } = require('../api-server');

const db = new Database(':memory:');
db.pragma('foreign_keys = ON');
db.exec(fs.readFileSync(__dirname + '/../database/schema.sql', 'utf8'));
const runSafe = s => { try { db.exec(s); } catch (e) {} };
runSafe('ALTER TABLE invoices ADD COLUMN tailor_id INTEGER REFERENCES employees(id)');
runSafe("ALTER TABLE invoices ADD COLUMN status TEXT DEFAULT 'تحت الشغل'");
v14.migrate(db, runSafe);

const server = http.createServer(createHandler(db, { onNotify: () => {} }));
function call(method, path, body, token) {
  return new Promise((ok, no) => {
    const r = http.request({ port: server.address().port, path, method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) } },
      res => { let d = ''; res.on('data', c => d += c); res.on('end', () => ok({ s: res.statusCode, j: (() => { try { return JSON.parse(d || '{}'); } catch (e) { return {}; } })() })); });
    r.on('error', no);
    r.end(body ? JSON.stringify(body) : undefined);
  });
}

server.listen(0, async () => {
  try {
    // A real customer still gets through: sign up, log in, see the orders, send one message.
    const su = await call('POST', '/api/customer/signup', { name: 'أحمد', phone: '01000000001', password: 'pass123' });
    assert.strictEqual(su.s, 200, 'a first signup must work');
    assert.ok(su.j.token);
    const lg = await call('POST', '/api/customer/login', { phone: '01000000001', password: 'pass123' });
    assert.strictEqual(lg.s, 200, 'the right password must work');
    const ord = await call('GET', '/api/customer/orders', null, lg.j.token);
    assert.strictEqual(ord.s, 200);
    const one = await call('POST', '/api/customer/chat', { body: 'مرحبا' }, lg.j.token);
    assert.strictEqual(one.s, 200, 'one message must go through');

    // Same number, wrong password: the ninth try is refused.
    let answered = 0, refused = 0;
    for (let i = 0; i < 12; i++) {
      const r = await call('POST', '/api/customer/login', { phone: '01000000001', password: 'nope' + i });
      if (r.s === 429) refused++; else answered++;
    }
    assert.ok(answered <= 8, 'no more than 8 wrong passwords should be answered, got ' + answered);
    assert.ok(refused >= 1, 'wrong passwords must eventually be refused');

    // One number cannot be used to make accounts in a loop.
    let made = 0, stopped = 0;
    for (let i = 0; i < 10; i++) {
      const r = await call('POST', '/api/customer/signup', { name: 'x', phone: '01000000009', password: 'pass123' });
      if (r.s === 429) stopped++; else if (r.s === 200) made++;
    }
    assert.ok(made <= 1, 'one number must not make more than one account');
    assert.ok(stopped >= 1, 'a repeated signup on one number must be refused');

    // One phone cannot fill the shop's chat screen.
    const tok = lg.j.token;
    let sent = 0, cut = 0;
    for (let i = 0; i < 40; i++) {
      const r = await call('POST', '/api/customer/chat', { body: 'spam ' + i }, tok);
      if (r.s === 200) sent++; else cut++;
    }
    assert.ok(cut >= 1, 'the chat flood must be cut off');
    assert.ok(sent <= 30, 'no more than 30 messages a minute, got ' + sent);

    // The app files are still served, and nothing above the app folder is.
    const page = await new Promise(ok => { http.get({ port: server.address().port, path: '/worker.html' }, r => { r.resume(); ok(r.statusCode); }); });
    assert.strictEqual(page, 200, 'the craftsman app must still load');
    const trav = await new Promise(ok => { const r = http.request({ port: server.address().port, path: '/../api-server.js', method: 'GET' }, res => { let d = ''; res.on('data', c => d += c); res.on('end', () => ok({ s: res.statusCode, d })); }); r.end(); });
    assert.strictEqual(trav.s, 404, 'a path above the app folder must not be served');
    assert.ok(!trav.d.includes('createHandler'), 'source must not be readable');

    console.log('ALL OK');
  } catch (e) {
    console.error('FAIL', e && e.message);
    process.exitCode = 1;
  } finally {
    server.close();
  }
});
