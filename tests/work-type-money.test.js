// ضمان الفلوس: نوع الشغل اللي بيتختار وقت التسعير هو اللي بيحدد العمولة، والشغل
// الجديد ما بيغيّرش ولا مليم في عمولات أي شهر قديم.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const bcrypt = require('bcryptjs');
const load = require('./harness.js');

const root = path.join(__dirname, '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'elt-wtm-'));
const h = load(root, dir);
const db = h.db;
const tc = require(path.join(root, 'database/tailor-commission.js'));

db.prepare("INSERT INTO users (username, password_hash, role, is_active) VALUES ('owner', ?, 'owner', 1)").run(bcrypt.hashSync('pass1234', 4));
assert.ok(h.call('auth:login', 'owner', 'pass1234').success, 'owner login failed');

const detail = Number(db.prepare("INSERT INTO employees (name, job_title, employee_type, commission_percent, is_active) VALUES ('تفصيل','ترزي','ترزي',50,1)").run().lastInsertRowid);
const repair = Number(db.prepare("INSERT INTO employees (name, job_title, employee_type, commission_percent, is_active) VALUES ('محمد القصاص','ترزي','ترزي',33.334,1)").run().lastInsertRowid);
const cust = Number(db.prepare("INSERT INTO customers (name, phone) VALUES ('عميل','01000000001')").run().lastInsertRowid);

// ─── شهور قديمة زي ما هي في المحل: فواتير من غير نوع ومن غير نسبة مخزّنة ─────
const oldInv = (num, emp, total, paid, date) => Number(db.prepare(`INSERT INTO invoices (invoice_number, customer_id, tailor_id, invoice_date, net_total, amount_paid, remaining, status)
  VALUES (?,?,?,?,?,?,?, 'تم التسليم')`).run(num, cust, emp, date, total, paid, Math.max(0, total - paid)).lastInsertRowid);
oldInv('OCT-1', detail, 1000, 1000, '2026-10-04');
oldInv('OCT-2', detail, 400, 200, '2026-10-19');
oldInv('OCT-3', repair, 600, 600, '2026-10-22');
oldInv('NOV-1', repair, 900, 900, '2026-11-06');

const before = {
  detail: JSON.stringify(tc.commissionForMonth(db, detail, '2026-10')),
  repair: JSON.stringify(tc.commissionForMonth(db, repair, '2026-10')),
  nov: JSON.stringify(tc.commissionForMonth(db, repair, '2026-11'))
};
assert.ok(JSON.parse(before.detail).commission > 0, 'the legacy month has no commission to protect');

// ─── شغل جديد النهاردة: النوع بيتختار وقت التسعير ──────────────────────────
const today = new Date().toISOString().slice(0, 10);
const save = (tailorId, workType, total, items) => h.call('db:saveInvoice', {
  customer_id: cust, tailor_id: tailorId, work_type: workType, invoice_date: today,
  subtotal: total, net_total: total, amount_paid: total, remaining: 0
}, items || [{ service_name: 'بدلة', sell_price: total, quantity: 1, total }]);

assert.ok(save(detail, 'detail', 1000).success, 'detail invoice save failed');
assert.ok(save(detail, 'detail', 500).success, 'detail invoice save failed');
assert.ok(save(repair, 'repair', 600).success, 'repair invoice save failed');
// فاتورة فيها بندين نوعهم مختلف: الاختيار اليدوي هو اللي بيحكم الفاتورة كلها
assert.ok(save(detail, 'repair', 300, [
  { service_name: 'تفصيل كم', sell_price: 150, quantity: 1, total: 150 },
  { service_name: 'تصليح سوستة', sell_price: 150, quantity: 1, total: 150 }
]).success, 'mixed invoice save failed');

// ─── العمولة الجديدة من النوع ──────────────────────────────────────────────
const month = today.slice(0, 7);
const now = tc.commissionForMonth(db, detail, month);
assert.strictEqual(now.detail.invoices, 2, 'detail invoice count is wrong');
assert.strictEqual(now.detail.commission, 750, 'detail commission is wrong (500 + 250): ' + now.detail.commission);
assert.strictEqual(now.repair.invoices, 1, 'the mixed invoice did not take the chosen type');
assert.strictEqual(now.repair.commission, 99, 'mixed invoice commission is wrong (300 at 33%)');
assert.strictEqual(now.unset.invoices, 0, 'a new invoice landed with no work type');

const rep = tc.commissionForMonth(db, repair, month);
assert.strictEqual(rep.repair.invoices, 1, 'repair invoice count is wrong');
assert.strictEqual(rep.repair.commission, 198, 'repair commission is wrong (600 at 33%)');

// ─── ولا مليم اتغيّر في الشهور القديمة ────────────────────────────────────
assert.strictEqual(JSON.stringify(tc.commissionForMonth(db, detail, '2026-10')), before.detail, 'October changed for the detail account');
assert.strictEqual(JSON.stringify(tc.commissionForMonth(db, repair, '2026-10')), before.repair, 'October changed for the repair account');
assert.strictEqual(JSON.stringify(tc.commissionForMonth(db, repair, '2026-11')), before.nov, 'November changed');
assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM invoices WHERE tailor_commission_percent IS NOT NULL AND invoice_date < ?').get(today).n, 0, 'old invoices were stamped');

// ─── الحساب مالوش نسبة للشغل الجديد: خانة النسبة في شاشة الموظف مقفولة ─────

// ─── الصنايعي الواحد بيطلعله صفين لو شغال النوعين ─────────────────────────
assert.ok(now.detail.commission > 0 && now.repair.commission > 0, 'one tailor did not get both work-type rows');
assert.strictEqual(Math.round((now.detail.commission + now.repair.commission) * 100) / 100, now.commission, 'the two rows do not add up to the total');

// ─── النسبتين قابلين للتعديل من إعدادات المحل (من غير كود) ──────────────────
const setRes = h.call('hr:percentSettings', { detail: 60, repair: 25 });
assert.ok(setRes.success, 'the percents could not be changed: ' + setRes.error);
assert.strictEqual(setRes.data.detail, 60);
assert.strictEqual(setRes.data.repair, 25);
assert.ok(save(detail, 'detail', 100).success, 'save after changing percents failed');
const afterPct = tc.commissionForMonth(db, detail, month);
assert.strictEqual(afterPct.detail.commission, 750 + 60, 'the new detail percent is not used on new invoices: ' + afterPct.detail.commission);
// والفواتير اللي اتختمت قبل التغيير محتفظة بنسبتها
assert.strictEqual(afterPct.repair.commission, 99, 'a stamped invoice changed with the settings');

const settingsHtml = fs.readFileSync(path.join(root, 'renderer/settings.html'), 'utf8');
assert.ok(settingsHtml.includes('commPctDetail') && settingsHtml.includes('commPctRepair'), 'the percents are not editable from the settings screen');

const hrHtml = fs.readFileSync(path.join(root, 'renderer/hr.html'), 'utf8');
assert.ok(/id="ne_commission"[^>]*disabled/.test(hrHtml), 'the employee percent field is still editable');

// ─── شاشة المرتب بتفصّل النوعين ────────────────────────────────────────────
const hrJs = fs.readFileSync(path.join(root, 'renderer/js/hr.js'), 'utf8');
assert.ok(hrJs.includes('عمولة تفصيل'), 'the payroll sheet has no detail line');
assert.ok(hrJs.includes('عمولة تصليح'), 'the payroll sheet has no repair line');

console.log('work-type-money: all checks passed');
