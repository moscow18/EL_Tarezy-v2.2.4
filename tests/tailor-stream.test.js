// The craftsman's phone hears the shop without pulling.
//
// One device keeps the stream open, a second device creates an invoice for the
// same tailor, and the first one must receive the event. In-memory DB, dummy
// data only.
const assert = require('assert');
const fs = require('fs');
const http = require('http');
const path = require('path');
const Database = require('better-sqlite3');

const ROOT = path.join(__dirname, '..');
const v14 = require('../database/redesign-v14');
const { createHandler } = require('../api-server');

const db = new Database(':memory:');
db.pragma('foreign_keys = ON');
db.exec(fs.readFileSync(path.join(ROOT, 'database', 'schema.sql'), 'utf8'));
const runSafe = (s) => { try { db.exec(s); } catch (e) {} };
runSafe('ALTER TABLE invoices ADD COLUMN tailor_id INTEGER REFERENCES employees(id)');
runSafe("ALTER TABLE invoices ADD COLUMN status TEXT DEFAULT 'تحت الشغل'");
v14.migrate(db, runSafe);
const emp = db.prepare("INSERT INTO employees (name, job_title) VALUES ('ترزي تجريبي','ترزي')").run().lastInsertRowid;
const cust = db.prepare("INSERT INTO customers (name, phone) VALUES ('عميل تجريبي','01000000903')").run().lastInsertRowid;
const { code, pin } = v14.grantTailorAccess(db, emp);

const server = http.createServer(createHandler(db, { onNotify: () => {} }));

function call(method, p, body, token) {
  return new Promise((ok, no) => {
    const r = http.request({ port: server.address().port, path: p, method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) } },
      (res) => { let d = ''; res.on('data', (c) => d += c); res.on('end', () => ok({ s: res.statusCode, j: JSON.parse(d || '{}') })); });
    r.on('error', no); r.end(body ? JSON.stringify(body) : undefined);
  });
}

setTimeout(() => { console.error('FAIL tailor-stream: timed out'); process.exit(1); }, 15000);
server.listen(0, async () => {
  let failed = null;
  try {
    const lg = await call('POST', '/api/tailor/login', { code, pin });
    assert.strictEqual(lg.s, 200);
    const tk = lg.j.token;

    // The phone keeps the stream open.
    const frames = [];
    const stream = http.get({ port: server.address().port, path: '/api/tailor/stream?token=' + encodeURIComponent(tk) },
      (res) => {
        res.on('data', (c) => frames.push(String(c)));
      });
    stream.on('error', () => {});

    await new Promise((r) => setTimeout(r, 600));

    // The shop's other device creates a task for the same tailor.
    const inv = await call('POST', '/api/tailor/invoice', { customer_id: cust, items: [{ service_name: 'تقصير بنطلون', quantity: 1 }] }, tk);
    assert.strictEqual(inv.s, 200);

    const heard = await new Promise((resolve) => {
      let tries = 0;
      const t = setInterval(() => {
        tries += 1;
        const all = frames.join('');
        if (all.includes('event: invoice')) { clearInterval(t); resolve(all); }
        else if (tries > 20) { clearInterval(t); resolve(null); }
      }, 250);
    });
    assert.ok(heard, 'the open stream never heard the new task');
    assert.ok(heard.includes('invoice'), 'the frame is not the invoice event');

    // A closed stream must not keep the tailor's set alive.
    stream.destroy();
    await new Promise((r) => setTimeout(r, 300));
    const { pushTailor } = require('../api-server');
    assert.strictEqual(pushTailor(emp, 'invoice', {}), 0, 'a closed stream was left registered');
    console.log('tailor-stream ok: the phone heard the new task live, and the closed stream was dropped');
  } catch (e) { failed = e; }
  if (failed) { console.error('FAIL tailor-stream: ' + failed.message); process.exitCode = 1; }
  server.close(() => process.exit(process.exitCode || 0));
});
