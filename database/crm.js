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

module.exports = { refreshCache, migrate, ledger, balanceOf, balancesAll, summary, rebuildBalances };
