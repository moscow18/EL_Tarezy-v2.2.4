'use strict';

// ─── نسبة عمولة الخياط على الفاتورة نفسها ────────────────────────────────────
// النسبة كانت متخزنة على الموظف بس، فكل شغل الصنايعي بيتحسب بنسبة واحدة. في المحل
// نوعين شغل بنسبتين مختلفتين: التفصيل ٥٠٪ والتصليح ٣٣.٣٣٤٪. عشان كده النسبة بقت
// تتخزن على الفاتورة وقت الحفظ، وتتحدد من تصنيف بنودها (من غير أي خطوة زيادة
// للكاشير). لو البنود مش قاطعة (مفيش تصنيف، أو الفاتورة فيها النوعين)، بنرجع
// لنسبة الموظف الحالية وبنكتب إن دي حالة fallback في العمود commission_source.

const DETAIL = 'detail';
const REPAIR = 'repair';

const DEFAULTS = { detail: 50, repair: 33.334 };

const REPAIR_WORDS = ['تصليح', 'تعديل', 'ترقيع', 'تقصير', 'تضييق', 'توسيع'];
const DETAIL_WORDS = ['تفصيل'];

function migrate(db, runSafe) {
  const safe = typeof runSafe === 'function' ? runSafe : (s) => { try { db.exec(s); } catch (e) {} };
  // النسبة اللي اتحسبت عليها الفاتورة وقت حفظها (snapshot) + مصدرها
  safe('ALTER TABLE invoices ADD COLUMN tailor_commission_percent REAL');
  safe('ALTER TABLE invoices ADD COLUMN commission_source TEXT');
  // نسب المحل لكل نوع شغل — قابلة للتعديل من شاشة الموظفين
  safe('ALTER TABLE company_settings ADD COLUMN commission_percent_detail REAL DEFAULT ' + DEFAULTS.detail);
  safe('ALTER TABLE company_settings ADD COLUMN commission_percent_repair REAL DEFAULT ' + DEFAULTS.repair);
  safe('CREATE INDEX IF NOT EXISTS idx_invoices_tailor ON invoices(tailor_id, invoice_date)');
}

function hasCol(db, table, col) {
  try { return db.prepare(`PRAGMA table_info("${table}")`).all().some((c) => c.name === col); }
  catch (e) { return false; }
}

// نسب المحل: من الإعدادات، ولو مش موجودة القيم الافتراضية
function shopPercents(db) {
  let row = {};
  try { row = db.prepare('SELECT * FROM company_settings WHERE id = 1').get() || {}; } catch (e) {}
  const detail = Number(row.commission_percent_detail);
  const repair = Number(row.commission_percent_repair);
  return {
    detail: Number.isFinite(detail) && detail >= 0 ? detail : DEFAULTS.detail,
    repair: Number.isFinite(repair) && repair >= 0 ? repair : DEFAULTS.repair
  };
}

function setShopPercents(db, patch = {}) {
  const cur = shopPercents(db);
  const detail = patch.detail === undefined ? cur.detail : Math.max(0, Number(patch.detail) || 0);
  const repair = patch.repair === undefined ? cur.repair : Math.max(0, Number(patch.repair) || 0);
  db.prepare('UPDATE company_settings SET commission_percent_detail = ?, commission_percent_repair = ? WHERE id = 1')
    .run(detail, repair);
  return { detail, repair };
}

// نوع الشغل من بند واحد: الاسم أو التصنيف فيه كلمة تصليح؟ ولا تفصيل؟
function itemType(item) {
  const text = String((item && (item.service_name || '')) + ' ' + (item && (item.category_name || '')));
  if (REPAIR_WORDS.some((w) => text.includes(w))) return REPAIR;
  if (DETAIL_WORDS.some((w) => text.includes(w))) return DETAIL;
  return null;
}

// نوع الفاتورة من بنودها: قاطع لو كل البنود المعروفة نوع واحد ومفيش نوع تاني
function invoiceType(items) {
  const list = Array.isArray(items) ? items : [];
  let detail = 0, repair = 0, unknown = 0;
  for (const it of list) {
    const t = itemType(it);
    if (t === DETAIL) detail += 1;
    else if (t === REPAIR) repair += 1;
    else unknown += 1;
  }
  if (detail && !repair) return { type: DETAIL, resolved: true, detail, repair, unknown };
  if (repair && !detail) return { type: REPAIR, resolved: true, detail, repair, unknown };
  if (detail && repair) return { type: null, resolved: false, mixed: true, detail, repair, unknown };
  return { type: null, resolved: false, mixed: false, detail, repair, unknown };
}

function employeePercent(db, employeeId) {
  if (!employeeId) return 0;
  try {
    const e = db.prepare('SELECT commission_percent FROM employees WHERE id = ?').get(Number(employeeId));
    return Number(e && e.commission_percent) || 0;
  } catch (e) { return 0; }
}

// النسبة اللي هتتكتب على الفاتورة + مصدرها
function percentFor(db, items, employeeId) {
  const info = invoiceType(items);
  const shop = shopPercents(db);
  if (info.resolved) {
    return {
      percent: info.type === DETAIL ? shop.detail : shop.repair,
      source: info.type === DETAIL ? 'type_detail' : 'type_repair',
      type: info.type, info
    };
  }
  return {
    percent: employeePercent(db, employeeId),
    source: info.mixed ? 'fallback_mixed' : 'fallback_unknown',
    type: null, info
  };
}

// بتتنادى جوه transaction حفظ الفاتورة بعد ما البنود تتكتب
function stampInvoice(db, invoiceId, items, employeeId) {
  if (!invoiceId) return null;
  if (!hasCol(db, 'invoices', 'tailor_commission_percent')) return null;
  const picked = percentFor(db, items, employeeId);
  try {
    db.prepare('UPDATE invoices SET tailor_commission_percent = ?, commission_source = ? WHERE id = ?')
      .run(picked.percent, picked.source, Number(invoiceId));
  } catch (e) { /* عمود مش موجود على نسخة قديمة — الباتش بيترحّل بعدين */ }
  return picked;
}

// نسبة الفاتورة وقت الحساب: المخزنة، ولو مش موجودة نسبة الموظف (نسخة قديمة)
const PERCENT_EXPR = (alias = 'i') =>
  `COALESCE(${alias}.tailor_commission_percent, (SELECT COALESCE(e.commission_percent, 0) FROM employees e WHERE e.id = ${alias}.tailor_id), 0)`;

// القاعدة اللي المرتب بيتحسب عليها: المدفوع فعليًا، بسقف الصافي ناقص المرتجعات
const PAID_BASE = (alias = 'i') => `MIN(
  MAX(0, COALESCE(${alias}.amount_paid, 0)),
  MAX(0, COALESCE(${alias}.net_total, 0) - COALESCE((SELECT SUM(r.total_returned) FROM returns r WHERE r.original_invoice_id = ${alias}.id), 0))
)`;

// عمولة شهر لصنايعي: الأساس + العمولة + توزيعها على النوعين
function commissionForMonth(db, employeeId, month) {
  const base = PAID_BASE('i');
  const pct = PERCENT_EXPR('i');
  const rows = db.prepare(`
    SELECT ${base} AS base, ${pct} AS pct, COALESCE(i.commission_source, '') AS source
      FROM invoices i
     WHERE i.tailor_id = ? AND strftime('%Y-%m', i.invoice_date) = ? AND COALESCE(i.is_held, 0) = 0
  `).all(Number(employeeId), String(month));
  let paidSales = 0, commission = 0;
  const byType = { detail: 0, repair: 0, fallback: 0 };
  for (const r of rows) {
    const b = Math.max(0, Number(r.base) || 0);
    const p = Math.max(0, Number(r.pct) || 0);
    const c = Math.round(b * (p / 100) * 100) / 100;
    paidSales += b;
    commission += c;
    if (String(r.source).startsWith('type_repair')) byType.repair += c;
    else if (String(r.source).startsWith('type_detail')) byType.detail += c;
    else byType.fallback += c;
  }
  const round = (n) => Math.round(n * 100) / 100;
  return {
    month: String(month),
    paid_sales: round(paidSales),
    commission: round(commission),
    by_type: { detail: round(byType.detail), repair: round(byType.repair), fallback: round(byType.fallback) },
    invoices: rows.length
  };
}

// ترحيل مرة واحدة: كل فاتورة قديمة تاخد نسبة الحساب اللي كانت عليه. الفواتير
// اللي اتعملت على حساب «تفصيل» بتاخد ٥٠٪، واللي على «محمد القصاص» ٣٣.٣٣٤٪،
// لأن دي كانت نسبة الحساب وقتها. dryRun بيعرض الأرقام من غير ما يكتب.
function backfill(db, opts = {}) {
  const dryRun = !!opts.dryRun;
  if (!hasCol(db, 'invoices', 'tailor_commission_percent')) {
    return { error: 'عمود النسبة مش موجود — شغّل الترحيل بعد تشغيل النسخة الجديدة مرة', filled: 0 };
  }
  const rows = db.prepare(`
    SELECT i.id, i.tailor_id, i.commission_source,
           (SELECT COALESCE(e.commission_percent, 0) FROM employees e WHERE e.id = i.tailor_id) AS emp_pct
      FROM invoices i
     WHERE i.tailor_commission_percent IS NULL
  `).all();
  const plan = [];
  let noTailor = 0;
  for (const r of rows) {
    if (!r.tailor_id) { noTailor += 1; continue; }
    plan.push({ id: r.id, pct: Number(r.emp_pct) || 0 });
  }
  const byPercent = {};
  plan.forEach((p) => { byPercent[p.pct] = (byPercent[p.pct] || 0) + 1; });
  if (!dryRun && plan.length) {
    const upd = db.prepare("UPDATE invoices SET tailor_commission_percent = ?, commission_source = 'backfill_account' WHERE id = ?");
    const tx = db.transaction(() => { for (const p of plan) upd.run(p.pct, p.id); });
    tx();
  }
  return {
    dryRun, candidates: rows.length, filled: dryRun ? 0 : plan.length,
    noTailor, byPercent
  };
}

module.exports = {
  migrate, shopPercents, setShopPercents, itemType, invoiceType, percentFor,
  stampInvoice, commissionForMonth, backfill, hasCol, PAID_BASE, PERCENT_EXPR,
  DETAIL, REPAIR, DEFAULTS
};
