'use strict';

// ─── دمج حسابين صنايعي في حساب واحد ─────────────────────────────────────────
// نفس الصنايعي بيتعمل له حسابين (مرة باسم الشغل «تفصيل» ومرة بالاسم)، وكل حساب
// بنسبة عمولة مختلفة، فشغله بيتقسم على حسابين في المرتب والتقارير.
//
// الملف ده بينقل كل شغله على حساب واحد جوه transaction واحدة، وبيسيب الحساب
// التاني معلَّم «مدموج» مش ممسوح. نسبة العمولة بتفضل على الفاتورة نفسها
// (tailor_commission_percent) فمفيش شغل بيتحسب بنسبة غلط بعد الدمج.

const MONEY = (v) => Math.round((Number(v) || 0) * 100) / 100;
const NUM = (v) => Number(v) || 0;

function hasCol(db, table, col) {
  try { return db.prepare(`PRAGMA table_info("${table}")`).all().some((c) => c.name === col); }
  catch (e) { return false; }
}

function tableExists(db, name) {
  try { return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name = ?").get(name); }
  catch (e) { return false; }
}

function migrate(db, runSafe) {
  const safe = typeof runSafe === 'function' ? runSafe : (s) => { try { db.exec(s); } catch (e) {} };
  safe('ALTER TABLE employees ADD COLUMN merged_into INTEGER');
  safe('ALTER TABLE employees ADD COLUMN merged_at TEXT');
  safe('CREATE INDEX IF NOT EXISTS idx_employees_merged ON employees(merged_into)');
}

// كل جدول فيه employee_id (غير employees نفسه)
function employeeTables(db) {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all();
  const out = [];
  for (const t of tables) {
    const name = String(t.name);
    if (name === 'employees' || name.startsWith('v_')) continue;
    try {
      const cols = db.prepare(`PRAGMA table_info("${name.replace(/"/g, '""')}")`).all();
      if (cols.some((c) => c.name === 'employee_id')) out.push(name);
    } catch (e) {}
  }
  return out;
}

function one(db, sql, ...args) {
  try { return db.prepare(sql).get(...args) || {}; } catch (e) { return {}; }
}

function monthOf() { return new Date().toISOString().slice(0, 7); }

// صورة كاملة لحساب صنايعي: كل اللي المحل محتاج يشوفه قبل الدمج
function stats(db, id, month) {
  const e = one(db, 'SELECT * FROM employees WHERE id = ?', Number(id));
  if (!e.id) return null;
  const inv = one(db, `SELECT COUNT(*) AS n, COALESCE(SUM(net_total), 0) AS total,
                             MAX(date(invoice_date)) AS last_invoice
                        FROM invoices WHERE tailor_id = ?`, e.id);
  const made = one(db, 'SELECT COUNT(*) AS n FROM invoices WHERE employee_id = ?', e.id);
  const att = one(db, 'SELECT COUNT(*) AS n FROM attendance WHERE employee_id = ?', e.id);
  const adv = one(db, 'SELECT COALESCE(SUM(amount), 0) AS total FROM advances WHERE employee_id = ? AND COALESCE(paid_back, 0) = 0', e.id);
  const sal = one(db, 'SELECT COUNT(*) AS n, MAX(month) AS last_month FROM salary_payments WHERE employee_id = ?', e.id);
  const user = one(db, 'SELECT id, username, role FROM users WHERE employee_id = ?', e.id);
  let commission = null;
  try { commission = require('./tailor-commission').commissionForMonth(db, e.id, month || monthOf()); } catch (err) { commission = null; }
  return {
    id: e.id,
    name: String(e.name == null ? '' : e.name),
    job_title: e.job_title || '',
    employee_type: e.employee_type || '',
    phone: e.phone || '',
    salary_type: e.salary_type || 'ثابت',
    monthly_salary: MONEY(e.monthly_salary),
    commission_percent: NUM(e.commission_percent),
    is_active: !!e.is_active,
    hire_date: e.hire_date || null,
    created_at: e.created_at || null,
    merged_into: e.merged_into || null,
    app_access: !!e.app_access,
    app_device: e.app_device_label || null,
    user: user.username ? { id: user.id, username: user.username, role: user.role } : null,
    invoices: NUM(inv.n),
    invoiced: MONEY(inv.total),
    last_invoice: inv.last_invoice || null,
    made_invoices: NUM(made.n),
    attendance_days: NUM(att.n),
    open_advances: MONEY(adv.total),
    salary_payments: NUM(sal.n),
    last_salary_month: sal.last_month || null,
    commission_month: commission
  };
}

function preview(db, keepId, dropId, month) {
  const keep = stats(db, keepId, month);
  const drop = stats(db, dropId, month);
  if (!keep || !drop) throw new Error('الحساب مش موجود');
  if (keep.id === drop.id) throw new Error('اختار حسابين مختلفين');

  const blockers = [];
  const notes = [];
  if (keep.merged_into) blockers.push('«' + keep.name + '» مدموج بالفعل في حساب تاني');
  if (drop.merged_into) blockers.push('«' + drop.name + '» مدموج بالفعل في حساب تاني');
  if (keep.user && drop.user) blockers.push('الحسابين ليهم يوزرين دخول للسيستم — لازم يفضل واحد (اتقفل التاني الأول)');
  if (!keep.user && drop.user) notes.push('يوزر الدخول بتاع «' + drop.name + '» هينتقل للحساب الباقي');
  if (!keep.app_access && drop.app_access) notes.push('صلاحية التطبيق بتاعة «' + drop.name + '» هتنتقل للحساب الباقي');
  if (keep.app_access && drop.app_access) notes.push('الحسابين ليهم صلاحية تطبيق — هتفضل صلاحية الحساب الأساسي');
  if (drop.salary_payments && drop.salary_payments > 0) {
    notes.push('«' + drop.name + '» متصرف له ' + drop.salary_payments + ' مرتب — هيتنقلوا على الحساب الباقي بنفس أرقامهم');
  }
  if (keep.last_salary_month && drop.last_salary_month && keep.last_salary_month === drop.last_salary_month) {
    notes.push('الحسابين متصرف لهم مرتب في نفس الشهر (' + keep.last_salary_month + ') — الشهر ده هيبان فيه صرفين');
  }
  if (keep.commission_percent !== drop.commission_percent) {
    notes.push('النسبة مختلفة: «' + keep.name + '» ' + keep.commission_percent + '% و«' + drop.name + '» ' + drop.commission_percent + '% — الفواتير القديمة محتفظة بنسبتها، والنسبة اللي هتختارها هنا للفواتير الجديدة');
  }

  const moved = {};
  for (const t of employeeTables(db)) {
    const r = one(db, `SELECT COUNT(*) AS n FROM "${t.replace(/"/g, '""')}" WHERE employee_id = ?`, drop.id);
    if (NUM(r.n)) moved[t] = NUM(r.n);
  }
  const tailorInvoices = one(db, 'SELECT COUNT(*) AS n FROM invoices WHERE tailor_id = ?', drop.id);
  if (NUM(tailorInvoices.n)) moved['invoices.tailor_id'] = NUM(tailorInvoices.n);

  return { keep, drop, moved, blockers, notes, canMerge: blockers.length === 0, month: month || monthOf() };
}

// الدمج. opts: { name, job_title, salary_type, monthly_salary, commission_percent }
function merge(db, keepId, dropId, opts = {}) {
  const p = preview(db, keepId, dropId, opts.month);
  if (p.blockers.length) throw new Error(p.blockers[0]);
  const keep = p.keep, drop = p.drop;

  const name = String(opts.name || '').trim() || keep.name || drop.name;
  const jobTitle = opts.job_title !== undefined ? String(opts.job_title || '') : (keep.job_title || drop.job_title || '');
  const salaryType = opts.salary_type || keep.salary_type || drop.salary_type || 'ثابت';
  const salary = opts.monthly_salary !== undefined ? MONEY(opts.monthly_salary) : (keep.monthly_salary || drop.monthly_salary || 0);
  let percent = opts.commission_percent !== undefined ? Number(opts.commission_percent) : keep.commission_percent;
  if (!Number.isFinite(percent) || percent < 0) percent = keep.commission_percent;

  // فواتير الحساب المدموج لازم تكون نسبتتها متخزنة قبل النقل، وإلا بعد الدمج
  // هتتحسب بنسبة الحساب الباقي وده غلط في الفلوس.
  try {
    const tc = require('./tailor-commission');
    if (tc.hasCol(db, 'invoices', 'tailor_commission_percent')) {
      db.prepare(`UPDATE invoices SET tailor_commission_percent = ?, commission_source = 'merge_account'
                   WHERE tailor_id = ? AND tailor_commission_percent IS NULL`).run(drop.commission_percent, drop.id);
    }
  } catch (e) {}

  const tx = db.transaction(() => {
    const moved = {};
    for (const t of employeeTables(db)) {
      if (t === 'users') continue; // يوزر الدخول بيتعامل تحت
      const q = `"${t.replace(/"/g, '""')}"`;
      const info = db.prepare(`UPDATE ${q} SET employee_id = ? WHERE employee_id = ?`).run(keep.id, drop.id);
      if (info.changes) moved[t] = info.changes;
    }
    const inv = db.prepare('UPDATE invoices SET tailor_id = ? WHERE tailor_id = ?').run(keep.id, drop.id);
    if (inv.changes) moved['invoices.tailor_id'] = inv.changes;

    // يوزر الدخول: يتنقل لو الباقي ملوش يوزر
    if (drop.user && !keep.user && tableExists(db, 'users')) {
      db.prepare('UPDATE users SET employee_id = ? WHERE employee_id = ?').run(keep.id, drop.id);
      moved.users = 1;
    }

    // صلاحية التطبيق: تتنقل لو الباقي ملوش
    if (drop.app_access && !keep.app_access) {
      const cols = ['app_code', 'app_pin_hash', 'app_access', 'app_device_id', 'app_device_label']
        .filter((c) => hasCol(db, 'employees', c));
      if (cols.length) {
        const sets = cols.map((c) => c + ' = (SELECT ' + c + ' FROM employees WHERE id = ?)').join(', ');
        db.prepare(`UPDATE employees SET ${sets} WHERE id = ?`).run(...cols.map(() => drop.id), keep.id);
      }
    }

    db.prepare(`UPDATE employees
                   SET name = ?, job_title = ?, salary_type = ?, monthly_salary = ?,
                       commission_percent = ?, is_active = 1
                 WHERE id = ?`)
      .run(name, jobTitle, salaryType, salary, percent, keep.id);

    // الحساب التاني: معلَّم مدموج، مقفول، ومش بيظهر في أي قايمة
    const clearApp = ['app_access', 'app_code', 'app_pin_hash', 'app_device_id', 'app_device_label']
      .filter((c) => hasCol(db, 'employees', c))
      .map((c) => c + ' = ' + (c === 'app_access' ? '0' : 'NULL'))
      .join(', ');
    db.prepare(`UPDATE employees
                   SET merged_into = ?, merged_at = datetime('now'), name = ?, is_active = 0
                       ${clearApp ? ', ' + clearApp : ''}
                 WHERE id = ?`)
      .run(keep.id, drop.name + ' — مدموج', drop.id);

    return moved;
  });

  const moved = tx();
  return { keep: stats(db, keep.id, opts.month), merged: stats(db, drop.id, opts.month), moved, before: { keep, drop } };
}

// اقتراحات: نفس الاسم، أو نفس رقم التليفون، بين حسابات مش مدموجة
function findDuplicates(db, opts = {}) {
  const rows = db.prepare(`SELECT id, name, phone, job_title, employee_type, commission_percent, monthly_salary, is_active
                             FROM employees WHERE COALESCE(merged_into, 0) = 0 ORDER BY id`).all();
  const inv = new Map();
  try {
    for (const r of db.prepare(`SELECT tailor_id, COUNT(*) AS n, COALESCE(SUM(net_total),0) AS total
                                  FROM invoices WHERE tailor_id IS NOT NULL GROUP BY tailor_id`).all()) {
      inv.set(r.tailor_id, { n: NUM(r.n), total: MONEY(r.total) });
    }
  } catch (e) {}
  const brief = (r) => {
    const s = inv.get(r.id) || { n: 0, total: 0 };
    return { id: r.id, name: r.name || '', phone: r.phone || '', job_title: r.job_title || '',
      commission_percent: NUM(r.commission_percent), monthly_salary: MONEY(r.monthly_salary),
      invoices: s.n, invoiced: s.total, is_active: !!r.is_active };
  };
  const norm = (v) => String(v == null ? '' : v).trim().toLowerCase()
    .replace(/\u0623|\u0625|\u0622/g, '\u0627').replace(/\u0649/g, '\u064a').replace(/\u0629/g, '\u0647')
    .replace(/\s+/g, ' ');
  const digits = (v) => String(v == null ? '' : v).replace(/[^\d]/g, '');

  const groups = [];
  const byName = new Map();
  const byPhone = new Map();
  for (const r of rows) {
    const n = norm(r.name);
    if (n) { if (!byName.has(n)) byName.set(n, []); byName.get(n).push(r); }
    const ph = digits(r.phone);
    if (ph.length >= 8) { if (!byPhone.has(ph)) byPhone.set(ph, []); byPhone.get(ph).push(r); }
  }
  for (const [k, list] of byName) {
    if (list.length > 1) groups.push({ kind: 'name', label: 'نفس الاسم «' + list[0].name + '»', employees: list.map(brief) });
  }
  for (const [k, list] of byPhone) {
    if (list.length > 1) groups.push({ kind: 'phone', label: 'نفس الرقم ' + list[0].phone, employees: list.map(brief) });
  }
  // اسم جوه اسم: «تفصيل» جوه «محمد تفصيل»
  const named = rows.map((r) => ({ r, k: norm(r.name) })).filter((x) => x.k);
  for (let i = 0; i < named.length; i++) {
    for (let j = i + 1; j < named.length; j++) {
      const a = named[i], b = named[j];
      if (a.k === b.k) continue;
      const short = a.k.length <= b.k.length ? a : b;
      const long = short === a ? b : a;
      if (!long.k.includes(short.k)) continue;
      if (short.k.length < 4) continue;
      groups.push({ kind: 'name', label: 'اسم قريب: «' + short.r.name + '» و«' + long.r.name + '»',
        employees: [brief(short.r), brief(long.r)] });
    }
  }
  return { scanned: rows.length, groups: groups.slice(0, Math.min(Math.max(Number(opts.limit) || 30, 1), 100)) };
}

module.exports = { migrate, stats, preview, merge, findDuplicates, employeeTables };
