// تنزيل فواتير المحل من السحابة على جهاز تاني: إضافة بس، مفيش تكرار، والقديم
// يفضل صفر نقاط. الاختبارات بتشغّل نفس شكل الحمولة اللي shop_pull بيرجّعها.
const Database = require('better-sqlite3');
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const crm = require('../database/crm');
const v14 = require('../database/redesign-v14');
const pull = require('../database/invoice-pull');

let pass = 0;
const ok = (label, fn) => { fn(); pass += 1; console.log('PASS  ' + label); };

function freshDb() {
  const db = new Database(':memory:');
  db.exec(fs.readFileSync(path.join(__dirname, '..', 'database', 'schema.sql'), 'utf8'));
  const runSafe = (s) => { try { db.exec(s); } catch (e) {} };
  v14.migrate(db, runSafe);
  crm.migrate(db, runSafe);
  // نفس اللي بيحصل عند فتح البرنامج: الأعمدة الناقصة بتتضاف
  require('../database/ensure-columns').ensureColumns(db, () => {});
  return db;
}

const cutoff = '2027-01-01';
const db = freshDb();
db.prepare("INSERT INTO app_config (key, value) VALUES ('loyalty_cutoff_date', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(cutoff);

// العملاء نازلين من السحابة (نفس اللي applyCustomer بيعمله)
const C1 = '11111111-1111-1111-1111-111111111111';
const C2 = '22222222-2222-2222-2222-222222222222';
const cust = db.prepare('INSERT INTO customers (name, phone, points_balance, cloud_id, opening_balance) VALUES (?, ?, 0, ?, 0)');
const c1 = Number(cust.run('أحمد فتحي', '01000000001', C1).lastInsertRowid);
const c2 = Number(cust.run('سيد المصري', '01000000003', C2).lastInsertRowid);

// حمولة shop_pull: فواتير المحل القديمة (source='shop' في السحابة)
const payload = {
  invoices: [
    { id: 'aaaa-1', customer_id: C1, customer_local_id: 1, invoice_number: '1001', invoice_date: '2026-11-08', status: 'تم التسليم', net_total: 525, amount_paid: 525, remaining: 0, points_earned: 52, points_redeemed: 0, is_deleted: false },
    { id: 'aaaa-2', customer_id: C1, customer_local_id: 1, invoice_number: '1002', invoice_date: '2026-11-09', status: 'تم التسليم', net_total: 2000, amount_paid: 2000, remaining: 0, points_earned: 200, points_redeemed: 0, is_deleted: false },
    { id: 'aaaa-3', customer_id: C2, customer_local_id: 2, invoice_number: '1003', invoice_date: '2026-12-05', status: 'تم التسليم', net_total: 1000, amount_paid: 250, remaining: 750, points_earned: 100, points_redeemed: 0, is_deleted: false },
    { id: 'aaaa-4', customer_id: C2, customer_local_id: 2, invoice_number: '1004', invoice_date: '2026-12-06', status: 'تم التسليم', net_total: 500, amount_paid: 500, remaining: 0, points_earned: 50, points_redeemed: 0, is_deleted: true }
  ],
  items: [
    { id: 'item-1', invoice_id: 'aaaa-1', service_name: 'قميص', quantity: 2 },
    { id: 'item-2', invoice_id: 'aaaa-1', service_name: 'بنطلون', quantity: 1 },
    { id: 'item-3', invoice_id: 'aaaa-3', service_name: 'جاكيت', quantity: 1 }
  ]
};

const first = pull.applyPulledInvoices(db, payload.invoices, { items: payload.items });

ok('التنزيل الأول: ٣ فواتير دخلت (المسحوبة اترمت) و٣ بنود', () => {
  assert.strictEqual(first.inserted, 3);
  assert.strictEqual(first.items, 3);
  assert.strictEqual(Number(db.prepare('SELECT COUNT(*) AS n FROM invoices').get().n), 3);
  assert.strictEqual(Number(db.prepare('SELECT COUNT(*) AS n FROM invoice_items').get().n), 3);
});

ok('الفواتير القديمة نزلت معلّمة مستوردة وصفر نقاط', () => {
  const rows = db.prepare('SELECT is_imported, points_earned, points_redeemed, source, import_batch FROM invoices').all();
  rows.forEach((r) => {
    assert.strictEqual(Number(r.is_imported), 1);
    assert.strictEqual(Number(r.points_earned), 0);
    assert.strictEqual(Number(r.points_redeemed), 0);
    assert.strictEqual(r.source, 'cloud');
    assert.strictEqual(r.import_batch, 'cloud');
  });
});

ok('النقاط صفر للعملاء رغم إن السحابة باعتة أرقام نقاط قديمة', () => {
  const pts = db.prepare('SELECT COALESCE(SUM(points_balance),0) AS n FROM customers').get().n;
  assert.strictEqual(Number(pts), 0);
  const ledger = Number(db.prepare('SELECT COUNT(*) AS n FROM loyalty_ledger').get().n);
  assert.strictEqual(ledger, 0);
});

ok('الأرصدة اتحسبت من الفواتير النازلة: أحمد ٠ وسيد ٧٥٠', () => {
  assert.strictEqual(Math.round(crm.balanceOf(db, c1)), 0);
  assert.strictEqual(Math.round(crm.balanceOf(db, c2)), 750);
  const stored = db.prepare('SELECT current_balance FROM customers WHERE id = ?').get(c2).current_balance;
  assert.strictEqual(Math.round(stored), 750);
});

ok('التصنيف «جديد» للكل بعد التنزيل', () => {
  assert.strictEqual(crm.tierForCustomer(db, c1).key, 'new');
  assert.strictEqual(crm.tierForCustomer(db, c2).key, 'new');
});

const second = pull.applyPulledInvoices(db, payload.invoices, { items: payload.items });

ok('التنزيل التاني: مفيش تكرار ومفيش بنود مكررة', () => {
  assert.strictEqual(second.inserted, 0);
  assert.strictEqual(second.existing, 3);
  assert.strictEqual(second.items, 0);
  assert.strictEqual(Number(db.prepare('SELECT COUNT(*) AS n FROM invoices').get().n), 3);
  assert.strictEqual(Number(db.prepare('SELECT COUNT(*) AS n FROM invoice_items').get().n), 3);
});

ok('مفيش كتابة فوق فاتورة موجودة: تعديل السحابة مش بيغيّر المحلي', () => {
  const edited = payload.invoices.map((x) => x.id === 'aaaa-1' ? Object.assign({}, x, { net_total: 9999, amount_paid: 0, remaining: 9999 }) : x);
  pull.applyPulledInvoices(db, edited, {});
  const row = db.prepare("SELECT net_total, amount_paid FROM invoices WHERE invoice_number = '1001'").get();
  assert.strictEqual(Number(row.net_total), 525);
  assert.strictEqual(Number(row.amount_paid), 525);
});

ok('فاتورة بنفس الرقم موجودة محليًا: بتتربط بالـcloud_id ومش بتتكرر', () => {
  const local = Number(db.prepare(`INSERT INTO invoices (invoice_number, customer_id, invoice_date, subtotal, net_total, amount_paid, remaining, status)
    VALUES ('2001', ?, '2026-12-20', 300, 300, 300, 0, 'تم التسليم')`).run(c1).lastInsertRowid);
  const res = pull.applyPulledInvoices(db, [{ id: 'aaaa-9', customer_id: C1, invoice_number: '2001', invoice_date: '2026-12-20', net_total: 300, amount_paid: 300, remaining: 0 }], {});
  assert.strictEqual(res.inserted, 0);
  assert.strictEqual(res.linked, 1);
  const row = db.prepare('SELECT cloud_id FROM invoices WHERE id = ?').get(local);
  assert.strictEqual(row.cloud_id, 'aaaa-9');
  assert.strictEqual(Number(db.prepare('SELECT COUNT(*) AS n FROM invoices').get().n), 4);
});

ok('فاتورة من غير عميل معروف: بتتخطى وبتتسجل في التقرير', () => {
  const res = pull.applyPulledInvoices(db, [{ id: 'aaaa-10', customer_id: 'لا-يوجد', invoice_number: '9999', invoice_date: '2026-12-21', net_total: 100 }], {});
  assert.strictEqual(res.inserted, 0);
  assert.strictEqual(res.noCustomerCount, 1);
  assert.strictEqual(Number(db.prepare("SELECT COUNT(*) AS n FROM invoices WHERE invoice_number = '9999'").get().n), 0);
});

ok('فاتورة جديدة بعد يوم التشغيل: تتنزل من غير علامة استيراد ونقاطها من السحابة بس', () => {
  const res = pull.applyPulledInvoices(db, [{ id: 'aaaa-11', customer_id: C1, invoice_number: '3001', invoice_date: '2027-01-05', net_total: 800, amount_paid: 800, remaining: 0, points_earned: 80 }], {});
  assert.strictEqual(res.inserted, 1);
  const row = db.prepare("SELECT is_imported, points_earned FROM invoices WHERE invoice_number = '3001'").get();
  assert.strictEqual(Number(row.is_imported), 0);
  assert.strictEqual(Number(row.points_earned), 80);
  // رصيد العميل ما اتحركش بالنقاط: الديسكتوب هو المصدر
  assert.strictEqual(Number(db.prepare('SELECT points_balance FROM customers WHERE id = ?').get(c1).points_balance), 0);
});

ok('فاتورة من غير عميل (مسودة الخياط) بتنزل عادي وتتعلم مستوردة', () => {
  const res = pull.applyPulledInvoices(db, [{ id: 'aaaa-13', customer_id: null, invoice_number: 'ART-1', invoice_date: '2026-12-18', status: 'استلام الطلب', needs_pricing: true, net_total: 0, amount_paid: 0, remaining: 0 }], {});
  assert.strictEqual(res.inserted, 1);
  assert.strictEqual(res.noCustomerCount, 0);
  const row = db.prepare("SELECT customer_id, is_imported, needs_pricing FROM invoices WHERE invoice_number = 'ART-1'").get();
  assert.strictEqual(row.customer_id, null);
  assert.strictEqual(Number(row.is_imported), 1);
  assert.strictEqual(Number(row.needs_pricing), 1);
});

ok('مفتاح الإيقاف: sync_pull_invoices = 0 بيوقف التنزيل خالص', () => {
  db.prepare("INSERT INTO app_config (key, value) VALUES ('sync_pull_invoices', '0') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run();
  const res = pull.applyPulledInvoices(db, [{ id: 'aaaa-12', customer_id: C1, invoice_number: '4001', invoice_date: '2027-01-06', net_total: 100 }], {});
  assert.strictEqual(res.disabled, true);
  assert.strictEqual(Number(db.prepare("SELECT COUNT(*) AS n FROM invoices WHERE invoice_number = '4001'").get().n), 0);
  db.prepare("DELETE FROM app_config WHERE key = 'sync_pull_invoices'").run();
});

ok('حمولة فاضية أو مش موجودة: مفيش كسر', () => {
  assert.strictEqual(pull.applyPulledInvoices(db, [], {}).inserted, 0);
  assert.strictEqual(pull.applyPulledInvoices(db, null, {}).inserted, 0);
});

console.log('\n' + pass + ' / 13 passed');
process.exit(pass === 13 ? 0 : 1);
