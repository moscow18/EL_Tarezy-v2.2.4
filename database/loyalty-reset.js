// تصفير نقاط الترحيل — مرة واحدة على جهاز المحل بعد ما البيانات تنزل من السحابة.
//
// ليه؟ الفواتير القديمة تاريخ بس: مفيش نقاط، مفيش سلّم خصم، وكل العملاء «جديد».
// النقاط والتصنيف يبدأوا من الفواتير اللي بعد يوم التشغيل بس.
//
// المسار: scan (dry-run بالأرقام) → backup → apply (transaction واحدة) → verify.
// الدالة دي مبتاخدش نسخة احتياطية بنفسها؛ اللي بيناديها (IPC) بياخدها قبل التنفيذ.

const crm = require('./crm');

function todayLocal(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function hasCol(db, table, col) {
  try { return db.prepare('PRAGMA table_info(' + table + ')').all().some((c) => c.name === col); }
  catch (e) { return false; }
}

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

function getCfg(db, key) {
  try {
    const r = db.prepare('SELECT value FROM app_config WHERE key = ?').get(key);
    return r ? String(r.value == null ? '' : r.value) : null;
  } catch (e) { return null; }
}

function setCfg(db, key, value) {
  db.prepare('INSERT INTO app_config (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, String(value));
}

// الأعمدة اللي البوابة والتصفير بيعتمدوا عليها — بتتضاف لو الداتابيز قديمة
function ensureColumns(db) {
  const add = (table, col, ddl) => {
    if (!hasCol(db, table, col)) { try { db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${ddl}`); } catch (e) {} }
  };
  add('invoices', 'is_imported', 'INTEGER DEFAULT 0');
  add('invoices', 'import_batch', 'TEXT');
  add('invoices', 'imported_at', 'TEXT');
  add('invoices', 'source', 'TEXT');
  try { db.exec('CREATE INDEX IF NOT EXISTS idx_invoices_imported ON invoices(is_imported)'); } catch (e) {}
}

// ── dry-run: الأرقام اللي هتتغير قبل أي تنفيذ ────────────────────────────────
function scan(db, opts = {}) {
  const cutoff = opts.cutoff || todayLocal();
  const hasImp = hasCol(db, 'invoices', 'is_imported');
  const impCond = hasImp ? 'COALESCE(is_imported, 0) = 1' : '1 = 0';
  const one = (sql, ...args) => {
    try { const r = db.prepare(sql).get(...args); return r ? Object.values(r)[0] : 0; } catch (e) { return 0; }
  };

  const invoicesTotal = Number(one('SELECT COUNT(*) FROM invoices')) || 0;
  const willMark = Number(one(
    `SELECT COUNT(*) FROM invoices WHERE date(invoice_date) < ? AND COALESCE(${hasImp ? 'is_imported' : '0'}, 0) = 0`, cutoff)) || 0;
  const alreadyMarked = Number(one(`SELECT COUNT(*) FROM invoices WHERE ${impCond}`)) || 0;

  const customersTotal = Number(one('SELECT COUNT(*) FROM customers')) || 0;
  const customersWithPoints = Number(one('SELECT COUNT(*) FROM customers WHERE COALESCE(points_balance, 0) > 0')) || 0;
  const pointsTotal = round2(one('SELECT COALESCE(SUM(points_balance), 0) FROM customers'));
  const ladderUses = Number(one('SELECT COALESCE(SUM(loyalty_use_count), 0) FROM customers')) || 0;

  const ledgerRows = Number(one('SELECT COUNT(*) FROM loyalty_ledger')) || 0;
  const ledgerPoints = Number(one('SELECT COALESCE(SUM(points), 0) FROM loyalty_ledger')) || 0;
  const ledgerOld = Number(one(
    `SELECT COUNT(*) FROM loyalty_ledger l WHERE l.invoice_id IS NULL
       OR date(l.created_at) < ?
       OR l.invoice_id IN (SELECT id FROM invoices WHERE date(invoice_date) < ? ${hasImp ? 'OR COALESCE(is_imported, 0) = 1' : ''})`,
    cutoff, cutoff)) || 0;

  const balancesTotal = round2(one('SELECT COALESCE(SUM(current_balance), 0) FROM customers'));
  const paidTotal = round2(one('SELECT COALESCE(SUM(amount_paid), 0) FROM invoices'));
  const remainingTotal = round2(one('SELECT COALESCE(SUM(remaining), 0) FROM invoices'));

  let tiers = { new: 0, regular: 0, vip: 0, gold: 0 };
  try { tiers = crm.tierCounts(db, { cutoff }); } catch (e) {}

  return {
    cutoff,
    done: alreadyMarked > 0 && getCfg(db, 'loyalty_reset_at'),
    invoicesTotal, willMark, alreadyMarked,
    customersTotal, customersWithPoints, pointsTotal, ladderUses,
    ledgerRows, ledgerPoints, ledgerOld,
    balancesTotal, paidTotal, remainingTotal,
    tiers
  };
}

// ── التنفيذ: transaction واحدة، بيرجع تقرير بالأرقام قبل/بعد ──────────────────
function apply(db, opts = {}) {
  const cutoff = opts.cutoff || todayLocal();
  const batch = opts.batch || ('reset-' + cutoff.replace(/-/g, ''));
  const basis = opts.basis === 'spend_after_cutoff' ? 'spend_after_cutoff' : 'points';
  ensureColumns(db);

  const before = scan(db, { cutoff });
  const now = new Date().toISOString();
  let marked = 0, ledgerDeleted = 0, customersZeroed = 0, invoicesZeroed = 0;

  const tx = db.transaction(() => {
    // ١) الفواتير القديمة = مستوردة (تاريخ بس)
    marked = db.prepare(
      `UPDATE invoices
          SET is_imported = 1, source = 'import', import_batch = ?, imported_at = ?
        WHERE date(invoice_date) < ? AND COALESCE(is_imported, 0) = 0`).run(batch, now, cutoff).changes;
    // نقاط أي فاتورة مستوردة أو قبل الحد = صفر
    invoicesZeroed = db.prepare(
      `UPDATE invoices SET points_earned = 0, points_redeemed = 0
        WHERE (COALESCE(is_imported, 0) = 1 OR date(invoice_date) < ?)
          AND (COALESCE(points_earned, 0) != 0 OR COALESCE(points_redeemed, 0) != 0)`).run(cutoff).changes;

    // ٢) النقاط والسلّم: الليدجر القديم يتشال، والرصيد المخزّن يتصفّر
    ledgerDeleted = db.prepare(
      `DELETE FROM loyalty_ledger WHERE invoice_id IS NULL
         OR date(created_at) < ?
         OR invoice_id IN (SELECT id FROM invoices WHERE COALESCE(is_imported, 0) = 1 OR date(invoice_date) < ?)`)
      .run(cutoff, cutoff).changes;
    customersZeroed = db.prepare(
      `UPDATE customers SET points_balance = 0, loyalty_use_count = 0
        WHERE COALESCE(points_balance, 0) != 0 OR COALESCE(loyalty_use_count, 0) != 0`).run().changes;

    // ٣) الحد وأساس التصنيف: كل العملاء «جديد» لحد ما تيجي فواتير بعده
    setCfg(db, 'loyalty_cutoff_date', cutoff);
    setCfg(db, 'tier_basis', basis);
    setCfg(db, 'loyalty_reset_at', now);
    setCfg(db, 'loyalty_reset_batch', batch);
  });
  tx();

  const after = scan(db, { cutoff });
  return {
    batch, cutoff, basis, ranAt: now,
    marked, invoicesZeroed, ledgerDeleted, customersZeroed,
    before, after,
    balances: { before: before.balancesTotal, after: after.balancesTotal },
    unchanged: {
      balances: before.balancesTotal === after.balancesTotal,
      paid: before.paidTotal === after.paidTotal,
      remaining: before.remainingTotal === after.remainingTotal,
      invoices: before.invoicesTotal === after.invoicesTotal
    }
  };
}

// ── الفحص بعد التنفيذ: صفر نقاط، صفر سلّم، أرصدة وكشوف زي ما هي ──────────────
function verify(db, opts = {}) {
  const cutoff = opts.cutoff || getCfg(db, 'loyalty_cutoff_date') || todayLocal();
  const checks = [];
  const add = (name, ok, detail) => checks.push({ name, ok: !!ok, detail: detail || '' });
  const one = (sql, ...args) => {
    try { const r = db.prepare(sql).get(...args); return r ? Object.values(r)[0] : 0; } catch (e) { return 0; }
  };

  const oldWithPoints = Number(one(
    `SELECT COUNT(*) FROM invoices WHERE date(invoice_date) < ? AND COALESCE(points_earned, 0) != 0`, cutoff)) || 0;
  add('مفيش فاتورة قديمة بنقاط', oldWithPoints === 0, oldWithPoints + ' فاتورة');

  const unmarked = Number(one(
    `SELECT COUNT(*) FROM invoices WHERE date(invoice_date) < ? AND COALESCE(is_imported, 0) = 0`, cutoff)) || 0;
  add('كل فاتورة قبل الحد معلّمة مستوردة', unmarked === 0, unmarked + ' فاتورة من غير علامة');

  const oldLedger = Number(one(
    `SELECT COUNT(*) FROM loyalty_ledger WHERE invoice_id IS NULL
       OR invoice_id IN (SELECT id FROM invoices WHERE COALESCE(is_imported, 0) = 1 OR date(invoice_date) < ?)`,
    cutoff)) || 0;
  add('مفيش سطور نقاط على القديم', oldLedger === 0, oldLedger + ' سطر');

  // كل عميل ملوش فواتير بعد الحد: صفر نقاط وصفر سلّم
  const dirtyCustomers = Number(one(
    `SELECT COUNT(*) FROM customers c
      WHERE (COALESCE(c.points_balance, 0) != 0 OR COALESCE(c.loyalty_use_count, 0) != 0)
        AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.customer_id = c.id
              AND COALESCE(i.is_imported, 0) = 0 AND date(i.invoice_date) >= ?)`, cutoff)) || 0;
  add('العملاء من غير فواتير جديدة: صفر نقاط وصفر سلّم', dirtyCustomers === 0, dirtyCustomers + ' عميل');

  let tiers = { new: 0, regular: 0, vip: 0, gold: 0 };
  try { tiers = crm.tierCounts(db, { cutoff }); } catch (e) {}
  const totalCustomers = Number(one('SELECT COUNT(*) FROM customers')) || 0;
  add('التصنيف من الصفر: الكل «جديد»', (tiers.new || 0) === totalCustomers,
    `جديد ${tiers.new || 0} من ${totalCustomers} (دائم ${tiers.regular || 0}، مميز ${tiers.vip || 0}، ذهبي ${tiers.gold || 0})`);

  if (opts.balancesBefore != null) {
    const now = round2(one('SELECT COALESCE(SUM(current_balance), 0) FROM customers'));
    add('الأرصدة ما اتغيرتش', round2(opts.balancesBefore) === now, `${round2(opts.balancesBefore)} → ${now}`);
  }
  if (opts.invoicesBefore != null) {
    const now = Number(one('SELECT COUNT(*) FROM invoices')) || 0;
    add('عدد الفواتير ما اتغيرش', Number(opts.invoicesBefore) === now, `${opts.invoicesBefore} → ${now}`);
  }
  if (opts.appPoints) {
    const rows = db.prepare('SELECT phone, points_balance FROM customers').all();
    const bad = [];
    for (const r of rows) {
      const key = String(r.phone || '').replace(/[^0-9]/g, '').replace(/^0020/, '0').replace(/^20/, '0');
      if (!key) continue;
      if (Object.prototype.hasOwnProperty.call(opts.appPoints, key)
        && Number(opts.appPoints[key]) !== Number(r.points_balance || 0)) {
        bad.push(`${r.phone}: ديسكتوب ${r.points_balance || 0} / أبليكيشن ${opts.appPoints[key]}`);
      }
    }
    add('نفس رقم النقاط على الأبليكيشن', bad.length === 0, bad.slice(0, 5).join(' | '));
  }

  return { ok: checks.every((c) => c.ok), cutoff, checks };
}

module.exports = { scan, apply, verify, ensureColumns, todayLocal };
