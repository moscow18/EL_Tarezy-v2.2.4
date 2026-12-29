// نسبة عمولة الخياط بقت على الفاتورة نفسها حسب نوع الشغل (تفصيل ٥٠٪ / تصليح
// ٣٣.٣٣٤٪)، والمرتب بيتحسب من مجموع (المدفوع × نسبة كل فاتورة). والاختبار ده
// بيمسك كمان دمج حسابين صنايعي: كل شغله بيتنقل، والصف التاني بيتعلّم مدموج.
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
const me = require(path.join(root, 'database/merge-employees.js'));

// ─── ١) نسبة الفاتورة من نوع الشغل ─────────────────────────────────────────
const T = Number(db.prepare("INSERT INTO employees (name, job_title, employee_type, commission_percent, is_active) VALUES ('تفصيل','ترزي','ترزي',50,1)").run().lastInsertRowid);
const M = Number(db.prepare("INSERT INTO employees (name, job_title, employee_type, commission_percent, is_active) VALUES ('محمد القصاص','ترزي','ترزي',33.334,1)").run().lastInsertRowid);

const detail = tc.percentFor(db, [{ service_name: 'تفصيل بنطلون قماش', category_name: 'تفصيل' }], T);
assert.strictEqual(detail.percent, 50, 'تفصيل did not take 50%');
assert.strictEqual(detail.source, 'type_detail');
const repair = tc.percentFor(db, [{ service_name: 'سوستة سحرية', category_name: 'سوارية تصليح' }], M);
assert.strictEqual(repair.percent, 33.334, 'تصليح did not take 33.334%');
assert.strictEqual(repair.source, 'type_repair');
const mixed = tc.percentFor(db, [{ service_name: 'تفصيل كم' }, { service_name: 'تصليح سوستة' }], M);
assert.strictEqual(mixed.source, 'fallback_mixed', 'a mixed invoice did not fall back');
assert.strictEqual(mixed.percent, 33.334, 'the mixed fallback is not the employee percent');
const unknown = tc.percentFor(db, [{ service_name: 'قميص' }], T);
assert.strictEqual(unknown.source, 'fallback_unknown');
assert.strictEqual(unknown.percent, 50, 'the unknown fallback is not the employee percent');

// الفاتورة بتتخزن عليها النسبة (المسار الحقيقي بيستدعي stampInvoice جوه الحفظ)
const mkInv = (num, emp, total, paid, items, date) => {
  const id = Number(db.prepare(`INSERT INTO invoices (invoice_number, tailor_id, invoice_date, net_total, amount_paid, remaining, status)
    VALUES (?,?,?,?,?,?, 'تحت الشغل')`).run(num, emp, date || new Date().toISOString().slice(0, 10), total, paid, Math.max(0, total - paid)).lastInsertRowid);
  for (const it of items) {
    db.prepare('INSERT INTO invoice_items (invoice_id, service_name, category_name, sell_price, quantity, total) VALUES (?,?,?,?,1,?)')
      .run(id, it.service_name || '', it.category_name || '', total, total);
  }
  tc.stampInvoice(db, id, items, emp);
  return id;
};

const month = new Date().toISOString().slice(0, 7);
const i1 = mkInv('C-1', T, 1000, 1000, [{ service_name: 'تفصيل جاكيت' }]);
const i2 = mkInv('C-2', M, 600, 600, [{ service_name: 'تصليح سوستة' }]);
const i3 = mkInv('C-3', T, 400, 200, [{ service_name: 'قميص' }]);
assert.strictEqual(Number(db.prepare('SELECT tailor_commission_percent AS p FROM invoices WHERE id=?').get(i1).p), 50);
assert.strictEqual(Number(db.prepare('SELECT tailor_commission_percent AS p FROM invoices WHERE id=?').get(i2).p), 33.334);
assert.strictEqual(Number(db.prepare('SELECT tailor_commission_percent AS p FROM invoices WHERE id=?').get(i3).p), 50);

// ─── ٢) عمولة الشهر = مجموع (المدفوع × نسبة كل فاتورة) ─────────────────────
const cT = tc.commissionForMonth(db, T, month);
assert.strictEqual(cT.paid_sales, 1200, 'paid sales base is wrong: ' + cT.paid_sales);
assert.strictEqual(cT.commission, 600, 'commission is wrong (500 + 100): ' + cT.commission);
assert.strictEqual(cT.by_type.detail, 500, 'the detail split is wrong');
assert.strictEqual(cT.by_type.fallback, 100, 'the fallback split is wrong');
const cM = tc.commissionForMonth(db, M, month);
assert.strictEqual(cM.commission, Math.round(600 * 0.33334 * 100) / 100, 'repair commission is wrong');

// ─── ٣) الترحيل: فواتير قديمة من غير نسبة تاخد نسبة حسابها ──────────────────
db.prepare('UPDATE invoices SET tailor_commission_percent = NULL, commission_source = NULL').run();
const dry = tc.backfill(db, { dryRun: true });
assert.strictEqual(dry.candidates, 3, 'the backfill did not see the three invoices');
assert.strictEqual(dry.filled, 0, 'a dry run wrote something');
const done = tc.backfill(db, { dryRun: false });
assert.strictEqual(done.filled, 3, 'the backfill did not fill three invoices');
assert.strictEqual(Number(db.prepare('SELECT tailor_commission_percent AS p FROM invoices WHERE id=?').get(i1).p), 50, 'backfill used the wrong account percent');

// ─── ٤) دمج الحسابين ───────────────────────────────────────────────────────
const pv = me.preview(db, T, M, month);
assert.strictEqual(pv.canMerge, true, 'preview refused: ' + pv.blockers.join(' / '));
assert.strictEqual(pv.moved['invoices.tailor_id'], 1, 'preview did not see the invoice that moves');

const res = me.merge(db, T, M, { name: 'محمد القصاص', commission_percent: 50, monthly_salary: 3000 });
assert.strictEqual(res.moved['invoices.tailor_id'], 1, 'the invoice did not move');
assert.strictEqual(Number(res.keep.invoices), 3, 'the survivor does not hold all three invoices');
assert.strictEqual(Number(db.prepare('SELECT COUNT(*) AS n FROM invoices WHERE tailor_id = ?').get(M).n), 0, 'an invoice still points at the merged account');

const mergedRow = db.prepare('SELECT * FROM employees WHERE id = ?').get(M);
assert.ok(mergedRow, 'the merged employee row was deleted');
assert.strictEqual(Number(mergedRow.merged_into), T, 'the merged row does not point at the survivor');
assert.strictEqual(Number(mergedRow.is_active), 0, 'the merged row is still active');
assert.ok(String(mergedRow.name).includes('مدموج'), 'the merged row is not marked in its name');

// الفواتير محتفظة بنسبتها القديمة بعد الدمج (ده اللي بيحمي فلوس الشهور القديمة)
assert.strictEqual(Number(db.prepare('SELECT tailor_commission_percent AS p FROM invoices WHERE id=?').get(i2).p), 33.334, 'the repair invoice lost its percent after the merge');
const after = tc.commissionForMonth(db, T, month);
assert.strictEqual(after.commission, 800, 'commission after the merge is wrong: ' + after.commission);

// ─── ٥) الـ IPC: نسخة احتياطية + سجل عمليات + صلاحية ───────────────────────
db.prepare("INSERT INTO users (username, password_hash, role, is_active) VALUES ('owner', ?, 'owner', 1)").run(bcrypt.hashSync('pass1234', 4));
assert.ok(h.call('auth:login', 'owner', 'pass1234').success, 'owner login failed');
const X = Number(db.prepare("INSERT INTO employees (name, job_title, commission_percent, is_active) VALUES ('صنايعي أ','ترزي',50,1)").run().lastInsertRowid);
const Y = Number(db.prepare("INSERT INTO employees (name, job_title, commission_percent, is_active) VALUES ('صنايعي أ','ترزي',33.334,1)").run().lastInsertRowid);
const viaIpc = h.call('hr:merge', { keepId: X, dropId: Y, name: 'صنايعي أ', commission_percent: 50 });
assert.ok(viaIpc.success, 'the IPC merge failed: ' + viaIpc.error);
assert.ok(viaIpc.data.backup && fs.existsSync(viaIpc.data.backup.path), 'no backup file before the merge');
const audit = db.prepare("SELECT * FROM audit_log WHERE action = 'merge_employees' ORDER BY id DESC LIMIT 1").get();
assert.ok(audit, 'the merge is not in the audit log');

console.log('tailor-commission: all checks passed');
