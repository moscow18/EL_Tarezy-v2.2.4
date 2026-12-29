// The customer app dates its last stage from delivered_at, so the moment an
// order is marked delivered is the moment that column gets a value - once, and
// never overwritten by a second status change. Also holds the ready side to one
// notification per order.
const assert = require('assert'); const fs = require('fs'); const os = require('os'); const path = require('path');
const load = require('./harness.js');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'elt-deliv-'));
const h = load(path.join(__dirname, '..'), dir); const db = h.db;
const v14 = require('../database/redesign-v14');
const runSafe = s => { try { db.exec(s); } catch (e) {} };
v14.migrate(db, runSafe);

const cust = db.prepare("INSERT INTO customers (name, phone) VALUES ('عميل تجريبي','01000000000')").run().lastInsertRowid;
const emp = db.prepare("INSERT INTO employees (name, job_title, employee_type) VALUES ('خياط تجريبي','ترزي','ترزي')").run().lastInsertRowid;
const r = h.call('db:saveInvoice', { customer_id: cust, tailor_id: emp, work_type: 'detail', subtotal: 1000, net_total: 1000, amount_paid: 0, remaining: 1000 },
  [{ service_name: 'بدلة', sell_price: 1000, quantity: 1, total: 1000 }]);
assert.ok(r.success, r.error);
const id = r.data.invoiceId;

assert.strictEqual(db.prepare('SELECT delivered_at FROM invoices WHERE id=?').get(id).delivered_at, null, 'new invoice has a delivery date');
const workAt = db.prepare('SELECT work_at FROM invoices WHERE id=?').get(id).work_at;
assert.ok(workAt, 'work_at not stamped when the invoice entered the workshop');

h.call('db:updateInvoiceStatus', id, 'جاهز للاستلام');
const ready = db.prepare('SELECT ready_at, delivered_at FROM invoices WHERE id=?').get(id);
assert.ok(ready.ready_at, 'ready_at not stamped');
assert.strictEqual(ready.delivered_at, null, 'ready stamped delivered_at');
const notif = (title) => db.prepare('SELECT COUNT(*) c FROM customer_notifications WHERE invoice_id=? AND title=?').get(id, title).c;
assert.strictEqual(notif('طلبك جاهز'), 1, 'expected one ready notification');
h.call('db:updateInvoiceStatus', id, 'جاهز للاستلام');
assert.strictEqual(notif('طلبك جاهز'), 1, 'a second ready change duplicated the notification');
assert.strictEqual(notif('طلبك اتسلم'), 0, 'delivered notification written before delivery');
assert.strictEqual(notif('نقاطك زادت'), 1, 'expected one points notification for the earned points');

h.call('db:updateInvoiceStatus', id, 'تم التسليم');
const d1 = db.prepare('SELECT delivered_at FROM invoices WHERE id=?').get(id).delivered_at;
assert.ok(d1, 'delivered_at not stamped on delivery');
h.call('db:updateInvoiceStatus', id, 'تم التسليم');
assert.strictEqual(db.prepare('SELECT delivered_at FROM invoices WHERE id=?').get(id).delivered_at, d1, 'delivered_at overwritten');
assert.strictEqual(notif('طلبك اتسلم'), 1, 'expected one delivered notification, got ' + notif('طلبك اتسلم'));

h.call('db:updateInvoiceStatus', id, 'تحت الشغل');
assert.strictEqual(db.prepare('SELECT work_at FROM invoices WHERE id=?').get(id).work_at, workAt, 'work_at overwritten');

console.log('ALL OK delivered_at');
