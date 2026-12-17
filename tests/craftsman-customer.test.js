// The craftsman does not create customers and does not type a number. He makes
// the invoice for the pieces; the shop names the customer when it prices it, and
// the invoice he then works on shows that customer's name and number.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const ROOT = path.join(__dirname, '..');
const db = new Database(':memory:');
db.pragma('foreign_keys = ON');
db.exec(fs.readFileSync(path.join(ROOT, 'database', 'schema.sql'), 'utf8'));
const runSafe = (s) => { try { db.exec(s); } catch (e) {} };
const v14 = require('../database/redesign-v14');
v14.migrate(db, runSafe);
require('../database/sync-cloud').migrate(db, runSafe);
db.prepare('INSERT INTO company_settings (id) VALUES (1)').run();

const tailor = db.prepare("INSERT INTO employees (name, is_active) VALUES ('عم صابر', 1)").run().lastInsertRowid;
const cust = db.prepare("INSERT INTO customers (name, phone) VALUES ('مصطفى', '01000000901')").run().lastInsertRowid;

// he makes the invoice with no customer at all
const made = v14.createCraftsmanInvoice(db, tailor, null, [{ service_name: 'قميص', quantity: 2 }], null, { pickup_at: '2026-12-17 12:00' });
const inv = db.prepare('SELECT id, customer_id, needs_pricing FROM invoices WHERE id = ?').get(made.invoiceId);
assert.strictEqual(inv.customer_id, null, 'the craftsman invoice got a customer by itself');
assert.strictEqual(inv.needs_pricing, 1, 'the invoice is not waiting for the shop to price it');

// the shop prices it with nobody named: that is allowed, the invoice keeps no
// customer, and it is still a priced invoice the craftsman can work on
const items = db.prepare('SELECT id FROM invoice_items WHERE invoice_id = ?').all(made.invoiceId);
const prices = {}; items.forEach((it) => { prices[it.id] = 150; });
const priced = v14.priceCraftsmanInvoice(db, made.invoiceId, prices, null);
assert.strictEqual(priced.subtotal, 300, 'the priced subtotal is ' + priced.subtotal);
const after = db.prepare('SELECT customer_id, needs_pricing, net_total FROM invoices WHERE id = ?').get(made.invoiceId);
assert.strictEqual(after.customer_id, null, 'nobody was named, so the invoice must keep no customer');
assert.strictEqual(after.needs_pricing, 0, 'the invoice still looks unpriced');
assert.strictEqual(after.net_total, 300, 'the priced total did not stick');

// and a named customer, when the shop does name one, sticks to the invoice
const made2 = v14.createCraftsmanInvoice(db, tailor, null, [{ service_name: 'بنطلون', quantity: 1 }], null, {});
const items2 = db.prepare('SELECT id FROM invoice_items WHERE invoice_id = ?').all(made2.invoiceId);
const prices2 = {}; items2.forEach((it) => { prices2[it.id] = 90; });
v14.priceCraftsmanInvoice(db, made2.invoiceId, prices2, cust);
assert.strictEqual(db.prepare('SELECT customer_id FROM invoices WHERE id = ?').get(made2.invoiceId).customer_id, cust,
  'the customer the shop chose did not stick');
const worker = fs.readFileSync(path.join(ROOT, 'renderer', 'apps', 'worker.html'), 'utf8');
assert.ok(/customer_phone/.test(worker), 'the craftsman screen does not show the customer number');
assert.ok(/customer_id:null/.test(worker), 'the craftsman still sends a customer id');
assert.ok(!/id="cu"/.test(worker), 'the craftsman still has a customer picker');

const api = fs.readFileSync(path.join(ROOT, 'api-server.js'), 'utf8');
assert.ok(/c\.phone AS customer_phone/.test(api), 'the tailor API does not send the customer number');
// The shop turns the craftsman's invoice into a real one by opening it in the
// POS, naming a customer only if it wants to, and saving. A customer is not
// required: the shop serves walk-ins whose name it never asks for.
const pos = fs.readFileSync(path.join(ROOT, 'renderer', 'js', 'pos-invoice.js'), 'utf8');
assert.ok(/from_craftsman_id: window\._fromCraftsman/.test(pos), 'the shop cannot resume a craftsman invoice in the POS');
const dbSrc = fs.readFileSync(path.join(ROOT, 'database', 'db.js'), 'utf8');
assert.ok(!/from_craftsman_id && !invoiceData\.customer_id/.test(dbSrc),
  'saving a craftsman invoice still demands a customer');

console.log('craftsman customer ok: he names nobody, the shop names the customer, and he sees it on the invoice');
