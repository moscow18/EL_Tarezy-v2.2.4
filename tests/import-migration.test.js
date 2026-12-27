// الترحيل من النظام القديم: القديم سجل تاريخي بس — صفر نقاط وصفر تصنيف،
// والنقاط والترقية من الفواتير الجديدة بعد القطع بس. قاعدة في الذاكرة.
const Database = require('better-sqlite3');
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const crm = require('../database/crm');
const v14 = require('../database/redesign-v14');
const imp = require('../database/import-migration');

let pass = 0;
const ok = (label, fn) => { fn(); pass += 1; console.log('PASS  ' + label); };

function freshDb() {
  const db = new Database(':memory:');
  db.exec(fs.readFileSync(path.join(__dirname, '..', 'database', 'schema.sql'), 'utf8'));
  const runSafe = (s) => { try { db.exec(s); } catch (e) {} };
  v14.migrate(db, runSafe);
  crm.migrate(db, runSafe);
  return db;
}

const cutoff = '2027-01-01';
// مصدر وهمي: عميل عنده ١٠ فواتير قديمة (منهم ٢٠,٠٠٠ ج لعميل كبير) + عميل برصيد من غير فواتير
const source = {
  customers: [
    { name: 'أحمد فتحي', phone: '01000000001', balance: 0 },
    { name: 'سيد المصري', phone: '01000000003', balance: 750 },
    { name: 'عميل قديم', phone: '01000000009', balance: -120 }
  ],
  invoices: []
};
for (let i = 0; i < 10; i++) {
  source.invoices.push({ number: 'OLD-' + i, customer_phone: '01000000001', date: '2026-11-0' + ((i % 9) + 1), net_total: 2000, amount_paid: 2000, remaining: 0 });
}
// سيد المصري: فاتورة قديمة ١,٠٠٠ مدفوعة ٢٥٠ → باقي ٧٥٠ (نفس رصيده في المصدر)
source.invoices.push({ number: 'S-1', customer_phone: '01000000003', date: '2026-12-05', net_total: 1000, amount_paid: 250, remaining: 750 });
// عميل كبير: ٢٠,٠٠٠ ج قديمة
source.invoices.push({ number: 'BIG-1', customer_phone: '01000000001', date: '2026-10-01', net_total: 20000, amount_paid: 20000, remaining: 0 });

const db = freshDb();
const before = imp.plan(db, source, { cutoffDate: cutoff });

ok('الخطة: ٣ عملاء جداد و١١ فاتورة تتنقل، ومفيش تعارض', () => {
  assert.strictEqual(before.customersNew, 3);
  assert.strictEqual(before.invoicesToImport, 12);
  assert.strictEqual(before.duplicateNumbers.length, 0);
});

ok('التنفيذ: العملاء والفواتير اتنقلوا بعلامة مستوردة', () => {
  const r = imp.apply(db, source, { cutoffDate: cutoff, batch: 'b1', resetAllPoints: true });
  assert.strictEqual(r.customersCreated, 3);
  assert.strictEqual(r.invoicesImported, 12);
  const n = db.prepare('SELECT COUNT(*) c FROM invoices WHERE is_imported = 1').get().c;
  assert.strictEqual(n, 12);
});

ok('بعد الترحيل: صفر نقاط لكل العملاء', () => {
  const pts = db.prepare('SELECT COALESCE(SUM(points_balance),0) p FROM customers').get().p;
  assert.strictEqual(Number(pts), 0);
  assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM loyalty_ledger').get().c, 0);
});

ok('عميل عنده ١٠ فواتير قديمة (منها ٢٠,٠٠٠ ج) = «جديد»', () => {
  const id = db.prepare("SELECT id FROM customers WHERE phone = '01000000001'").get().id;
  const t = crm.tierForCustomer(db, id);
  assert.strictEqual(t.key, 'new');
  assert.strictEqual(t.points, 0);
});

ok('كشف الحساب بيوري القديم والجديد ورصيده = رصيد المصدر', () => {
  const id = db.prepare("SELECT id FROM customers WHERE phone = '01000000003'").get().id;
  const led = crm.ledger(db, id, null, null);
  assert.strictEqual(led.balance, 750);            // فاتورة مستوردة ١,٠٠٠ مدفوعة ٢٥٠
  assert.ok(led.lines.length >= 2);
});

ok('عميل برصيد من غير فواتير: الرصيد اتنقل كرصيد افتتاحي (دائن)', () => {
  const row = db.prepare("SELECT id, opening_balance FROM customers WHERE phone = '01000000009'").get();
  assert.strictEqual(Math.round(row.opening_balance), -120);
  assert.strictEqual(crm.balanceOf(db, row.id), -120);
});

ok('فاتورة مستوردة لو عدّت على محرك النقاط بتفضل صفر', () => {
  const id = db.prepare("SELECT id FROM customers WHERE phone = '01000000001'").get().id;
  const invId = db.prepare("SELECT id FROM invoices WHERE invoice_number = 'OLD-0'").get().id;
  const r = v14.applyInvoiceLoyalty(db, invId, id, 2000, false);
  assert.strictEqual(r.earned, 0);
  assert.strictEqual(Number(db.prepare('SELECT points_balance FROM customers WHERE id = ?').get(id).points_balance), 0);
});

ok('أول فاتورة جديدة = نقاطها بس (٥٠٠ ج = ٥٠ نقطة)', () => {
  const id = db.prepare("SELECT id FROM customers WHERE phone = '01000000001'").get().id;
  const inv = db.prepare(`INSERT INTO invoices (invoice_number, customer_id, invoice_date, subtotal, net_total, amount_paid, remaining, status, is_imported)
    VALUES ('NEW-1', ?, '2027-01-02', 500, 500, 500, 0, 'تم التسليم', 0)`).run(id).lastInsertRowid;
  const r = v14.applyInvoiceLoyalty(db, inv, id, 500, false);
  assert.strictEqual(r.earned, 50);
  assert.strictEqual(Number(db.prepare('SELECT points_balance FROM customers WHERE id = ?').get(id).points_balance), 50);
});

ok('التحقق بعد الترحيل كله أخضر', () => {
  const v = imp.verify(db, { batch: 'b1' });
  const bad = v.checks.filter((c) => !c.ok);
  assert.strictEqual(bad.length, 0, JSON.stringify(bad));
});

ok('مزامنة النقاط: نفس رقم الديسكتوب لازم يبقى نفس رقم الأبليكيشن', () => {
  const rows = db.prepare('SELECT phone, points_balance FROM customers').all();
  const appPoints = {};
  rows.forEach((r) => { appPoints[imp.normPhone(r.phone)] = Number(r.points_balance || 0); });
  const same = imp.verify(db, { appPoints });
  assert.strictEqual(same.checks.find((c) => /الأبليكيشن/.test(c.name)).ok, true);
  // لو الأبليكيشن وري رقم مختلف، الفحص لازم يمسكها
  appPoints[imp.normPhone('01000000001')] = 999;
  const diff = imp.verify(db, { appPoints });
  assert.strictEqual(diff.checks.find((c) => /الأبليكيشن/.test(c.name)).ok, false);
});

ok('الترقية من الجديد بس: ٣ فواتير جديدة بإجمالي ١,٢٠٠ ج = «دائم»', () => {
  const id = db.prepare("SELECT id FROM customers WHERE phone = '01000000001'").get().id;
  [600, 100].forEach((net, i) => {
    const date = '2027-01-0' + (i + 3);
    const inv = db.prepare(`INSERT INTO invoices (invoice_number, customer_id, invoice_date, subtotal, net_total, amount_paid, remaining, status, is_imported)
      VALUES (?, ?, ?, ?, ?, ?, 0, 'تم التسليم', 0)`).run('NEW-' + (i + 2), id, date, net, net, net).lastInsertRowid;
    v14.applyInvoiceLoyalty(db, inv, id, net, false);
  });
  const t = crm.tierForCustomer(db, id);
  assert.ok(t.invoices >= 3);
  assert.ok(t.points >= 120);
  assert.strictEqual(t.key, 'regular');
});

ok('تعارض أرقام الفواتير بيمنع التنفيذ', () => {
  const bad = { customers: [], invoices: [{ number: 'OLD-0', customer_phone: '01000000001', date: '2026-12-01', net_total: 100, amount_paid: 100 }] };
  assert.throws(() => imp.apply(db, bad, { cutoffDate: cutoff, batch: 'b2' }), /رقم فاتورة/);
});

console.log('\n' + pass + ' / 12 passed');
process.exit(pass === 12 ? 0 : 1);
