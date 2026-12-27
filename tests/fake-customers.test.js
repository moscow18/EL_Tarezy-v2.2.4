// العملاء الوهميين: الفحص بيمسك أسماء التجربة اللي ملهمش أي حركة بس،
// والمسح بياخد نسخة احتياطية الأول ومبيمسحش حد ليه حركة. قاعدة في الذاكرة.
const Database = require('better-sqlite3');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const maint = require('../database/maintenance');
const crm = require('../database/crm');

let pass = 0;
const ok = (label, fn) => { fn(); pass += 1; console.log('PASS  ' + label); };

const db = new Database(':memory:');
db.exec(fs.readFileSync(path.join(__dirname, '..', 'database', 'schema.sql'), 'utf8'));
db.exec(`CREATE TABLE IF NOT EXISTS customer_notifications (id INTEGER PRIMARY KEY AUTOINCREMENT, customer_id INTEGER NOT NULL, title TEXT, body TEXT, read INTEGER DEFAULT 0, created_at TEXT DEFAULT (datetime('now')))`);
crm.migrate(db, (x) => { try { db.exec(x); } catch (e) {} });
db.exec(`CREATE TABLE IF NOT EXISTS loyalty_ledger (id INTEGER PRIMARY KEY AUTOINCREMENT, customer_id INTEGER NOT NULL, invoice_id INTEGER, kind TEXT NOT NULL, points INTEGER NOT NULL, note TEXT, created_at TEXT DEFAULT (datetime('now')))`);

const ins = db.prepare('INSERT INTO customers (name, phone) VALUES (?,?)');
const fake1 = Number(ins.run('عميل رقم 1599', '01000000001').lastInsertRowid);
const fake2 = Number(ins.run('عميل رقم 1600', '01000000002').lastInsertRowid);
const fake3 = Number(ins.run('test 7', '01000000003').lastInsertRowid);
const real1 = Number(ins.run('أحمد فتحي', '01000000004').lastInsertRowid);
const fakeWithInvoice = Number(ins.run('عميل رقم 1601', '01000000005').lastInsertRowid);
const fakeWithPoints = Number(ins.run('عميل رقم 1602', '01000000006').lastInsertRowid);

db.prepare("INSERT INTO invoices (invoice_number, customer_id, invoice_date, subtotal, net_total, amount_paid, remaining) VALUES ('INV-1', ?, '2026-12-01', 100, 100, 0, 100)").run(fakeWithInvoice);
db.prepare("INSERT INTO loyalty_ledger (customer_id, kind, points) VALUES (?, 'earn', 5)").run(fakeWithPoints);

ok('الأنماط: بيمسك «عميل رقم 1599» و«مستخدم 12» و«TEST-UI» و«اختبار الدفع» ومسيب «أحمد فتحي»', () => {
  assert.ok(maint.looksLikeTestName('عميل رقم 1599'));
  assert.ok(maint.looksLikeTestName('عميل 12'));
  assert.ok(maint.looksLikeTestName('مستخدم 23'));
  assert.ok(maint.looksLikeTestName('مستخدم اختبار 5'));
  assert.ok(maint.looksLikeTestName('TEST-UI'));
  assert.ok(maint.looksLikeTestName('TEST-RL'));
  assert.ok(maint.looksLikeTestName('اختبار الدفع'));
  assert.ok(maint.looksLikeTestName('تجربة تصميم'));
  assert.ok(maint.looksLikeTestName('عميل الشات'));
  assert.ok(maint.looksLikeTestName('عميل المحل'));
  assert.ok(maint.looksLikeTestName('test 7'));
  assert.ok(!maint.looksLikeTestName('أحمد فتحي'));
  assert.ok(!maint.looksLikeTestName('محمد منصور'));
  assert.ok(!maint.looksLikeTestName('عميل رقم'));
  assert.ok(!maint.looksLikeTestName(''));
});

ok('الفحص: ٣ هيتشالوا، و٢ ليهم حركة هيتسيبوا', () => {
  const r = maint.scanFakeCustomers(db);
  assert.deepStrictEqual(r.willDelete.map((x) => x.id).sort(), [fake1, fake2, fake3].sort());
  assert.deepStrictEqual(r.kept.map((x) => x.id).sort(), [fakeWithInvoice, fakeWithPoints].sort());
  assert.strictEqual(r.matchedNames, 5);
});

ok('الفحص مبيمسحش أي حاجة', () => {
  const before = db.prepare('SELECT COUNT(*) c FROM customers').get().c;
  maint.scanFakeCustomers(db);
  assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM customers').get().c, before);
});

ok('النسخة الاحتياطية بتتعمل وبتفتح كداتابيز سليمة', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-'));
  const b = maint.backupDatabase(db, path.join(dir, 'shop.db'), 'test');
  assert.ok(fs.existsSync(b.path) && b.bytes > 0);
  const copy = new Database(b.path, { readonly: true });
  assert.strictEqual(copy.prepare('SELECT COUNT(*) c FROM customers').get().c, 6);
  copy.close();
});

ok('المسح: بيشيل اللي ملوش حركة بس، واللي ليه حركة بيتساب', () => {
  const r = maint.deleteFakeCustomers(db, [fake1, fake2, fake3, fakeWithInvoice]);
  assert.strictEqual(r.deleted, 3);
  assert.deepStrictEqual(r.skipped.map((x) => x.id), [fakeWithInvoice]);
  const left = db.prepare('SELECT id FROM customers ORDER BY id').all().map((x) => x.id);
  assert.deepStrictEqual(left, [real1, fakeWithInvoice, fakeWithPoints].sort((a, b) => a - b));
});

ok('المسح مبيلمسش العميل الحقيقي ولا فواتيره', () => {
  assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM invoices WHERE customer_id = ?').get(fakeWithInvoice).c, 1);
  assert.ok(db.prepare('SELECT id FROM customers WHERE id = ?').get(real1));
});

console.log('\n' + pass + ' / 6 passed');
process.exit(pass === 6 ? 0 : 1);
