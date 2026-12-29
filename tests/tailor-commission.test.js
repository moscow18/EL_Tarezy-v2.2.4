// نوع الشغل بيختاره صاحب المحل بنفسه وقت التسعير على جهاز المحل: تفصيل ٥٠٪ ولا
// تصليح ٣٣.٣٣٤٪. الاختيار بيتخزن على الفاتورة نفسها، والعمولة بتتحسب منه.
// مفيش استنتاج من اسم الحساب ولا من اسم البند، والفواتير القديمة ما بتتغيّرش.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const bcrypt = require('bcryptjs');
const load = require('./harness.js');

const root = path.join(__dirname, '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'elt-comm-'));
const h = load(root, dir);
const db = h.db;
const tc = require(path.join(root, 'database/tailor-commission.js'));

const month = new Date().toISOString().slice(0, 7);

// ─── ١) نسب المحل ───────────────────────────────────────────────────────────
const shop = tc.shopPercents(db);
assert.strictEqual(shop.detail, 50, 'detail percent is not 50');
assert.strictEqual(shop.repair, 33.334, 'repair percent is not 33.334');

// ─── ٢) النسبة بتتحدد من اختيار المستخدم، مش من البنود ──────────────────────
const T = Number(db.prepare("INSERT INTO employees (name, job_title, employee_type, commission_percent, is_active) VALUES ('تفصيل','ترزي','ترزي',50,1)").run().lastInsertRowid);
const M = Number(db.prepare("INSERT INTO employees (name, job_title, employee_type, commission_percent, is_active) VALUES ('محمد القصاص','ترزي','ترزي',33.334,1)").run().lastInsertRowid);

const mkInv = (num, emp, total, paid, date) => Number(db.prepare(`INSERT INTO invoices (invoice_number, tailor_id, invoice_date, net_total, amount_paid, remaining, status)
    VALUES (?,?,?,?,?,?, 'تحت الشغل')`).run(num, emp, date || new Date().toISOString().slice(0, 10), total, paid, Math.max(0, total - paid)).lastInsertRowid);

const i1 = mkInv('C-1', T, 1000, 1000);
const i2 = mkInv('C-2', M, 600, 600);

assert.strictEqual(tc.stampInvoice(db, i1, 'detail').percent, 50);
assert.strictEqual(tc.stampInvoice(db, i2, 'repair').percent, 33.334);
assert.strictEqual(tc.stampInvoice(db, i1, 'repair').percent, 33.334, 'the choice did not drive the percent');

// الاختيار بيتخزن على الفاتورة نفسها
assert.strictEqual(tc.stampInvoice(db, i1, 'detail').source, 'manual_detail');
assert.strictEqual(db.prepare('SELECT commission_work_type AS w FROM invoices WHERE id=?').get(i1).w, 'detail');
assert.strictEqual(db.prepare('SELECT tailor_commission_percent AS p FROM invoices WHERE id=?').get(i2).p, 33.334);
assert.strictEqual(db.prepare('SELECT commission_source AS s FROM invoices WHERE id=?').get(i2).s, 'manual_repair');

// العربي مقبول زي الإنجليزي
assert.strictEqual(tc.normalizeWorkType('تفصيل'), 'detail');
assert.strictEqual(tc.normalizeWorkType('تصليح'), 'repair');
assert.strictEqual(tc.normalizeWorkType(''), null);

// من غير اختيار: مفيش نسبة بتتكتب (مفيش استنتاج)
const i3 = mkInv('C-3', T, 400, 200);
const none = tc.stampInvoice(db, i3, null);
assert.strictEqual(none.percent, null, 'an invoice with no choice got a percent');
assert.strictEqual(db.prepare('SELECT tailor_commission_percent AS p FROM invoices WHERE id=?').get(i3).p, null);

// ─── ٣) عمولة الشهر من النوع المخزّن + التفصيل على النوعين ─────────────────
const cT = tc.commissionForMonth(db, T, month);
assert.strictEqual(cT.paid_sales, 1200, 'paid sales base is wrong: ' + cT.paid_sales);
assert.strictEqual(cT.commission, 600, 'commission is wrong (500 detail + 100 legacy at 50): ' + cT.commission);
assert.strictEqual(cT.detail.invoices, 1, 'detail invoice count is wrong');
assert.strictEqual(cT.detail.commission, 500, 'detail commission is wrong');
assert.strictEqual(cT.unset.invoices, 1, 'the invoice with no work type is not in its own bucket');
assert.strictEqual(cT.unset.commission, 100, 'the legacy invoice commission is wrong');
assert.strictEqual(cT.repair.invoices, 0, 'a repair invoice leaked into the detail account');

const cM = tc.commissionForMonth(db, M, month);
assert.strictEqual(cM.repair.invoices, 1, 'repair invoice count is wrong');
assert.strictEqual(cM.repair.commission, Math.round(600 * 0.33334 * 100) / 100, 'repair commission is wrong');
assert.strictEqual(cM.commission, cM.repair.commission, 'the repair account picked up another type');

// ─── ٤) الحفظ من نقطة البيع: النوع إجباري ومعاه بيتختم ─────────────────────
db.prepare("INSERT INTO users (username, password_hash, role, is_active) VALUES ('owner', ?, 'owner', 1)").run(bcrypt.hashSync('pass1234', 4));
assert.ok(h.call('auth:login', 'owner', 'pass1234').success, 'owner login failed');
const cust = Number(db.prepare("INSERT INTO customers (name, phone) VALUES ('عميل','01000000000')").run().lastInsertRowid);
let r = h.call('db:saveInvoice', {
  customer_id: cust, tailor_id: T, subtotal: 500, net_total: 500, amount_paid: 500, remaining: 0
}, [{ service_name: 'بدلة', sell_price: 500, quantity: 1, total: 500 }]);
assert.strictEqual(r.success, false, 'an invoice was saved with no work type');
assert.ok(String(r.error).includes('نوع الشغل'), 'the error does not ask for the work type: ' + r.error);

r = h.call('db:saveInvoice', {
  customer_id: cust, tailor_id: T, work_type: 'repair', subtotal: 500, net_total: 500, amount_paid: 500, remaining: 0
}, [{ service_name: 'بدلة', sell_price: 500, quantity: 1, total: 500 }]);
assert.ok(r.success, r.error);
const saved = db.prepare('SELECT tailor_commission_percent AS p, commission_work_type AS w FROM invoices WHERE id=?').get(r.data.invoiceId);
assert.strictEqual(saved.w, 'repair', 'the work type is not stored on the invoice');
assert.strictEqual(saved.p, 33.334, 'the invoice took the account percent instead of the chosen type');

// ─── ٥) الفواتير القديمة: مفيش ترحيل ومفيش تغيير ───────────────────────────
db.prepare('UPDATE invoices SET tailor_commission_percent = NULL, commission_source = NULL, commission_work_type = NULL WHERE id IN (?,?)').run(i1, i2);
const backfill = h.call('hr:commissionBackfill', { dryRun: false });
assert.strictEqual(backfill.success, false, 'the old-invoice backfill still runs');
assert.strictEqual(db.prepare('SELECT tailor_commission_percent AS p FROM invoices WHERE id=?').get(i1).p, null, 'an old invoice was stamped');

// ─── ٦) دمج الحسابين متوقف: مفيش مسار بيوصله ───────────────────────────────
const X = Number(db.prepare("INSERT INTO employees (name, job_title, commission_percent, is_active) VALUES ('صنايعي أ','ترزي',50,1)").run().lastInsertRowid);
const Y = Number(db.prepare("INSERT INTO employees (name, job_title, commission_percent, is_active) VALUES ('صنايعي أ','ترزي',33.334,1)").run().lastInsertRowid);
for (const name of ['hr:merge', 'hr:mergePreview', 'hr:mergeDuplicates']) {
  const res = h.call(name, { keepId: X, dropId: Y, name: 'صنايعي أ', commission_percent: 50 });
  assert.strictEqual(res.success, false, name + ' is still reachable');
}
assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM employees WHERE merged_into IS NOT NULL').get().n, 0, 'an employee was merged');
assert.strictEqual(Number(db.prepare('SELECT is_active FROM employees WHERE id=?').get(Y).is_active), 1, 'an employee was deactivated');

// ─── ٧) شاشة الموظفين مفيهاش زرار دمج ──────────────────────────────────────
const hrHtml = fs.readFileSync(path.join(root, 'renderer/hr.html'), 'utf8');
assert.ok(!hrHtml.includes('openEmpMerge'), 'the merge button is still in the employees screen');
assert.ok(!hrHtml.includes('empMergeModal'), 'the merge dialog is still in the employees screen');
const posHtml = fs.readFileSync(path.join(root, 'renderer/pos-invoice.html'), 'utf8');
assert.ok(posHtml.includes('checkoutWorkType'), 'the pricing screen has no work-type choice');

console.log('tailor-commission: all checks passed');
