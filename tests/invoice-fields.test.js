// Express surcharge + pickup appointment: additive migration, storage, and no
// change to existing invoices. Run: node tests/invoice-fields.test.js
const assert = require('assert'); const fs = require('fs'); const os = require('os'); const path = require('path');
const load = require('./harness.js');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'elt-fields-'));
const h = load(path.join(__dirname, '..'), dir); const db = h.db;

// 1. the additive columns exist
const cols = db.prepare('PRAGMA table_info(invoices)').all().map(c => c.name);
for (const c of ['pickup_at', 'express_percent', 'express_amount']) assert.ok(cols.includes(c), 'missing invoices.' + c);
const sCols = db.prepare('PRAGMA table_info(company_settings)').all().map(c => c.name);
assert.ok(sCols.includes('default_turnaround_hours'), 'missing company_settings.default_turnaround_hours');

const cust = db.prepare("INSERT INTO customers (name, phone) VALUES ('عميل تجريبي','01000000000')").run().lastInsertRowid;
const tailor = db.prepare("INSERT INTO employees (name, job_title, employee_type) VALUES ('خياط تجريبي','ترزي','ترزي')").run().lastInsertRowid;

// 2. an express invoice with an appointment: 200 - 20 discount + 90 (50% of 180) = 270
let r = h.call('db:saveInvoice', {
  customer_id: cust, tailor_id: tailor, work_type: 'detail', subtotal: 200, discount_amount: 20, net_total: 270,
  amount_paid: 270, remaining: 0, pickup_at: '2026-12-08 17:30', express_percent: 50, express_amount: 90
}, [{ service_name: 'بدلة', sell_price: 200, quantity: 1, total: 200 }]);
assert.ok(r.success, r.error);
const inv = db.prepare('SELECT pickup_at, express_percent, express_amount, net_total FROM invoices WHERE id=?').get(r.data.invoiceId);
assert.strictEqual(inv.pickup_at, '2026-12-08 17:30');
assert.strictEqual(inv.express_percent, 50);
assert.strictEqual(inv.express_amount, 90);
assert.strictEqual(inv.net_total, 270);

// 3. a normal invoice: no appointment, zero surcharge
r = h.call('db:saveInvoice', {
  customer_id: cust, tailor_id: tailor, work_type: 'detail', subtotal: 100, net_total: 100, amount_paid: 100, remaining: 0
}, [{ service_name: 'قميص', sell_price: 100, quantity: 1, total: 100 }]);
assert.ok(r.success, r.error);
const plain = db.prepare('SELECT pickup_at, express_percent, express_amount FROM invoices WHERE id=?').get(r.data.invoiceId);
assert.strictEqual(plain.pickup_at, null);
assert.strictEqual(plain.express_percent, 0);
assert.strictEqual(plain.express_amount, 0);

// 4. re-running the migration changes nothing and keeps both invoices
const v14 = require('../database/redesign-v14');
const runSafe = s => { try { db.exec(s); } catch (e) {} };
v14.migrate(db, runSafe);
assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM invoices').get().c, 2);
assert.strictEqual(db.prepare('SELECT net_total FROM invoices WHERE id=?').get(r.data.invoiceId).net_total, 100);

console.log('ALL OK invoice fields');
