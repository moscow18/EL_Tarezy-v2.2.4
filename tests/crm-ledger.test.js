// CRM ledger: الرصيد بيتحسب من الحركات (فواتير + مدفوعات + مرتجعات + افتتاحي)،
// وكشف الحساب بيرتّب الحركات بالتاريخ مع رصيد جاري. قاعدة مؤقتة في الذاكرة فقط.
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
const cust = db.prepare("INSERT INTO customers (name, phone, opening_balance, current_balance, created_at) VALUES ('أحمد فتحي','01000000001',100,0,'2026-11-30 10:00:00')").run().lastInsertRowid;
const other = db.prepare("INSERT INTO customers (name, phone, opening_balance, current_balance) VALUES ('سيد المصري','01000000002',0,0)").run().lastInsertRowid;

// فاتورة آجلة 300 مدفوع 50 → عليها 250
const inv1 = db.prepare(`INSERT INTO invoices (invoice_number, customer_id, invoice_date, subtotal, net_total, amount_paid, remaining)
  VALUES ('INV-1', ?, '2026-12-01', 300, 300, 50, 250)`).run(cust).lastInsertRowid;
// فاتورة كاش 200 مدفوعة بالكامل
db.prepare(`INSERT INTO invoices (invoice_number, customer_id, invoice_date, subtotal, net_total, amount_paid, remaining)
  VALUES ('INV-2', ?, '2026-12-05', 200, 200, 200, 0)`).run(cust);
// تحصيل 100 على INV-1 بعدين
db.prepare("UPDATE invoices SET amount_paid = amount_paid + 100, remaining = remaining - 100 WHERE id = ?").run(inv1);
db.prepare("INSERT INTO treasury (type, description, amount, date, treasury_type) VALUES ('إيراد','سداد مديونية فاتورة INV-1',100,'2026-12-10','الخزينة')").run();
// مرتجع 30 على INV-1
db.prepare("INSERT INTO returns (original_invoice_id, return_date, total_returned) VALUES (?, '2026-12-12', 30)").run(inv1);
// عميل تاني: فاتورة 80 كاش
db.prepare(`INSERT INTO invoices (invoice_number, customer_id, invoice_date, subtotal, net_total, amount_paid, remaining)
  VALUES ('INV-3', ?, '2026-12-06', 80, 80, 80, 0)`).run(other);

// الرصيد المتوقع لأحمد = افتتاحي 100 + (300 - 50 - 100 - 30) + (200 - 200) = 220
ok('الرصيد المحسوب = افتتاحي + صافي الفواتير - المدفوع - المرتجعات', () => {
  assert.strictEqual(crm.balanceOf(db, cust), 220);
  assert.strictEqual(crm.balanceOf(db, other), 0);
});

ok('كشف الحساب: الحركات مرتبة بالتاريخ والرصيد الجاري صح', () => {
  const led = crm.ledger(db, cust, null, null);
  const dates = led.lines.map((l) => l.entry_date);
  assert.deepStrictEqual(dates, [...dates].sort(), 'الحركات مش مرتبة بالتاريخ');
  assert.deepStrictEqual(led.lines.map((l) => l.kind), ['opening', 'invoice', 'payment', 'invoice', 'payment', 'collection', 'return']);
  assert.deepStrictEqual(led.lines.map((l) => l.balance), [100, 400, 350, 550, 350, 250, 220]);
  assert.strictEqual(led.balance, 220, 'رصيد كل الفترة شامل الافتتاحي');
  assert.strictEqual(led.totalDebit, 600);
  assert.strictEqual(led.totalCredit, 380);
});

ok('كشف الحساب بمدى تاريخ: حركات الفترة + الرصيد الافتتاحي كأول سطر', () => {
  const led = crm.ledger(db, cust, '2026-12-05', '2026-12-10');
  assert.deepStrictEqual(led.lines.map((l) => l.kind), ['opening', 'invoice', 'payment', 'collection']);
  assert.strictEqual(led.totalDebit, 300);
  assert.strictEqual(led.totalCredit, 300);
  assert.strictEqual(led.balance, 0);
});

ok('التحصيل مش بيتحسب مرتين (المدفوع ناقص التحصيلات)', () => {
  const led = crm.ledger(db, cust, null, null);
  const credits = led.lines.filter((l) => Number(l.credit) > 0).map((l) => Number(l.credit));
  assert.deepStrictEqual(credits, [50, 200, 100, 30]); // دفعة الفاتورة، كاش، تحصيل، مرتجع
  assert.strictEqual(credits.reduce((a, b) => a + b, 0), 380);
});

ok('ملخص العميل: إجمالي الفواتير وعددها وآخر فاتورة', () => {
  const s = crm.summary(db, cust);
  assert.strictEqual(s.balance, 220);
  assert.strictEqual(s.invoices, 2);
  assert.strictEqual(s.totalInvoiced, 500);
  assert.strictEqual(s.lastInvoiceDate, '2026-12-05');
});

ok('إعادة الحساب: تكشف الفرق وتصلّحه، والفحص الجاف ما بيكتبش', () => {
  db.prepare('UPDATE customers SET current_balance = 999 WHERE id = ?').run(cust);
  const dry = crm.rebuildBalances(db, { dryRun: true });
  assert.strictEqual(dry.changed, 1);
  assert.strictEqual(db.prepare('SELECT current_balance c FROM customers WHERE id = ?').get(cust).c, 999, 'الفحص الجاف كتب!');
  const real = crm.rebuildBalances(db, {});
  assert.strictEqual(real.changed, 1);
  assert.strictEqual(db.prepare('SELECT current_balance c FROM customers WHERE id = ?').get(cust).c, 220);
});

ok('القراءة ما بتلمسش الفواتير ولا الخزينة', () => {
  const snap = () => JSON.stringify({
    inv: db.prepare('SELECT * FROM invoices ORDER BY id').all(),
    trs: db.prepare('SELECT * FROM treasury ORDER BY id').all(),
    ret: db.prepare('SELECT * FROM returns ORDER BY id').all()
  });
  const before = snap();
  crm.ledger(db, cust, null, null);
  crm.summary(db, cust);
  crm.balancesAll(db);
  crm.rebuildBalances(db, { dryRun: true });
  assert.strictEqual(snap(), before);
});

ok('دفعة زيادة عن المطلوب تبقى رصيد ليه (مش بتتمسح زي الكاش القديم)', () => {
  const c2 = db.prepare("INSERT INTO customers (name, phone) VALUES ('عميل زيادة','01000000003')").run().lastInsertRowid;
  db.prepare(`INSERT INTO invoices (invoice_number, customer_id, invoice_date, subtotal, net_total, amount_paid, remaining)
    VALUES ('INV-4', ?, '2026-12-15', 100, 100, 150, 0)`).run(c2);
  assert.strictEqual(crm.balanceOf(db, c2), -50);
});

console.log('\n' + pass + ' CRM ledger checks passed');
db.close();
