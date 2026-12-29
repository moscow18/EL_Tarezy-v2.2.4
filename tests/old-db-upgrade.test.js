// A shop upgrading from an old database: the code writes columns that database
// does not have, and its schema_migrations already records the versions that
// would have added them. Proves the startup reconciliation adds them without
// touching a single existing row, and that an invoice saves end to end after.
const assert = require('assert'); const fs = require('fs'); const os = require('os'); const path = require('path');
const Database = require('better-sqlite3');
const load = require('./harness.js');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'elt-olddb-'));
const dbPath = path.join(dir, 'el-tarzy.db');

// 1. the old shop database exactly as 2.2.x shipped it
const old = new Database(dbPath);
old.exec(fs.readFileSync(path.join(__dirname, 'fixtures', 'schema-2.2.5.sql'), 'utf8'));
old.exec("CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT DEFAULT (datetime('now')))");
const emp = old.prepare("INSERT INTO employees (name, job_title, employee_type) VALUES ('خياط قديم','ترزي','ترزي')").run().lastInsertRowid;
const cust = old.prepare("INSERT INTO customers (name, phone, current_balance) VALUES ('عميل قديم','01000000905',120)").run().lastInsertRowid;
old.prepare("INSERT INTO invoices (invoice_number, customer_id, tailor_id, net_total, amount_paid, remaining, status) VALUES ('OLD-1',?,?,300,100,200,'تحت الشغل')").run(cust, emp);
for (let v = 1; v <= 20; v++) old.prepare('INSERT OR IGNORE INTO schema_migrations (version) VALUES (?)').run(v);
const before = old.prepare('PRAGMA table_info(invoices)').all().map(c => c.name);
assert.ok(!before.includes('pickup_at'), 'the old database must not have pickup_at');
const rowsBefore = old.prepare('SELECT COUNT(*) n FROM invoices').get().n;
old.close();

// 2. open it with the current code
const h = load(path.join(__dirname, '..'), dir);
const db = h.db;

const after = db.prepare('PRAGMA table_info(invoices)').all().map(c => c.name);
for (const c of ['pickup_at', 'express_percent', 'express_amount', 'qr_token', 'is_held', 'source', 'needs_pricing', 'cloud_id']) {
  assert.ok(after.includes(c), 'column not added: invoices.' + c);
}
const cCols = db.prepare('PRAGMA table_info(customers)').all().map(c => c.name);
for (const c of ['points_balance', 'phone_norm']) assert.ok(cCols.includes(c), 'column not added: customers.' + c);
const eCols = db.prepare('PRAGMA table_info(employees)').all().map(c => c.name);
for (const c of ['app_code', 'app_pin_hash', 'app_access']) assert.ok(eCols.includes(c), 'column not added: employees.' + c);

// nothing lost
assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM invoices').get().n, rowsBefore);
const oldInv = db.prepare("SELECT invoice_number, net_total, amount_paid, remaining, status FROM invoices WHERE invoice_number='OLD-1'").get();
assert.deepStrictEqual(oldInv, { invoice_number: 'OLD-1', net_total: 300, amount_paid: 100, remaining: 200, status: 'تحت الشغل' });
assert.strictEqual(db.prepare('SELECT name FROM customers WHERE id=?').get(cust).name, 'عميل قديم');

// 3. the save that used to die now works, with the appointment
const r = h.call('db:saveInvoice', {
  customer_id: cust, tailor_id: emp, work_type: 'detail', subtotal: 500, discount_amount: 0, net_total: 500,
  amount_paid: 200, remaining: 300, pickup_at: '2026-12-15 18:00',
  express_percent: 0, express_amount: 0
}, [{ service_name: 'بدلة', sell_price: 500, quantity: 1, total: 500 }]);
assert.ok(r.success, 'save failed: ' + r.error);
const saved = db.prepare('SELECT pickup_at, net_total, remaining FROM invoices WHERE id=?').get(r.data.invoiceId);
assert.strictEqual(saved.pickup_at, '2026-12-15 18:00');
assert.strictEqual(saved.net_total, 500);
assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM invoices').get().n, rowsBefore + 1);

// 4. a second launch changes nothing
const h2 = load(path.join(__dirname, '..'), dir);
const again = h2.db.prepare('PRAGMA table_info(invoices)').all().map(c => c.name);
assert.deepStrictEqual(again.sort(), after.sort());
assert.strictEqual(h2.db.prepare('SELECT COUNT(*) n FROM invoices').get().n, rowsBefore + 1);
console.log('ALL OK old db upgrade');
