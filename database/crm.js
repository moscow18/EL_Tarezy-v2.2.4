'use strict';

// ─── CRM: الحقيقة من الليدجر ──────────────────────────────────────────────────
// رصيد العميل مش رقم بنكتبه؛ بيتحسب من حركاته: الفواتير (مدين)، اللي اتدفع
// (دائن)، المرتجعات (دائن)، والرصيد الافتتاحي (مدين). العمود customers.current_balance
// بيفضل كاش بيتكتب من الحساب ده، وأي فرق بينه وبين الليدجر يبان في زرار الإصلاح.
//
// لا الفواتير ولا مسارات الفلوس بتتغير هنا: الملف ده بيقرأ بس، والكتابة الوحيدة
// هي تحديث عمود الكاش.

const LEDGER_VIEW = `
CREATE VIEW IF NOT EXISTS v_customer_ledger AS
  -- ١) الفاتورة: مدين بكامل الصافي
  SELECT i.customer_id AS customer_id,
         'invoice'     AS kind,
         i.id          AS ref_id,
         i.invoice_number AS ref_no,
         date(i.invoice_date) AS entry_date,
         COALESCE(i.net_total, 0) AS debit,
         0 AS credit,
         'فاتورة'      AS label
  FROM invoices i
  WHERE i.customer_id IS NOT NULL

  UNION ALL

  -- ٢) اللي اتدفع وقت الفاتورة نفسها (المدفوع ناقص التحصيلات اللي بعد كده)
  SELECT i.customer_id, 'payment', i.id, i.invoice_number, date(i.invoice_date),
         0,
         MAX(0, COALESCE(i.amount_paid, 0) - COALESCE((
           SELECT SUM(t.amount) FROM treasury t
           WHERE t.description = 'سداد مديونية فاتورة ' || i.invoice_number
         ), 0)),
         'دفعة مع الفاتورة'
  FROM invoices i
  WHERE i.customer_id IS NOT NULL AND COALESCE(i.amount_paid, 0) > 0

  UNION ALL

  -- ٣) تحصيل مديونية بعد كده: بتاريخه الحقيقي من الخزينة
  SELECT i.customer_id, 'collection', i.id, i.invoice_number, date(t.date),
         0, COALESCE(t.amount, 0), 'تحصيل مديونية'
  FROM treasury t
  JOIN invoices i ON t.description = 'سداد مديونية فاتورة ' || i.invoice_number
  WHERE i.customer_id IS NOT NULL

  UNION ALL

  -- ٤) المرتجع: دائن
  SELECT i.customer_id, 'return', r.id, i.invoice_number, date(r.return_date),
         0, COALESCE(r.total_returned, 0), 'مرتجع'
  FROM returns r
  JOIN invoices i ON i.id = r.original_invoice_id
  WHERE i.customer_id IS NOT NULL AND COALESCE(r.total_returned, 0) > 0

  UNION ALL

  -- ٥) الرصيد الافتتاحي: مدين
  SELECT c.id, 'opening', c.id, NULL, date(c.created_at),
         COALESCE(c.opening_balance, 0), 0, 'رصيد افتتاحي'
  FROM customers c
  WHERE COALESCE(c.opening_balance, 0) <> 0
`;

function migrate(db, runSafe) {
  const safe = typeof runSafe === 'function' ? runSafe : (s) => { try { db.exec(s); } catch (e) {} };
  safe('CREATE INDEX IF NOT EXISTS idx_invoices_customer ON invoices(customer_id, id)');
  safe('CREATE INDEX IF NOT EXISTS idx_returns_invoice ON returns(original_invoice_id)');
  safe('CREATE INDEX IF NOT EXISTS idx_treasury_description ON treasury(description)');
  safe('CREATE INDEX IF NOT EXISTS idx_customers_phone ON customers(phone)');

  // أعمدة مطبَّعة (virtual generated) + فهارس: البحث بيقارن على شكل موحّد
  safe(`ALTER TABLE customers ADD COLUMN name_norm TEXT GENERATED ALWAYS AS (replace(replace(replace(replace(replace(lower(trim(COALESCE(name,''))),'أ','ا'),'إ','ا'),'آ','ا'),'ى','ي'),'ة','ه')) VIRTUAL`);
  safe(`ALTER TABLE customers ADD COLUMN phone_norm TEXT GENERATED ALWAYS AS (replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(trim(COALESCE(phone,'')),'٠','0'),'١','1'),'٢','2'),'٣','3'),'٤','4'),'٥','5'),'٦','6'),'٧','7'),'٨','8'),'٩','9'),' ',''),'-',''),'+',''),'(',''),')','')) VIRTUAL`);
  // كود العميل: أرقام بس متسلسلة من 1001 (1001، 1002، …) — ثابت ومميز، مش بيتغير
  safe('ALTER TABLE customers ADD COLUMN code TEXT');
  // ترقيم متسلسل حقيقي: 1001، 1002، … — بيتحسب مرة واحدة للعملاء اللي لسه مالهمش كود
  // (لو العملاء اتمسحوا قبل كده، الأكواد القديمة بتفضل زي ما هي والجديد بيكمّل بعد آخر رقم).
  try {
    const pending = db.prepare("SELECT id FROM customers WHERE code IS NULL OR code = '' OR code LIKE 'C-%' ORDER BY id").all();
    if (pending.length) {
      const maxRow = db.prepare("SELECT COALESCE(MAX(CAST(code AS INTEGER)), 1000) AS m FROM customers WHERE code GLOB '[0-9]*'").get();
      let next = Number(maxRow && maxRow.m) || 1000;
      const upd = db.prepare('UPDATE customers SET code = ? WHERE id = ?');
      const tx = db.transaction(() => { for (const r of pending) { next += 1; upd.run(String(next), r.id); } });
      tx();
    }
  } catch (e) {}
  safe('CREATE UNIQUE INDEX IF NOT EXISTS idx_customers_code ON customers(code)');
  safe(`CREATE TRIGGER IF NOT EXISTS trg_customers_code AFTER INSERT ON customers
        WHEN NEW.code IS NULL OR NEW.code = ''
        BEGIN
          UPDATE customers SET code = CAST((SELECT COALESCE(MAX(CAST(code AS INTEGER)), 1000) + 1 FROM customers) AS TEXT)
           WHERE id = NEW.id;
        END`);
  safe('CREATE INDEX IF NOT EXISTS idx_customers_name_norm ON customers(name_norm)');
  safe('CREATE INDEX IF NOT EXISTS idx_customers_phone_norm ON customers(phone_norm)');

  // View قديم بترتيب مختلف بيتشال ويتعمل من جديد
  safe('DROP VIEW IF EXISTS v_customer_ledger');
  safe(LEDGER_VIEW);
}

// كشف حساب لعميل بين تاريخين (التواريخ نص YYYY-MM-DD أو null).
// الرصيد الافتتاحي بيظهر دايماً كأول سطر، مهما كانت الفترة، عشان الرصيد يبقى صح.
function ledger(db, customerId, from, to) {
  const rows = db.prepare(`
    SELECT kind, ref_id, ref_no, entry_date, debit, credit, label
    FROM v_customer_ledger
    WHERE customer_id = ?
      AND (kind = 'opening'
           OR ((? IS NULL OR entry_date >= ?) AND (? IS NULL OR entry_date <= ?)))
    ORDER BY CASE WHEN kind = 'opening' THEN 0 ELSE 1 END,
             entry_date ASC,
             CASE kind WHEN 'invoice' THEN 1 WHEN 'payment' THEN 2 WHEN 'collection' THEN 3 ELSE 4 END,
             ref_id ASC
  `).all(customerId, from || null, from || null, to || null, to || null);

  let running = 0;
  const lines = rows.map((r) => {
    running += (Number(r.debit) || 0) - (Number(r.credit) || 0);
    return { ...r, balance: Math.round(running * 100) / 100 };
  });
  const totalDebit = lines.reduce((s, r) => s + (Number(r.debit) || 0), 0);
  const totalCredit = lines.reduce((s, r) => s + (Number(r.credit) || 0), 0);
  return {
    lines,
    totalDebit: Math.round(totalDebit * 100) / 100,
    totalCredit: Math.round(totalCredit * 100) / 100,
    balance: Math.round((totalDebit - totalCredit) * 100) / 100
  };
}

// رصيد عميل واحد من الليدجر
function balanceOf(db, customerId) {
  const r = db.prepare('SELECT COALESCE(SUM(debit) - SUM(credit), 0) AS b FROM v_customer_ledger WHERE customer_id = ?').get(customerId);
  return Math.round((Number(r && r.b) || 0) * 100) / 100;
}

// أرصدة كل العملاء مرة واحدة
function balancesAll(db) {
  const rows = db.prepare('SELECT customer_id, COALESCE(SUM(debit) - SUM(credit), 0) AS b FROM v_customer_ledger GROUP BY customer_id').all();
  const map = new Map();
  rows.forEach((r) => map.set(r.customer_id, Math.round((Number(r.b) || 0) * 100) / 100));
  return map;
}

// ملخص العميل: الرصيد، إجمالي الفواتير، عددها، آخر زيارة
function summary(db, customerId) {
  const bal = balanceOf(db, customerId);
  const agg = db.prepare(`
    SELECT COUNT(*) AS invoices,
           COALESCE(SUM(net_total), 0) AS total_invoiced,
           MAX(date(invoice_date)) AS last_invoice_date,
           MIN(date(invoice_date)) AS first_invoice_date,
           COALESCE(SUM(remaining), 0) AS open_remaining
    FROM invoices WHERE customer_id = ?
  `).get(customerId) || {};
  return {
    balance: bal,
    invoices: Number(agg.invoices) || 0,
    totalInvoiced: Math.round((Number(agg.total_invoiced) || 0) * 100) / 100,
    openRemaining: Math.round((Number(agg.open_remaining) || 0) * 100) / 100,
    lastInvoiceDate: agg.last_invoice_date || null,
    firstInvoiceDate: agg.first_invoice_date || null
  };
}

// إعادة حساب الكاش من الليدجر. dryRun بترجع الفروق من غير ما تكتب.
function rebuildBalances(db, opts = {}) {
  const dryRun = !!opts.dryRun;
  const computed = balancesAll(db);
  const customers = db.prepare('SELECT id, name, COALESCE(current_balance, 0) AS stored FROM customers').all();
  const diffs = [];
  let changed = 0;
  const update = db.prepare('UPDATE customers SET current_balance = ? WHERE id = ?');
  const tx = db.transaction(() => {
    for (const c of customers) {
      const real = computed.has(c.id) ? computed.get(c.id) : 0;
      const stored = Math.round((Number(c.stored) || 0) * 100) / 100;
      if (Math.abs(real - stored) >= 0.005) {
        diffs.push({ id: c.id, name: c.name, stored, real });
        changed += 1;
        if (!dryRun) update.run(real, c.id);
      }
    }
  });
  tx();
  return { checked: customers.length, changed, diffs: diffs.slice(0, 50), dryRun };
}


// تحديث الكاش لعميل واحد بعد أي تغيير في رصيده الافتتاحي
function refreshCache(db, customerId) {
  const real = balanceOf(db, customerId);
  db.prepare('UPDATE customers SET current_balance = ? WHERE id = ?').run(real, customerId);
  return { id: Number(customerId), balance: real };
}


// تطبيع الاسم بنفس منطق العمود المولَّد (للعميل اللي بيكتب في البحث)
function normName(v) {
  return String(v == null ? '' : v).trim().toLowerCase()
    .replace(/\u0623|\u0625|\u0622/g, '\u0627')
    .replace(/\u0649/g, '\u064a')
    .replace(/\u0629/g, '\u0647');
}
function normPhone(v) {
  return String(v == null ? '' : v)
    .replace(/[\u0660-\u0669]/g, (c) => String(c.charCodeAt(0) - 0x0660))
    .replace(/\D/g, '');
}

// تصنيف العميل: جديد / دائم / مميز / ذهبي.
// من يوم الترحيل كل العميل «جديد»: الأساس نقاط العميل (أو إنفاقه بعد القطع لو
// tier_basis = 'spend_after_cutoff')، والفواتير المستوردة/اللي قبل القطع مش بتدخل.
const TIERS = [
  { key: 'new',     label: 'جديد',  minPoints: 0 },
  { key: 'regular', label: 'دائم',  minPoints: 100 },
  { key: 'vip',     label: 'مميز',  minPoints: 500 },
  { key: 'gold',    label: 'ذهبي',  minPoints: 1000 }
];

// إعدادات التصنيف: تاريخ القطع وأساس الحساب
function loyaltyConfig(db) {
  let cutoff = null, basis = 'points';
  try {
    const rows = db.prepare("SELECT key, value FROM app_config WHERE key IN ('loyalty_cutoff_date', 'tier_basis')").all();
    rows.forEach((r) => {
      if (r.key === 'loyalty_cutoff_date') {
        const v = String(r.value || '').slice(0, 10);
        if (/^\d{4}-\d{2}-\d{2}$/.test(v)) cutoff = v;
      }
      if (r.key === 'tier_basis' && r.value) basis = String(r.value);
    });
  } catch (e) {}
  return { cutoff, basis: basis === 'spend_after_cutoff' ? 'spend_after_cutoff' : 'points' };
}

function tierOf(points, invoices, spendAfterCutoff, basis) {
  const p = Number(points) || 0;
  const n = Number(invoices) || 0;
  const s = Number(spendAfterCutoff) || 0;
  if (basis === 'spend_after_cutoff') {
    if (n < 2 || s < 1000) return 'new';
    if (s >= 15000) return 'gold';
    if (s >= 5000) return 'vip';
    return 'regular';
  }
  if (n < 2 || p < 100) return 'new';
  if (p >= 1000) return 'gold';
  if (p >= 500) return 'vip';
  return 'regular';
}

function tierLabel(key) {
  const t = TIERS.find((x) => x.key === key);
  return t ? t.label : '';
}

function hasCol(db, table, col) {
  try { return db.prepare('PRAGMA table_info(' + table + ')').all().some((c) => c.name === col); } catch (e) { return false; }
}

function hasTable(db, name) {
  try { return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name = ?").get(name); }
  catch (e) { return false; }
}

// أساس البحث: عمود واحد فيه كل اللي الشاشة محتاجاه + التصنيف محسوب في SQL
// قاعدة قديمة مالهاش عمود is_imported؟ بنعتبر كل الفواتير عادية
const countedInvoice = (cutoff, hasImported = true) =>
  `(${hasImported ? 'COALESCE(i.is_imported, 0) = 0' : '1 = 1'}${cutoff ? ` AND date(i.invoice_date) >= '${cutoff}'` : ''})`;

const BASE = (hasNorm, hasPoints, hasCode, cutoff, hasImported) => `
  SELECT c.id, ${hasCode ? 'c.code' : 'NULL AS code'}, c.name, c.phone, c.address, c.opening_balance, c.current_balance,
         ${hasNorm ? 'c.name_norm' : 'c.name AS name_norm'}, ${hasNorm ? 'c.phone_norm' : 'c.phone AS phone_norm'},
         (SELECT COUNT(*) FROM invoices i WHERE i.customer_id = c.id) AS invoices_count,
         (SELECT COALESCE(SUM(i.net_total), 0) FROM invoices i WHERE i.customer_id = c.id) AS lifetime_spend,
         (SELECT COUNT(*) FROM invoices i WHERE i.customer_id = c.id AND ${countedInvoice(cutoff, hasImported)}) AS invoices_after_cutoff,
         (SELECT COALESCE(SUM(i.net_total), 0) FROM invoices i WHERE i.customer_id = c.id AND ${countedInvoice(cutoff, hasImported)}) AS spend_after_cutoff,
         ${hasPoints ? '(SELECT COALESCE(SUM(l.points), 0) FROM loyalty_ledger l WHERE l.customer_id = c.id)' : '0'} AS points,
         (SELECT MAX(i.invoice_date) FROM invoices i WHERE i.customer_id = c.id) AS last_invoice_date,
         (SELECT MIN(i.invoice_date) FROM invoices i WHERE i.customer_id = c.id AND COALESCE(i.remaining, 0) > 0) AS oldest_debt_date
    FROM customers c`;

const tierCase = (basis) => basis === 'spend_after_cutoff'
  ? `CASE WHEN invoices_after_cutoff < 2 OR spend_after_cutoff < 1000 THEN 'new'
          WHEN spend_after_cutoff >= 15000 THEN 'gold'
          WHEN spend_after_cutoff >= 5000 THEN 'vip'
          ELSE 'regular' END`
  : `CASE WHEN invoices_after_cutoff < 2 OR points < 100 THEN 'new'
          WHEN points >= 1000 THEN 'gold'
          WHEN points >= 500 THEN 'vip'
          ELSE 'regular' END`;

// بحث/تصفّح العملاء من السيرفر: أول 100 بس عند الفتح، والبحث على الأعمدة المفهرسة.
function searchCustomers(db, opts = {}) {
  const limit = Math.min(Math.max(Number(opts.limit) || 100, 1), 500);
  const offset = Math.max(Number(opts.offset) || 0, 0);
  const q = normName(opts.q);
  const phone = normPhone(opts.q);
  let hasNorm = true;
  try { db.prepare('SELECT name_norm, phone_norm FROM customers LIMIT 1').get(); } catch (e) { hasNorm = false; }
  let hasCode = true;
  try { db.prepare('SELECT code FROM customers LIMIT 1').get(); } catch (e) { hasCode = false; }

  const params = [];
  const conds = [];
  if (hasNorm) {
    if (q) { conds.push('name_norm LIKE ?'); params.push('%' + q + '%'); }
    if (phone.length >= 3) { conds.push('phone_norm LIKE ?'); params.push('%' + phone + '%'); }
    const codeQ = String(opts.q || '').trim().toUpperCase().replace(/\s/g, '');
    if (hasCode && codeQ && /[0-9]/.test(codeQ)) { conds.push('UPPER(code) LIKE ?'); params.push('%' + codeQ + '%'); }
  } else {
    if (q) { conds.push('name LIKE ?'); params.push('%' + String(opts.q || '').trim() + '%'); }
    if (phone.length >= 3) { conds.push('phone LIKE ?'); params.push('%' + phone + '%'); }
  }
  const where = conds.length ? 'WHERE (' + conds.join(' OR ') + ')' : '';

  const outer = [];
  if (opts.balance === 'debt') outer.push('COALESCE(current_balance, 0) > 0');
  else if (opts.balance === 'credit') outer.push('COALESCE(current_balance, 0) < 0');
  if (opts.tier) outer.push('tier = ?');
  const outerParams = opts.tier ? [String(opts.tier)] : [];
  // عميل قديم = عنده تاريخ مع المحل (مش «جديد») — العكس المباشر لتاب «جديد»
  if (opts.notNew) outer.push("tier <> 'new'");
  const outerWhere = outer.length ? 'WHERE ' + outer.join(' AND ') : '';

  const hasPoints = hasTable(db, 'loyalty_ledger');
  const cfg = loyaltyConfig(db);
  const hasImported = hasCol(db, 'invoices', 'is_imported');
  const cte = `WITH base AS (${BASE(hasNorm, hasPoints, hasCode, cfg.cutoff, hasImported)} ${where}), tagged AS (SELECT *, ${tierCase(cfg.basis)} AS tier FROM base)`;
  const rows = db.prepare(`${cte}
    SELECT id, code, name, phone, address, opening_balance, current_balance,
           invoices_count, lifetime_spend, invoices_after_cutoff, spend_after_cutoff, points, last_invoice_date, oldest_debt_date, tier
      FROM tagged ${outerWhere}
     ORDER BY ${opts.sort === 'recent' ? "COALESCE(last_invoice_date, '') DESC, id DESC" : (hasNorm ? 'name_norm' : 'name') + ' ASC, id ASC'}
     LIMIT ? OFFSET ?`).all(...params, ...outerParams, limit, offset);
  const total = Number(db.prepare(`${cte} SELECT COUNT(*) AS n FROM tagged ${outerWhere}`).get(...params, ...outerParams).n) || 0;
  const st = db.prepare(`SELECT COUNT(*) AS n,
      COALESCE(SUM(CASE WHEN COALESCE(current_balance,0) > 0 THEN current_balance ELSE 0 END),0) AS debts,
      COALESCE(SUM(CASE WHEN COALESCE(current_balance,0) < 0 THEN -current_balance ELSE 0 END),0) AS credits
      FROM customers`).get();
  const byTier = db.prepare(`${cte} SELECT tier, COUNT(*) AS n FROM tagged GROUP BY tier`).all(...params);
  const tierCounts = {};
  byTier.forEach((r) => { tierCounts[r.tier] = Number(r.n) || 0; });
  // أعداد الشرايط: عليهم فلوس / ليهم / منقطعين
  const counts = { debt: 0, credit: 0, old: 0 };
  try {
    const c1 = db.prepare('SELECT COUNT(*) AS n FROM customers WHERE COALESCE(current_balance,0) > 0').get();
    const c2 = db.prepare('SELECT COUNT(*) AS n FROM customers WHERE COALESCE(current_balance,0) < 0').get();
    counts.debt = Number(c1 && c1.n) || 0;
    counts.credit = Number(c2 && c2.n) || 0;
    counts.old = Math.max(0, (Number(st.n) || 0) - (Number(tierCounts.new) || 0));
  } catch (e) {}
  return {
    rows, total, limit, offset, q: String(opts.q || '').trim(), counts,
    tierCounts, tierBasis: cfg.basis, cutoff: cfg.cutoff,
    stats: { customers: Number(st.n) || 0, debts: Math.round((Number(st.debts) || 0) * 100) / 100, credits: Math.round((Number(st.credits) || 0) * 100) / 100 }
  };
}

// عدّاد التصنيفات كله في استعلام واحد (للتقارير وشاشة التصفير)
function tierCounts(db, opts = {}) {
  const cfg = loyaltyConfig(db);
  const cutoff = opts.cutoff || cfg.cutoff;
  const basis = opts.basis || cfg.basis;
  const hasNorm = hasCol(db, 'customers', 'name_norm');
  const hasPoints = hasTable(db, 'loyalty_ledger');
  const hasCode = hasCol(db, 'customers', 'code');
  const hasImported = hasCol(db, 'invoices', 'is_imported');
  const out = { new: 0, regular: 0, vip: 0, gold: 0 };
  try {
    const cte = `WITH base AS (${BASE(hasNorm, hasPoints, hasCode, cutoff, hasImported)})`;
    const rows = db.prepare(`${cte} SELECT ${tierCase(basis)} AS tier, COUNT(*) AS n FROM base GROUP BY tier`).all();
    rows.forEach((r) => { if (r.tier in out) out[r.tier] = Number(r.n) || 0; else out[r.tier] = Number(r.n) || 0; });
  } catch (e) {}
  return out;
}

// تصنيف عميل واحد — بنفس قواعد البحث (نقاط أو إنفاق بعد القطع)
function tierForCustomer(db, customerId) {
  const cfg = loyaltyConfig(db);
  const inv = countedInvoice(cfg.cutoff, hasCol(db, 'invoices', 'is_imported'));
  let r = {};
  try {
    r = db.prepare(`SELECT
        (SELECT COUNT(*) FROM invoices i WHERE i.customer_id = ? AND ${inv}) AS invoices_after_cutoff,
        (SELECT COALESCE(SUM(i.net_total), 0) FROM invoices i WHERE i.customer_id = ? AND ${inv}) AS spend_after_cutoff,
        (SELECT COALESCE(SUM(l.points), 0) FROM loyalty_ledger l WHERE l.customer_id = ?) AS points
      `).get(customerId, customerId, customerId) || {};
  } catch (e) {}
  const key = tierOf(r.points, r.invoices_after_cutoff, r.spend_after_cutoff, cfg.basis);
  return { key, label: tierLabel(key), basis: cfg.basis, cutoff: cfg.cutoff,
    invoices: Number(r.invoices_after_cutoff) || 0, spend: Number(r.spend_after_cutoff) || 0, points: Number(r.points) || 0 };
}

// عملاء بطلوا يجوا: آخر فاتورة أقدم من عدد شهور معين
function lapsedCustomers(db, opts = {}) {
  const months = Math.min(Math.max(Number(opts.months) || 3, 1), 60);
  const codeCol = hasCol(db, 'customers', 'code') ? 'c.code' : 'NULL AS code';
  const rows = db.prepare(`
    SELECT c.id, ${codeCol}, c.name, c.phone,
           COUNT(i.id) AS invoices_count,
           COALESCE(SUM(i.net_total), 0) AS lifetime_spend,
           COALESCE(c.current_balance, 0) AS balance,
           MAX(i.invoice_date) AS last_invoice_date,
           CAST(julianday('now') - julianday(MAX(i.invoice_date)) AS INTEGER) AS days_since
      FROM customers c
      JOIN invoices i ON i.customer_id = c.id
     GROUP BY c.id
    HAVING MAX(i.invoice_date) IS NOT NULL
       AND julianday('now') - julianday(MAX(i.invoice_date)) >= ? * 30
     ORDER BY days_since DESC`).all(months);
  return { months, count: rows.length, rows };
}

// أعمار الديون: توزيع الباقي على الفواتير حسب عمرها (30/60/90 وأكتر) + إجمالي لكل عميل
function agingReport(db) {
  const codeCol = hasCol(db, 'customers', 'code') ? 'c.code' : 'NULL AS code';
  const rows = db.prepare(`
    SELECT c.id, ${codeCol}, c.name, c.phone,
           SUM(CASE WHEN julianday('now') - julianday(i.invoice_date) <= 30 THEN i.remaining ELSE 0 END) AS d30,
           SUM(CASE WHEN julianday('now') - julianday(i.invoice_date) > 30 AND julianday('now') - julianday(i.invoice_date) <= 60 THEN i.remaining ELSE 0 END) AS d60,
           SUM(CASE WHEN julianday('now') - julianday(i.invoice_date) > 60 AND julianday('now') - julianday(i.invoice_date) <= 90 THEN i.remaining ELSE 0 END) AS d90,
           SUM(CASE WHEN julianday('now') - julianday(i.invoice_date) > 90 THEN i.remaining ELSE 0 END) AS d90p,
           SUM(i.remaining) AS total,
           MAX(i.invoice_date) AS last_invoice_date,
           COUNT(CASE WHEN i.remaining > 0 THEN 1 END) AS open_invoices
      FROM invoices i
      JOIN customers c ON c.id = i.customer_id
     WHERE COALESCE(i.remaining, 0) > 0
     GROUP BY c.id
     ORDER BY total DESC`).all();
  const round = (n) => Math.round((Number(n) || 0) * 100) / 100;
  const totals = rows.reduce((a, r) => ({
    d30: a.d30 + (Number(r.d30) || 0), d60: a.d60 + (Number(r.d60) || 0),
    d90: a.d90 + (Number(r.d90) || 0), d90p: a.d90p + (Number(r.d90p) || 0),
    total: a.total + (Number(r.total) || 0)
  }), { d30: 0, d60: 0, d90: 0, d90p: 0, total: 0 });
  return {
    rows: rows.map((r) => ({ ...r, d30: round(r.d30), d60: round(r.d60), d90: round(r.d90), d90p: round(r.d90p), total: round(r.total) })),
    totals: { d30: round(totals.d30), d60: round(totals.d60), d90: round(totals.d90), d90p: round(totals.d90p), total: round(totals.total) },
    customers: rows.length
  };
}

module.exports = { TIERS, tierOf, tierLabel, loyaltyConfig, tierForCustomer, tierCounts, lapsedCustomers, agingReport, searchCustomers, normName, normPhone, refreshCache, migrate, ledger, balanceOf, balancesAll, summary, rebuildBalances };
