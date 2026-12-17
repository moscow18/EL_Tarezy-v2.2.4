// Verifies worker task priority sorting (Express first, then earliest pickup_at)
// and that Express flag reaches the customer orders endpoint without leaking prices to workers.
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
runSafe("ALTER TABLE invoices ADD COLUMN tailor_id INTEGER REFERENCES employees(id)");
runSafe("ALTER TABLE invoices ADD COLUMN status TEXT DEFAULT 'تحت الشغل'");
v14.migrate(db, runSafe);

const emp = db.prepare("INSERT INTO employees (name, job_title) VALUES ('ترزي فرز','ترزي')").run().lastInsertRowid;
const cust = db.prepare("INSERT INTO customers (name, phone) VALUES ('عميل فرز','01000000902')").run().lastInsertRowid;
const { code, pin } = v14.grantTailorAccess(db, emp);

// Insert 4 invoices in scrambled order:
// 1. Normal, pickup later
db.prepare(`INSERT INTO invoices (invoice_number, customer_id, tailor_id, invoice_date, pickup_at, express_percent, status, net_total)
  VALUES ('INV-NORM-LATE', ?, ?, '2026-12-15', '2026-12-18 18:00', 0, 'تحت الشغل', 200)`).run(cust, emp);
// 2. Normal, pickup earlier
db.prepare(`INSERT INTO invoices (invoice_number, customer_id, tailor_id, invoice_date, pickup_at, express_percent, status, net_total)
  VALUES ('INV-NORM-EARLY', ?, ?, '2026-12-15', '2026-12-16 10:00', 0, 'تحت الشغل', 250)`).run(cust, emp);
// 3. Express +50%, pickup tomorrow
db.prepare(`INSERT INTO invoices (invoice_number, customer_id, tailor_id, invoice_date, pickup_at, express_percent, status, net_total)
  VALUES ('INV-EXP-50', ?, ?, '2026-12-15', '2026-12-16 14:00', 50, 'تحت الشغل', 300)`).run(cust, emp);
// 4. Express +100%, pickup day after
db.prepare(`INSERT INTO invoices (invoice_number, customer_id, tailor_id, invoice_date, pickup_at, express_percent, status, net_total)
  VALUES ('INV-EXP-100', ?, ?, '2026-12-15', '2026-12-17 09:00', 100, 'تحت الشغل', 400)`).run(cust, emp);
// 5. Delivered Express (should be at the very bottom)
db.prepare(`INSERT INTO invoices (invoice_number, customer_id, tailor_id, invoice_date, pickup_at, express_percent, status, net_total)
  VALUES ('INV-DELIVERED', ?, ?, '2026-12-15', '2026-12-15 09:00', 100, 'تم التسليم', 500)`).run(cust, emp);

let chatHits = 0;
const server = http.createServer(createHandler(db, {
  onNotify: () => {},
  onChat: () => { chatHits++; }
}));

function call(method, path, body, token) {
  return new Promise((ok, no) => {
    const r = http.request({
      port: server.address().port,
      path,
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }
    }, res => {
      let d = '';
      res.on('data', c => d += c);
      res.on('end', () => ok({ s: res.statusCode, j: JSON.parse(d || '{}') }));
    });
    r.on('error', no);
    r.end(body ? JSON.stringify(body) : undefined);
  });
}

server.listen(0, async () => {
  try {
    const lg = await call('POST', '/api/tailor/login', { code, pin });
    assert.strictEqual(lg.s, 200);
    const tk = lg.j.token;

    const tasks = await call('GET', '/api/tailor/tasks', null, tk);
    assert.strictEqual(tasks.s, 200);
    const nums = tasks.j.map(x => x.invoice_number);
    assert.deepStrictEqual(nums, [
      'INV-EXP-100',
      'INV-EXP-50',
      'INV-NORM-EARLY',
      'INV-NORM-LATE'
    ], 'Unexpected order: ' + JSON.stringify(nums));
    assert.ok(!nums.includes('INV-DELIVERED'), 'a finished job must leave the craftsman list');
    assert.strictEqual(tasks.j[0].is_express, true);
    assert.strictEqual(tasks.j[2].is_express, false);
    assert.ok(!JSON.stringify(tasks.j).includes('net_total'), 'Prices must never leak to craftsman');

    // Customer app sees express_percent and triggers onChat
    const su = await call('POST', '/api/customer/signup', { name: 'عميل فرز', phone: '01000000902', password: '1234' });
    assert.strictEqual(su.s, 200);
    const ords = await call('GET', '/api/customer/orders', null, su.j.token);
    assert.strictEqual(ords.s, 200);
    const expOrd = ords.j.find(x => x.invoice_number === 'INV-EXP-100');
    assert.ok(expOrd && Number(expOrd.express_percent) === 100, 'Customer orders must expose express_percent');

    const ch = await call('POST', '/api/customer/chat', { body: 'أرغب في إكسبريس' }, su.j.token);
    assert.strictEqual(ch.s, 200);
    assert.strictEqual(chatHits, 1, 'onChat callback must fire when customer sends a message');

    console.log('ALL OK worker-sort-express');
  } catch (e) {
    console.error('FAIL', e);
    process.exitCode = 1;
  } finally {
    server.close();
  }
});
