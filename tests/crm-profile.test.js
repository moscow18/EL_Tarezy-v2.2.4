// ملف العميل (المرحلة 2): ملخص العميل + تحديث الكاش بعد تعديل الرصيد الافتتاحي.
// قاعدة مؤقتة في الذاكرة فقط، مفيش أي داتا حقيقية.
const Database = require('better-sqlite3');
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const crm = require('../database/crm');

let pass = 0;
const ok = (label, fn) => { fn(); pass += 1; console.log('PASS  ' + label); };

function fresh() {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  db.exec(fs.readFileSync(path.join(__dirname, '..', 'database', 'schema.sql'), 'utf8'));
  const runSafe = (s) => { try { db.exec(s); } catch (e) {} };
  crm.migrate(db, runSafe);
  return db;
}

const db = fresh();
const cust = db.prepare("INSERT INTO customers (name, phone, address, opening_balance, current_balance) VALUES ('منى','01000000009','شبرا',0,999)").run().lastInsertRowid;
const inv1 = db.prepare(`INSERT INTO invoices (invoice_number, customer_id, invoice_date, subtotal, net_total, amount_paid, remaining, status)
  VALUES ('INV-9', ?, '2026-12-02', 400, 400, 100, 300, 'تم التسليم')`).run(cust).lastInsertRowid;
db.prepare(`INSERT INTO invoices (invoice_number, customer_id, invoice_date, subtotal, net_total, amount_paid, remaining)
  VALUES ('INV-10', ?, '2026-12-09', 150, 150, 150, 0)`).run(cust);
db.prepare("UPDATE invoices SET amount_paid = amount_paid + 120, remaining = remaining - 120 WHERE id = ?").run(inv1);
db.prepare("INSERT INTO treasury (type, description, amount, date, treasury_type) VALUES ('إيراد','سداد مديونية فاتورة INV-9',120,'2026-12-15','الخزينة')").run();
db.prepare("INSERT INTO returns (original_invoice_id, return_date, total_returned) VALUES (?, '2026-12-16', 30)").run(inv1);

// المتوقع: 400 - 220 (مدفوع 100 + تحصيل 120) - 30 مرتجع = 150
ok('ملخص العميل: الرصيد والفواتير وآخر/أول تعامل', () => {
  const s = crm.summary(db, cust);
  assert.strictEqual(s.balance, 150);
  assert.strictEqual(s.invoices, 2);
  assert.strictEqual(s.totalInvoiced, 550);
  assert.strictEqual(s.lastInvoiceDate, '2026-12-09');
  assert.strictEqual(s.firstInvoiceDate, '2026-12-02');
});

ok('refreshCache بيصلّح الكاش المخزّن (999) للرصيد الحقيقي', () => {
  const r = crm.refreshCache(db, cust);
  assert.strictEqual(r.balance, 150);
  const stored = db.prepare('SELECT current_balance FROM customers WHERE id = ?').get(cust).current_balance;
  assert.strictEqual(stored, 150);
});

ok('تغيير الرصيد الافتتاحي بيتحرك في الليدجر والكاش يتبعه', () => {
  db.prepare('UPDATE customers SET opening_balance = 50 WHERE id = ?').run(cust);
  assert.strictEqual(crm.balanceOf(db, cust), 200);
  crm.refreshCache(db, cust);
  assert.strictEqual(db.prepare('SELECT current_balance FROM customers WHERE id = ?').get(cust).current_balance, 200);
});

ok('كشف الحساب بيرجع الحركات مرتبة برصيد جاري صح', () => {
  const led = crm.ledger(db, cust, null, null);
  assert.strictEqual(led.balance, 200);
  assert.strictEqual(led.lines[0].kind, 'opening');
  assert.strictEqual(led.lines[led.lines.length - 1].balance, 200);
});

ok('كشف الحساب بفلتر تاريخ بيقص الحركات', () => {
  const led = crm.ledger(db, cust, '2026-12-14', '2026-12-31');
  // الفترة دي فيها التحصيل (120) والمرتجع (30)، والرصيد الافتتاحي (50) بيظهر دايماً
  assert.strictEqual(led.balance, -100);
  assert.strictEqual(led.totalDebit, 50);
  assert.strictEqual(led.lines[0].kind, 'opening');
  assert.ok(led.lines.every((l) => l.entry_date >= '2026-12-14'));
});

ok('عميل ملوش حركات: رصيد صفر ومفيش سطور', () => {
  const empty = db.prepare("INSERT INTO customers (name, phone, opening_balance, current_balance) VALUES ('جديد','01000000010',0,0)").run().lastInsertRowid;
  assert.strictEqual(crm.balanceOf(db, empty), 0);
  assert.strictEqual(crm.ledger(db, empty, null, null).lines.length, 0);
  assert.strictEqual(crm.summary(db, empty).invoices, 0);
});

console.log('\n' + pass + ' / 6 passed');
process.exit(pass === 6 ? 0 : 1);
