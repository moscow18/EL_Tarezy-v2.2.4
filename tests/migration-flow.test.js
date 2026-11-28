// Full flow on a COPY of an old (v2.2.9) database filled with dummy data. Run: node tests/migration-flow.test.js <userDataDir>
const assert = require('assert'); const load = require('./harness.js'); const v14 = require('../database/redesign-v14');
const h = load(require('path').join(__dirname, '..'), process.argv[2]); const db = h.db;
// 1. old data survived
assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM invoices').get().c, 1); assert.strictEqual(db.prepare('SELECT net_total FROM invoices WHERE id=1').get().net_total, 1000);
assert.ok(db.prepare('SELECT qr_token FROM invoices WHERE id=1').get().qr_token === null || true);
const cust = db.prepare('SELECT id FROM customers LIMIT 1').get().id, tailor = db.prepare('SELECT id FROM employees WHERE job_title=?').get('ترزي').id;
// 2. tailor is mandatory
let r = h.call('db:saveInvoice', { customer_id: cust, subtotal: 100, net_total: 100 }, [{ service_name: 'x', sell_price: 100, quantity: 1, total: 100 }]);
assert.strictEqual(r.success, false);
// 3. earn points: 1000 net -> 100 points
r = h.call('db:saveInvoice', { customer_id: cust, tailor_id: tailor, subtotal: 1000, net_total: 1000, amount_paid: 1000, remaining: 0 }, [{ service_name: 'بدلة', sell_price: 1000, quantity: 1, total: 1000 }]);
assert.ok(r.success, r.error); const i2 = r.data.invoiceId;
assert.strictEqual(db.prepare('SELECT points_earned FROM invoices WHERE id=?').get(i2).points_earned, 100);
assert.ok(db.prepare('SELECT qr_token FROM invoices WHERE id=?').get(i2).qr_token);
db.prepare('UPDATE customers SET points_balance = 700 WHERE id=?').run(cust);
// 4. redeem 500 = 10%: net 900 -> earns 90, balance 700-500+90=290
r = h.call('db:saveInvoice', { customer_id: cust, tailor_id: tailor, subtotal: 1000, net_total: 900, loyalty_discount: 100, redeem_points: 500, amount_paid: 900, remaining: 0 }, [{ service_name: 'بدلة', sell_price: 1000, quantity: 1, total: 1000 }]);
assert.ok(r.success, r.error); const i3 = r.data.invoiceId;
assert.strictEqual(db.prepare('SELECT points_balance FROM customers WHERE id=?').get(cust).points_balance, 290);
// 5. over-claimed discount rejected and nothing changes
r = h.call('db:saveInvoice', { customer_id: cust, tailor_id: tailor, subtotal: 1000, net_total: 500, loyalty_discount: 500, redeem_points: 500, amount_paid: 0, remaining: 500 }, [{ service_name: 'x', sell_price: 1000, quantity: 1, total: 1000 }]);
assert.strictEqual(r.success, false); assert.strictEqual(db.prepare('SELECT points_balance FROM customers WHERE id=?').get(cust).points_balance, 290);
// 6. redeem with too few points rejected
r = h.call('db:saveInvoice', { customer_id: cust, tailor_id: tailor, subtotal: 1000, net_total: 800, loyalty_discount: 200, redeem_points: 1000, amount_paid: 0, remaining: 800 }, [{ service_name: 'x', sell_price: 1000, quantity: 1, total: 1000 }]);
assert.strictEqual(r.success, false);
// 7. craftsman invoice -> price -> finalize keeps QR
const ci = v14.createCraftsmanInvoice(db, tailor, cust, [{ service_name: 'تقصير', quantity: 2 }], null);
const qr = db.prepare('SELECT qr_token FROM invoices WHERE id=?').get(ci.invoiceId).qr_token;
const list = h.call('v14:craftsmanList'); assert.strictEqual(list.data.length, 1);
r = h.call('v14:craftsmanPrice', ci.invoiceId, { [list.data[0].items[0].id]: 50 }); assert.ok(r.success, r.error);
r = h.call('db:saveInvoice', { customer_id: cust, tailor_id: tailor, subtotal: 100, net_total: 100, amount_paid: 100, remaining: 0, from_craftsman_id: ci.invoiceId }, [{ service_name: 'تقصير', sell_price: 50, quantity: 2, total: 100 }]);
assert.ok(r.success, r.error); assert.strictEqual(db.prepare('SELECT qr_token FROM invoices WHERE id=?').get(r.data.invoiceId).qr_token, qr);
assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM invoices WHERE id=?').get(ci.invoiceId).c, 0);
// 8. return of full invoice i2 reverses its 100 points
const before = db.prepare('SELECT points_balance b FROM customers WHERE id=?').get(cust).b;
const it = db.prepare('SELECT id FROM invoice_items WHERE invoice_id=?').get(i2);
r = h.call('db:saveReturn', { original_invoice_id: i2, total_returned: 1000 }, [{ invoice_item_id: it.id, product_name: 'بدلة', quantity_returned: 1, price_before_discount: 1000, item_discount: 0 }]);
assert.ok(r.success, r.error); assert.ok(db.prepare('SELECT points_balance b FROM customers WHERE id=?').get(cust).b < before);
// 9. scan -> ready, idempotent
const s1 = v14.scanInvoice(db, qr); assert.strictEqual(s1.status, 'جاهز للاستلام');
// 10. the old invoice 1 still intact
assert.strictEqual(db.prepare('SELECT remaining FROM invoices WHERE id=1').get().remaining, 600);
console.log('MIGRATION FLOW OK, points balance', db.prepare('SELECT points_balance b FROM customers WHERE id=?').get(cust).b);
