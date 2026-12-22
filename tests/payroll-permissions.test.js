// المرتبات للمالك: أي قراءة بترجّع رقم أجر لازم تتقفل بالصلاحية اللي بتحكمها في
// database/roles.js (finance.salaries)، والحجب في الـ main process مش في الشاشة.
// الاختبار ده بيبني محل بحسابات الأربع أدوار، وبيسأل بنفس الأسئلة اللي الشاشات
// بتسألها، وبيتأكد إن المدير بياخد الشخص من غير الفلوس، وإن الكتابة على المرتب
// مرفوضة، وإن مفيش رقم أجر واحد بيسرّب في أي payload.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const bcrypt = require('bcryptjs');
const load = require('./harness.js');
const roles = require('../database/roles.js');

const root = path.join(__dirname, '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'elt-pay-'));
const h = load(root, dir);
const db = h.db;

// ─── محل تجريبي: موظف واحد بمرتب معروف وراتب مصروف لشهر معروف ───────────────
const SALARY = 7500;
const NET = 6900;
const MONTH = '2026-12';
const PAYDAY = '2026-12-20';

const empId = db.prepare(`INSERT INTO employees
  (name, job_title, employee_type, is_active, monthly_salary, work_hours_per_day, salary_type)
  VALUES ('موظف تجريبي', 'بائع', 'موظف عادي', 1, ?, 8, 'ثابت')`).run(SALARY).lastInsertRowid;

db.prepare(`INSERT INTO salary_payments
  (employee_id, month, gross_salary, total_advances, deductions, incentives, net_salary, paid_date)
  VALUES (?,?,?,?,?,?,?,?)`).run(empId, MONTH, SALARY, 400, 200, 0, NET, PAYDAY);

db.prepare(`INSERT INTO expenses (description, amount, date) VALUES ('مصروف تجريبي', 500, ?)`).run(PAYDAY);

const addUser = (username, role) => {
  db.prepare('INSERT INTO users (username, password_hash, role, is_active) VALUES (?,?,?,1)')
    .run(username, bcrypt.hashSync('pass-' + username, 4), role);
  return username;
};
const OWNER = addUser('pay_owner', 'owner');
const MANAGER = addUser('pay_manager', 'manager');
const CASHIER = addUser('pay_cashier', 'cashier');
const CRAFTSMAN = addUser('pay_craftsman', 'craftsman');

const login = (u) => {
  const r = h.call('auth:login', u, 'pass-' + u);
  assert.ok(r.success, 'login failed for ' + u + ': ' + r.error);
  return r.data;
};

// كل مفاتيح الأجر اللي ممنوع تظهر
const PAY_KEYS = ['monthly_salary', 'gross_salary', 'net_salary'];
function assertNoPay(value, where) {
  const text = JSON.stringify(value === undefined ? null : value);
  for (const k of PAY_KEYS) {
    assert.strictEqual(text.indexOf(k), -1, `${where}: المفتاح ${k} ظهر في الـ payload`);
  }
}

// ─── الأدوار نفسها ──────────────────────────────────────────────────────────
assert.ok(roles.capsFor('owner')[0] === '*', 'المالك لازم يكون عنده كل حاجة');
assert.strictEqual(roles.capsFor('manager').indexOf('finance.salaries'), -1, 'المدير عنده المرتبات في roles.js');
assert.ok(roles.capsFor('manager').indexOf('hr.view') >= 0, 'المدير المفروض يشوف شئون الموظفين');
assert.strictEqual(roles.capsFor('cashier').indexOf('finance.salaries'), -1, 'الكاشير عنده المرتبات');
assert.strictEqual(roles.capsFor('craftsman').indexOf('finance.salaries'), -1, 'الخياط عنده المرتبات');

// ─── المالك: بيشوف كل حاجة (ده اللي بيخلي الاختبار معناه) ───────────────────
login(OWNER);
const ownerList = h.call('db:query', 'SELECT * FROM employees ORDER BY name', []);
assert.ok(ownerList.success, 'المالك اتمنع من قايمة الموظفين: ' + ownerList.error);
assert.ok(ownerList.data.some(e => e.monthly_salary === SALARY), 'المالك مش شايف المرتب');

const ownerPay = h.call('db:query', 'SELECT * FROM salary_payments', []);
assert.ok(ownerPay.success, 'المالك اتمنع من الرواتب: ' + ownerPay.error);
assert.strictEqual(ownerPay.data.length, 1, 'المالك مش شايف الرواتب');

const ownerDaily = h.call('db:getDailyReport', PAYDAY);
assert.ok(ownerDaily.success, 'تقرير اليوم فشل للمالك: ' + ownerDaily.error);
assert.strictEqual(ownerDaily.data.salaries.length, 1, 'تقرير اليوم مافيهوش الرواتب للمالك');
assert.strictEqual(ownerDaily.data.summary.salaries, NET, 'إجمالي الرواتب غلط للمالك');

const ownerCost = h.call('report:costTotals', '2026-12-01', '2026-12-31', MONTH);
assert.ok(ownerCost.success, 'تكلفة الشهر فشلت للمالك: ' + ownerCost.error);
assert.strictEqual(ownerCost.data.salaries, NET, 'بند الرواتب غلط للمالك');
assert.strictEqual(ownerCost.data.expenses, 500, 'المصروفات اتحسبت غلط للمالك');

// المالك بيصرف راتب، عشان سجل العمليات يبقى فيه حركة راتب حقيقية
const ownerPaid = h.call('db:paySalary', {
  employee_id: empId, month: '2026-11', gross_salary: SALARY,
  total_advances: 0, deductions: 0, incentives: 0, net_salary: SALARY, cash_amount: SALARY
});
assert.ok(ownerPaid.success, 'المالك مش قادر يصرف راتب: ' + ownerPaid.error);

const ownerAudit = h.call('audit:list', {});
assert.ok(ownerAudit.success, 'سجل العمليات فشل للمالك: ' + ownerAudit.error);
assert.ok(JSON.stringify(ownerAudit.data.rows).indexOf('net_salary') >= 0, 'سجل العمليات مافيهوش أرقام الراتب للمالك');

// ─── المدير: الشخص من غير الفلوس ────────────────────────────────────────────
const mgr = login(MANAGER);
assert.ok(mgr.perms.indexOf('finance.salaries') === -1, 'المدير داخل بصلاحية المرتبات');
assert.ok(mgr.perms.indexOf('hr.view') >= 0, 'المدير مش داخل بصلاحية شئون الموظفين');

const mgrList = h.call('db:query', 'SELECT * FROM employees ORDER BY name', []);
assert.ok(mgrList.success, 'المدير اتمنع من قايمة الموظفين كلها: ' + mgrList.error);
const mgrEmp = mgrList.data.find(e => e.id === empId);
assert.ok(mgrEmp, 'المدير مش شايف الموظف');
assert.strictEqual(mgrEmp.name, 'موظف تجريبي', 'المدير مش شايف اسم الموظف');
assert.strictEqual(mgrEmp.job_title, 'بائع', 'المدير مش شايف الوظيفة');
assertNoPay(mgrList, 'قايمة الموظفين للمدير');
assert.ok(!('monthly_salary' in mgrEmp), 'عمود المرتب راجع للمدير في القايمة');

// الطلبات المباشرة على الأجر
const refusals = [
  ['db:query', 'SELECT monthly_salary FROM employees', []],
  ['db:query', 'SELECT * FROM salary_payments', []],
  ['db:queryOne', 'SELECT COALESCE(SUM(net_salary),0) AS t FROM salary_payments WHERE month=?', [MONTH]],
  ['db:queryOne', 'SELECT gross_salary FROM salary_payments WHERE employee_id=?', [empId]],
  ['db:query', 'SELECT e.name, s.net_salary FROM salary_payments s JOIN employees e ON e.id=s.employee_id', []]
];
for (const [fn, sql, params] of refusals) {
  const r = h.call(fn, sql, params);
  assert.strictEqual(r.success, false, `المدير نجح في: ${sql}`);
  assert.ok(/ACCESS_DENIED/.test(r.error || ''), `الرفض مش واضح في: ${sql} → ${r.error}`);
}

// الكتابة على الأجر
const upd = h.call('db:run', 'UPDATE employees SET monthly_salary=? WHERE id=?', [1, empId]);
assert.strictEqual(upd.success, false, 'المدير قدر يعدل المرتب');
assert.strictEqual(db.prepare('SELECT monthly_salary FROM employees WHERE id=?').get(empId).monthly_salary, SALARY, 'المرتب اتغير فعلاً');

const ins = h.call('db:run', "INSERT INTO employees (name, monthly_salary) VALUES ('دخيل', 99999)", []);
assert.strictEqual(ins.success, false, 'المدير قدر يضيف موظف بمرتب');
assert.strictEqual(db.prepare("SELECT COUNT(*) c FROM employees WHERE name='دخيل'").get().c, 0, 'الموظف الدخيل اتضاف');

const pay = h.call('db:paySalary', { employee_id: empId, month: '2026-11', gross_salary: 7500, net_salary: 7500 });
assert.strictEqual(pay.success, false, 'المدير قدر يصرف راتب');

// تقرير اليوم: مفيش صفوف رواتب ومفيش أرقام أجر، والفلوس مدموجة في السلف
const mgrDaily = h.call('db:getDailyReport', PAYDAY);
assert.ok(mgrDaily.success, 'تقرير اليوم فشل للمدير: ' + mgrDaily.error);
assertNoPay(mgrDaily.data, 'تقرير اليوم للمدير');
assert.strictEqual(mgrDaily.data.salaries.length, 0, 'تقرير اليوم رجّع صفوف رواتب للمدير');
assert.strictEqual(mgrDaily.data.summary.salaries, 0, 'إجمالي الرواتب ظاهر للمدير');
assert.strictEqual(mgrDaily.data.summary.advances, NET, 'فلوس الرواتب مش مدموجة في السلف (المجموع غلط)');

// تكلفة الشهر: الرواتب مدموجة في المصروفات، والبند نفسه مش موجود
const mgrCost = h.call('report:costTotals', '2026-12-01', '2026-12-31', MONTH);
assert.ok(mgrCost.success, 'تكلفة الشهر فشلت للمدير: ' + mgrCost.error);
assertNoPay(mgrCost.data, 'تكلفة الشهر للمدير');
assert.strictEqual(mgrCost.data.salaries, null, 'بند الرواتب رجع للمدير');
assert.strictEqual(mgrCost.data.expenses, 500 + NET, 'المصروفات مش مدموجة صح للمدير');

// سجل العمليات: الحركة موجودة، أرقام الراتب مش موجودة
const mgrAudit = h.call('audit:list', {});
assert.ok(mgrAudit.success, 'سجل العمليات فشل للمدير: ' + mgrAudit.error);
assert.ok(mgrAudit.data.rows.length >= 1, 'سجل العمليات فاضي للمدير');
assertNoPay(mgrAudit.data, 'سجل العمليات للمدير');
for (const k of ['cash_amount', 'total_advances', 'deductions', 'incentives']) {
  assert.strictEqual(JSON.stringify(mgrAudit.data).indexOf(k), -1, `سجل العمليات للمدير فيه ${k}`);
}
assert.ok(JSON.stringify(mgrAudit.data.rows).indexOf('pay_salary') >= 0, 'حركة صرف الراتب اختفت من السجل');

// ─── الكاشير: ممنوع من نفس الأرقام ──────────────────────────────────────────
login(CASHIER);
const cashList = h.call('db:query', 'SELECT * FROM employees', []);
assert.ok(cashList.success, 'الكاشير اتمنع من القايمة: ' + cashList.error);
assertNoPay(cashList, 'قايمة الموظفين للكاشير');
const cashPay = h.call('db:queryOne', 'SELECT COALESCE(SUM(net_salary),0) t FROM salary_payments', []);
assert.strictEqual(cashPay.success, false, 'الكاشير قرى إجمالي الرواتب');

// ─── الخياط: الباب المسدود أصلاً ────────────────────────────────────────────
login(CRAFTSMAN);
const craft = h.call('db:query', 'SELECT * FROM employees', []);
assert.strictEqual(craft.success, false, 'الخياط قرى قايمة الموظفين');

// ─── مفيش بيانات ضاعت في الطريق ─────────────────────────────────────────────
const payRows = db.prepare('SELECT month, net_salary FROM salary_payments ORDER BY month').all();
assert.deepStrictEqual(payRows, [{ month: '2026-11', net_salary: SALARY }, { month: MONTH, net_salary: NET }], 'سجل الرواتب اتغير');
assert.strictEqual(db.prepare('SELECT monthly_salary FROM employees WHERE id=?').get(empId).monthly_salary, SALARY, 'المرتب في الداتابيز اتغير');

console.log('payroll-permissions: كل الفحوصات نجحت');
