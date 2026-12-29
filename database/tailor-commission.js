'use strict';

// ─── نسبة عمولة الخياط على الفاتورة نفسها ────────────────────────────────────
// في المحل نوعين شغل بنسبتين مختلفتين: التفصيل ٥٠٪ والتصليح ٣٣.٣٣٤٪. صاحب المحل
// بيختار النوع بنفسه وقت التسعير على جهاز المحل، والنوع ده بيتخزن على الفاتورة
// نفسها (commission_work_type) مع النسبة اللي اتحسبت عليها وقتها
// (tailor_commission_percent). مفيش أي استنتاج من اسم الحساب ولا من اسم البند:
// لو مفيش اختيار، الفاتورة بتفضل من غير نسبة متخزنة، والعمولة بترجع لنسبة الحساب
// القديمة عشان فلوس الشهور القديمة ما تتغيّرش.

const DETAIL = 'detail';
const REPAIR = 'repair';

const DEFAULTS = { detail: 50, repair: 33 };

// الاختيار اليدوي وقت التسعير. القيم المخزّنة إنجليزي عشان تفضل مستقرة،
// والمستخدم بيشوف العربي في الشاشة.
function normalizeWorkType(v) {
  const s = String(v == null ? '' : v).trim().toLowerCase();
  if (!s) return null;
  if (s === 'detail' || s === 'det' || s === 'تفصيل') return DETAIL;
  if (s === 'repair' || s === 'rep' || s === 'تصليح') return REPAIR;
  return null;
}

function migrate(db, runSafe) {
  const safe = typeof runSafe === 'function' ? runSafe : (s) => { try { db.exec(s); } catch (e) {} };
  // النسبة اللي اتحسبت عليها الفاتورة وقت حفظها (snapshot) + مصدرها
  safe('ALTER TABLE invoices ADD COLUMN tailor_commission_percent REAL');
  safe('ALTER TABLE invoices ADD COLUMN commission_source TEXT');
  // نسب المحل لكل نوع شغل — قابلة للتعديل من شاشة الموظفين
  safe('ALTER TABLE company_settings ADD COLUMN commission_percent_detail REAL DEFAULT ' + DEFAULTS.detail);
  safe('ALTER TABLE company_settings ADD COLUMN commission_percent_repair REAL DEFAULT ' + DEFAULTS.repair);
  // مرة واحدة: القيمة القديمة ٣٣.٣٣٤ بقت ٣٣ بالظبط (مكانش فيه شاشة تعدّلها قبل كده)
  safe('ALTER TABLE company_settings ADD COLUMN commission_percents_v2 INTEGER DEFAULT 0');
  try {
    const row = db.prepare('SELECT commission_percents_v2 AS done FROM company_settings WHERE id = 1').get();
    if (row && !row.done) {
      db.prepare('UPDATE company_settings SET commission_percent_repair = 33 WHERE ABS(COALESCE(commission_percent_repair, 0) - 33.334) < 0.0005').run();
      db.prepare('UPDATE company_settings SET commission_percents_v2 = 1 WHERE id = 1').run();
    }
  } catch (e) {}
  // نوع الشغل اللي صاحب المحل اختاره وقت التسعير (detail / repair)
  safe('ALTER TABLE invoices ADD COLUMN commission_work_type TEXT');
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
  // مرة واحدة: القيمة الافتراضية القديمة ٣٣.٣٣٤ بقت ٣٣ بالظبط. القيمة دي مكانش
  // فيه شاشة تعدّلها، فمفيش اختيار من صاحب المحل بنلغيه.
  if (row.id && !row.commission_percents_v2) {
    try {
      if (Math.abs((Number(row.commission_percent_repair) || 0) - 33.334) < 0.0005) {
        db.prepare('UPDATE company_settings SET commission_percent_repair = 33 WHERE id = 1').run();
        row.commission_percent_repair = 33;
      }
      db.prepare('UPDATE company_settings SET commission_percents_v2 = 1 WHERE id = 1').run();
      row.commission_percents_v2 = 1;
    } catch (e) {}
  }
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

// النسبة اللي هتتكتب على الفاتورة حسب اختيار صاحب المحل + مصدرها
function percentForWorkType(db, workType) {
  const type = normalizeWorkType(workType);
  const shop = shopPercents(db);
  if (type === DETAIL) return { percent: shop.detail, source: 'manual_detail', type: DETAIL };
  if (type === REPAIR) return { percent: shop.repair, source: 'manual_repair', type: REPAIR };
  return { percent: null, source: 'unset', type: null };
}

// بتتنادى جوه transaction حفظ الفاتورة بعد ما البنود تتكتب. النوع جاي من
// اختيار المستخدم وقت التسعير — مش من البنود ولا من الحساب. لو مفيش اختيار
// مبنكتبش نسبة خالص (الفاتورة القديمة بتفضل على سلوكها القديم).
function stampInvoice(db, invoiceId, workType) {
  if (!invoiceId) return null;
  if (!hasCol(db, 'invoices', 'tailor_commission_percent')) return null;
  const picked = percentForWorkType(db, workType);
  if (picked.type === null) return picked;
  try {
    const sets = ['tailor_commission_percent = ?', 'commission_source = ?'];
    const args = [picked.percent, picked.source];
    if (hasCol(db, 'invoices', 'commission_work_type')) {
      sets.push('commission_work_type = ?');
      args.push(picked.type);
    }
    db.prepare('UPDATE invoices SET ' + sets.join(', ') + ' WHERE id = ?').run(...args, Number(invoiceId));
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

// نوع الشغل المسجّل على الفاتورة. الفواتير اللي اتختمت بنوع من نسخة قديمة
// (type_detail/type_repair) بتتحسب بنوعها برضه، واللي مالوش نوع خالص
// (فواتير قديمة) بيتحسب في خانة «من غير نوع» بنسبة الحساب زي ما كان.
function workTypeOfRow(r) {
  const direct = normalizeWorkType(r && r.work_type);
  if (direct) return direct;
  const src = String((r && r.source) || '');
  if (src.startsWith('manual_repair') || src.startsWith('type_repair')) return REPAIR;
  if (src.startsWith('manual_detail') || src.startsWith('type_detail')) return DETAIL;
  return null;
}

// عمولة شهر لصنايعي: الأساس + العمولة + تفصيلها على نوع الشغل
function commissionForMonth(db, employeeId, month) {
  const base = PAID_BASE('i');
  const pct = PERCENT_EXPR('i');
  const typeCol = hasCol(db, 'invoices', 'commission_work_type') ? "COALESCE(i.commission_work_type, '')" : "''";
  const rows = db.prepare(`
    SELECT ${base} AS base, ${pct} AS pct, COALESCE(i.commission_source, '') AS source,
           ${typeCol} AS work_type
      FROM invoices i
     WHERE i.tailor_id = ? AND strftime('%Y-%m', i.invoice_date) = ? AND COALESCE(i.is_held, 0) = 0
  `).all(Number(employeeId), String(month));
  let paidSales = 0, commission = 0;
  const bucket = {
    detail: { invoices: 0, paid_sales: 0, commission: 0 },
    repair: { invoices: 0, paid_sales: 0, commission: 0 },
    unset: { invoices: 0, paid_sales: 0, commission: 0 }
  };
  for (const r of rows) {
    const b = Math.max(0, Number(r.base) || 0);
    const p = Math.max(0, Number(r.pct) || 0);
    const c = Math.round(b * (p / 100) * 100) / 100;
    paidSales += b;
    commission += c;
    const wt = workTypeOfRow(r);
    const k = wt === DETAIL ? 'detail' : (wt === REPAIR ? 'repair' : 'unset');
    bucket[k].invoices += 1;
    bucket[k].paid_sales += b;
    bucket[k].commission += c;
  }
  const round = (n) => Math.round(n * 100) / 100;
  const pack = (o) => ({ invoices: o.invoices, paid_sales: round(o.paid_sales), commission: round(o.commission) });
  return {
    month: String(month),
    paid_sales: round(paidSales),
    commission: round(commission),
    detail: pack(bucket.detail),
    repair: pack(bucket.repair),
    unset: pack(bucket.unset),
    by_type: { detail: round(bucket.detail.commission), repair: round(bucket.repair.commission), fallback: round(bucket.unset.commission) },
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
  migrate, shopPercents, setShopPercents, normalizeWorkType, percentForWorkType,
  stampInvoice, commissionForMonth, workTypeOfRow, backfill, hasCol, PAID_BASE, PERCENT_EXPR,
  DETAIL, REPAIR, DEFAULTS
};
