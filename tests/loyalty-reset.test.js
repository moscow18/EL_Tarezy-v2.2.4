// تصفير نقاط الترحيل على جهاز المحل: البيانات نازلة من السحابة بالفواتير القديمة،
// والزرار بيعلمها تاريخ بس ويصفّر النقاط والسلّم والتصنيف — من غير ما يلمس فلوس.
const Database = require('better-sqlite3');
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const crm = require('../database/crm');
const v14 = require('../database/redesign-v14');
const reset = require('../database/loyalty-reset');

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

// جهاز المحل بعد أول تنزيل: ٣ عملاء، ١٢ فاتورة قديمة، نقاط وسلّم من النظام القديم
function seeded() {
  const db = freshDb();
  const mk = db.prepare("INSERT INTO customers (name, phone, points_balance, loyalty_use_count, opening_balance) VALUES (?, ?, ?, ?, 0)");
  const a = Number(mk.run('أحمد فتحي', '01000000001', 340, 2).lastInsertRowid);
  const b = Number(mk.run('سيد المصري', '01000000003', 120, 1).lastInsertRowid);
  const c = Number(mk.run('عميل قديم', '01000000009', 0, 0).lastInsertRowid);

  const inv = db.prepare(`INSERT INTO invoices (invoice_number, customer_id, invoice_date, subtotal, net_total, amount_paid, remaining, status, points_earned, points_redeemed, loyalty_discount)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'تم التسليم', ?, ?, ?)`);
  const ledger = db.prepare("INSERT INTO loyalty_ledger (customer_id, invoice_id, kind, points, note, created_at) VALUES (?, ?, 'earned', ?, 'نقاط قديمة', ?)");
  let n = 0;
  for (let i = 0; i < 10; i++) {
    const net = 2000;
    const id = Number(inv.run('OLD-' + i, a, '2026-11-0' + ((i % 9) + 1), net, net, net, 0, 20, 0, 0).lastInsertRowid);
    ledger.run(a, id, 20, '2026-11-0' + ((i % 9) + 1) + 'T10:00:00'); n++;
  }
  const big = Number(inv.run('BIG-1', a, '2026-10-01', 20000, 20000, 20000, 0, 200, 0, 0).lastInsertRowid);
  ledger.run(a, big, 200, '2026-10-01T10:00:00'); n++;
  const sid = Number(inv.run('S-1', b, '2026-12-05', 1000, 1000, 250, 750, 10, 0, 0).lastInsertRowid);
  ledger.run(b, sid, 10, '2026-12-05T10:00:00'); n++;
  // خصم ولاء قديم اتخصم على فاتورة (المبلغ ثابت في net_total)
  inv.run('S-2', b, '2026-12-06', 500, 450, 450, 0, 5, 0, 50);
  // رصيد مخزّن زي ما هو مكتوب (المصدر)
  db.prepare('UPDATE customers SET current_balance = 750 WHERE id = ?').run(b);
  return { db, a, b, c, invoices: n + 1 };
}

const { db, a, b, c, invoices } = seeded();
// أرقام قبل التصفير — عشان نثبت إن الفلوس ما اتلمستش
const balancesBefore = Number(db.prepare('SELECT COALESCE(SUM(current_balance),0) AS n FROM customers').get().n);
const paidBefore = Number(db.prepare('SELECT COALESCE(SUM(amount_paid),0) AS n FROM invoices').get().n);

const dry = reset.scan(db, { cutoff });

ok('الفحص قبل التنفيذ: ١٣ فاتورة هتتعلم، ٢ عميل هيتصفّر، ٤٦٠ نقطة هتتشال', () => {
  assert.strictEqual(dry.invoicesTotal, 13);
  assert.strictEqual(dry.willMark, 13);
  assert.strictEqual(dry.customersTotal, 3);
  assert.strictEqual(dry.customersWithPoints, 2);
  assert.strictEqual(dry.pointsTotal, 460);
  assert.strictEqual(dry.ladderUses, 3);
  assert.strictEqual(dry.ledgerRows, 12);
  assert.strictEqual(dry.ledgerPoints, 410);
  assert.strictEqual(dry.done, false);
});

const report = reset.apply(db, { cutoff, batch: 'reset-20270101' });

ok('التنفيذ: الفواتير اتعلمت مستوردة وبنفس دفعة الترحيل', () => {
  assert.strictEqual(report.marked, 13);
  const row = db.prepare("SELECT is_imported, source, import_batch, imported_at FROM invoices WHERE invoice_number = 'OLD-3'").get();
  assert.strictEqual(Number(row.is_imported), 1);
  assert.strictEqual(row.source, 'import');
  assert.strictEqual(row.import_batch, 'reset-20270101');
  assert.ok(row.imported_at);
});

ok('النقاط والسلّم اتصفّروا: صفر رصيد وصفر استخدام', () => {
  const rows = db.prepare('SELECT points_balance, loyalty_use_count FROM customers').all();
  rows.forEach((r) => { assert.strictEqual(Number(r.points_balance || 0), 0); assert.strictEqual(Number(r.loyalty_use_count || 0), 0); });
  assert.strictEqual(Number(db.prepare('SELECT COUNT(*) AS n FROM loyalty_ledger').get().n), 0);
  assert.strictEqual(report.customersZeroed, 2);
  assert.strictEqual(report.ledgerDeleted, 12);
});

ok('الفلوس ما اتلمستش: الأرصدة والمدفوع وعدد الفواتير زي ما هم', () => {
  const balancesAfter = Number(db.prepare('SELECT COALESCE(SUM(current_balance),0) AS n FROM customers').get().n);
  const paidAfter = Number(db.prepare('SELECT COALESCE(SUM(amount_paid),0) AS n FROM invoices').get().n);
  assert.strictEqual(balancesAfter, balancesBefore);
  assert.strictEqual(paidAfter, paidBefore);
  assert.strictEqual(Number(db.prepare('SELECT COUNT(*) AS n FROM invoices').get().n), invoices);
  assert.strictEqual(report.unchanged.balances, true);
  assert.strictEqual(report.unchanged.invoices, true);
});

ok('كشف الحساب زي ما هو: رصيد سيد ٧٥٠ والحركات كلها موجودة', () => {
  const st = crm.ledger(db, b);
  assert.strictEqual(Math.round(st.balance), 750);
  const rows = db.prepare('SELECT COUNT(*) AS n FROM invoices WHERE customer_id = ?').get(b).n;
  assert.strictEqual(Number(rows), 2);
});

ok('التصنيف من الصفر: الكل «جديد» بعد التصفير', () => {
  const t = crm.tierForCustomer(db, a);
  assert.strictEqual(t.key, 'new');
  const counts = crm.tierCounts(db, { cutoff });
  assert.strictEqual(counts.new, 3);
  assert.strictEqual((counts.regular || 0) + (counts.vip || 0) + (counts.gold || 0), 0);
});

ok('الفحص بعد التنفيذ كله أخضر', () => {
  const v = reset.verify(db, { cutoff, balancesBefore, invoicesBefore: invoices });
  const bad = v.checks.filter((x) => !x.ok);
  assert.strictEqual(bad.length, 0, JSON.stringify(bad));
  assert.strictEqual(v.ok, true);
});

ok('عميل عنده ٢٠,٠٠٠ ج فواتير قديمة = «جديد» بعد التصفير', () => {
  const spent = Number(db.prepare("SELECT COALESCE(SUM(net_total),0) AS n FROM invoices WHERE customer_id = ?").get(a).n);
  assert.ok(spent >= 40000);
  assert.strictEqual(crm.tierForCustomer(db, a).key, 'new');
});

ok('أول فاتورة جديدة بعد التصفير بتدي نقاطها بس (٥٠٠ ج = ٥٠ نقطة)', () => {
  const id = Number(db.prepare(`INSERT INTO invoices (invoice_number, customer_id, invoice_date, subtotal, net_total, amount_paid, remaining, status, is_imported)
    VALUES ('NEW-1', ?, '2027-01-02', 500, 500, 500, 0, 'تم التسليم', 0)`).run(a).lastInsertRowid);
  const r = v14.applyInvoiceLoyalty(db, id, a, 500, false);
  assert.strictEqual(r.earned, 50);
  assert.strictEqual(Number(db.prepare('SELECT points_balance FROM customers WHERE id = ?').get(a).points_balance), 50);
  assert.strictEqual(Number(db.prepare('SELECT points_earned FROM invoices WHERE id = ?').get(id).points_earned), 50);
});

ok('لو فاتورة قديمة عدّت على محرك النقاط تاني، بتفضل صفر', () => {
  const old = db.prepare("SELECT id FROM invoices WHERE invoice_number = 'BIG-1'").get().id;
  const r = v14.applyInvoiceLoyalty(db, old, a, 20000, false);
  assert.strictEqual(r.earned, 0);
  assert.strictEqual(r.excluded, true);
  assert.strictEqual(Number(db.prepare('SELECT points_earned FROM invoices WHERE id = ?').get(old).points_earned), 0);
});

ok('مزامنة جهاز تاني: الفواتير النازلة من السحابة بتفضل صفر نقاط', () => {
  // جهاز تاني: نفس العملاء نازلين من السحابة بالنقاط اللي في السحابة (صفر بعد الدفع)
  const db2 = freshDb();
  reset.ensureColumns(db2);
  const mk = db2.prepare("INSERT INTO customers (name, phone, points_balance) VALUES (?, ?, ?)");
  const a2 = Number(mk.run('أحمد فتحي', '01000000001', 0).lastInsertRowid);
  // الفواتير لو نزلت، بتنزل بالعلامة — والمحرك مش بيديها نقاط
  db2.prepare("INSERT INTO app_config (key, value) VALUES ('loyalty_cutoff_date', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(cutoff);
  const id2 = Number(db2.prepare(`INSERT INTO invoices (invoice_number, customer_id, invoice_date, subtotal, net_total, amount_paid, remaining, status, is_imported)
    VALUES ('OLD-3', ?, '2026-11-04', 2000, 2000, 2000, 0, 'تم التسليم', 1)`).run(a2).lastInsertRowid);
  assert.strictEqual(v14.applyInvoiceLoyalty(db2, id2, a2, 2000, false).earned, 0);
  assert.strictEqual(Number(db2.prepare('SELECT points_balance FROM customers WHERE id = ?').get(a2).points_balance), 0);
  assert.strictEqual(crm.tierForCustomer(db2, a2).key, 'new');
});

ok('التشغيل التاني آمن: مش بيعيد التعلم ولا بيلمس الفواتير الجديدة', () => {
  const again = reset.apply(db, { cutoff, batch: 'reset-20270101' });
  assert.strictEqual(again.marked, 0);
  const fresh = db.prepare("SELECT is_imported, points_earned FROM invoices WHERE invoice_number = 'NEW-1'").get();
  assert.strictEqual(Number(fresh.is_imported), 0);
  assert.strictEqual(Number(fresh.points_earned), 50);
});

ok('نفس رقم النقاط على الأبليكيشن: الفحص بيمسك الفرق', () => {
  const rows = db.prepare('SELECT phone, points_balance FROM customers').all();
  const appPoints = {};
  rows.forEach((r) => { appPoints[String(r.phone).replace(/[^0-9]/g, '')] = Number(r.points_balance || 0); });
  const same = reset.verify(db, { cutoff, appPoints });
  assert.strictEqual(same.checks.find((x) => /الأبليكيشن/.test(x.name)).ok, true);
  appPoints['01000000001'] = 999;
  const diff = reset.verify(db, { cutoff, appPoints });
  assert.strictEqual(diff.checks.find((x) => /الأبليكيشن/.test(x.name)).ok, false);
});

console.log('\n' + pass + ' / 13 passed');
process.exit(pass === 13 ? 0 : 1);
