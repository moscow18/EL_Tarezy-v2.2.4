'use strict';

// ─── ترحيل من نظام قديم (لابتوب) لجهاز المحل ─────────────────────────────────
// القاعدة: القديم سجل تاريخي بس. النقاط والتصنيف بيبدأوا من الصفر يوم النقل،
// والفواتير المستوردة بتتحفظ بعلامة is_imported عشان محرك النقاط يتجاهلها.
// الأرصدة الافتتاحية بتتنقل بحيث الليدجر يطلع نفس رصيد النظام القديم.

const crm = require('./crm');

function normPhone(v) {
  return String(v == null ? '' : v)
    .replace(/[\u0660-\u0669]/g, (c) => String(c.charCodeAt(0) - 0x0660))
    .replace(/\D/g, '');
}
function normName(v) {
  return String(v == null ? '' : v).trim().toLowerCase()
    .replace(/\u0623|\u0625|\u0622/g, '\u0627')
    .replace(/\u0649/g, '\u064a')
    .replace(/\u0629/g, '\u0647');
}
const money = (n) => Math.round((Number(n) || 0) * 100) / 100;

function hasCol(db, table, col) {
  try { return db.prepare('PRAGMA table_info(' + table + ')').all().some((c) => c.name === col); } catch (e) { return false; }
}

// كل العملاء الحاليين مفهرسين بالرقم والاسم
function customerIndex(db) {
  const rows = db.prepare('SELECT id, code, name, phone, opening_balance, current_balance FROM customers').all();
  const byPhone = new Map();
  const byName = new Map();
  rows.forEach((r) => {
    const p = normPhone(r.phone);
    if (p) byPhone.set(p, r);
    const n = normName(r.name);
    if (n) byName.set(n, r);
  });
  return { rows, byPhone, byName };
}

// المرجع ممكن يكون كائن {phone,name} أو نص (رقم تليفون أو اسم)
function refInfo(ref) {
  if (ref && typeof ref === 'object') return { phone: ref.phone || '', name: ref.name || '' };
  const str = String(ref == null ? '' : ref).trim();
  const digits = normPhone(str);
  if (digits.length >= 7) return { phone: str, name: '' };
  return { phone: '', name: str };
}

function matchCustomer(index, ref) {
  const info = refInfo(ref);
  const phone = normPhone(info.phone);
  if (phone) {
    const hit = index.byPhone.get(phone) || index.byPhone.get(phone.slice(-9));
    if (hit) return hit;
  }
  const name = normName(info.name);
  if (name) return index.byName.get(name) || null;
  return null;
}

// ─── الخطة (dry-run): مفيش أي كتابة ──────────────────────────────────────────
function plan(db, source, opts = {}) {
  const cutoffDate = String(opts.cutoffDate || new Date().toISOString().slice(0, 10)).slice(0, 10);
  const index = customerIndex(db);
  const existingNumbers = new Set(db.prepare('SELECT invoice_number FROM invoices').all().map((r) => String(r.invoice_number)));
  const customers = Array.isArray(source.customers) ? source.customers : [];
  const invoices = Array.isArray(source.invoices) ? source.invoices : [];

  const newCustomers = [];
  const matched = [];
  const unmatchedInvoices = [];
  const duplicateNumbers = [];
  const seenNumbers = new Set();

  customers.forEach((c) => {
    const hit = matchCustomer(index, c);
    if (hit) matched.push({ source: c, existing: hit });
    else newCustomers.push({ source: c });
  });

  const perCustomer = new Map(); // key → { ref, remaining, count }
  invoices.forEach((inv) => {
    const ref = inv.customer || inv.customer_phone || inv.customer_name;
    const hit = matchCustomer(index, ref);
    const number = String(inv.number || inv.invoice_number || '').trim();
    if (!number) { duplicateNumbers.push({ number: '(فاضي)', reason: 'فاتورة بدون رقم' }); return; }
    if (existingNumbers.has(number) || seenNumbers.has(number)) {
      duplicateNumbers.push({ number, reason: existingNumbers.has(number) ? 'الرقم موجود في الداتابيز' : 'الرقم مكرر في الملف' });
      return;
    }
    seenNumbers.add(number);
    const info = refInfo(ref);
    const key = hit ? 'id:' + hit.id : 'new:' + (normPhone(info.phone) || normName(info.name));
    if (!perCustomer.has(key)) perCustomer.set(key, { ref, existing: hit, remaining: 0, count: 0, invoices: [] });
    const row = perCustomer.get(key);
    const net = money(inv.net_total != null ? inv.net_total : inv.total);
    const paid = money(inv.amount_paid != null ? inv.amount_paid : 0);
    const remaining = money(inv.remaining != null ? inv.remaining : net - paid);
    row.remaining = money(row.remaining + remaining);
    row.count += 1;
    row.invoices.push({ number, date: inv.date || inv.invoice_date, net, paid, remaining });
    if (!hit) unmatchedInvoices.push(number);
  });

  // خطة الأرصدة لكل عميل في المصدر — حتى اللي معندهوش فواتير (رصيد قديم بس)
  const balancePlan = [];
  customers.forEach((c) => {
    const hit = matchCustomer(index, c);
    const key = hit ? 'id:' + hit.id : 'new:' + (normPhone(c.phone) || normName(c.name));
    const row = perCustomer.get(key);
    const remaining = row ? row.remaining : 0;
    const sourceBalance = money(c.balance);
    balancePlan.push({
      customer: (hit && hit.name) || c.name || c.phone || '—',
      existingId: hit ? hit.id : null,
      newKey: hit ? null : (normPhone(c.phone) || normName(c.name)),
      isNew: !hit,
      invoices: row ? row.count : 0,
      remaining,
      sourceBalance,
      openingToWrite: money(sourceBalance - remaining)
    });
  });
  // عميل عنده فواتير في المصدر بس مش مذكور في قائمة العملاء
  perCustomer.forEach((row, key) => {
    if (row.existing || balancePlan.some((b) => b.newKey === key.replace(/^new:/, ''))) return;
    balancePlan.push({
      customer: (row.ref && (row.ref.name || row.ref.phone)) || '—',
      existingId: row.existing ? row.existing.id : null,
      newKey: key.replace(/^new:/, ''),
      isNew: !row.existing,
      invoices: row.count,
      remaining: row.remaining,
      sourceBalance: money(row.ref && row.ref.balance),
      openingToWrite: money((Number(row.ref && row.ref.balance) || 0) - row.remaining)
    });
  });

  return {
    cutoffDate,
    customersInSource: customers.length,
    customersMatched: matched.length,
    customersNew: newCustomers.length,
    invoicesInSource: invoices.length,
    invoicesToImport: [...perCustomer.values()].reduce((a, r) => a + r.count, 0),
    duplicateNumbers,
    balancePlan,
    newCustomerNames: newCustomers.map((x) => (x.source && (x.source.name || x.source.phone)) || '—').slice(0, 50)
  };
}

// ─── التنفيذ: transaction واحدة ─────────────────────────────────────────────
function apply(db, source, opts = {}) {
  const cutoffDate = String(opts.cutoffDate || new Date().toISOString().slice(0, 10)).slice(0, 10);
  const batch = String(opts.batch || ('imp-' + Date.now()));
  const resetPoints = opts.resetAllPoints === true;
  const p = plan(db, source, { cutoffDate });
  if (p.duplicateNumbers.length) {
    throw new Error('فيه ' + p.duplicateNumbers.length + ' رقم فاتورة متعارض — نظّفهم الأول (dry-run بيوريهم)');
  }
  const hasImported = hasCol(db, 'invoices', 'is_imported');
  if (!hasImported) throw new Error('عمود is_imported مش موجود — شغّل البرنامج مرة الأول عشان الترحيل يضيف الأعمدة');

  const result = { batch, cutoffDate, customersCreated: 0, invoicesImported: 0, openings: [], pointsReset: 0 };
  const tx = db.transaction(() => {
    // 1) العملاء الجداد
    const insC = db.prepare('INSERT INTO customers (name, phone, address, opening_balance, current_balance) VALUES (?,?,?,?,0)');
    const created = new Map(); // key → id
    (source.customers || []).forEach((c) => {
      const hit = matchCustomer(customerIndex(db), c);
      if (hit) return;
      const id = Number(insC.run(c.name || c.phone || 'عميل', c.phone || null, c.address || null, 0).lastInsertRowid);
      created.set(normPhone(c.phone) || normName(c.name), id);
      result.customersCreated += 1;
    });

    // 2) الفواتير بعلامة مستوردة
    const insI = db.prepare(`INSERT INTO invoices
      (invoice_number, customer_id, invoice_date, subtotal, net_total, amount_paid, remaining, status,
       is_imported, source, import_batch, imported_at, points_earned)
      VALUES (?,?,?,?,?,?,?,?,1,'import',?,datetime('now'),0)`);
    (source.invoices || []).forEach((inv) => {
      const ref = inv.customer || inv.customer_phone || inv.customer_name;
      let hit = matchCustomer(customerIndex(db), ref);
      if (!hit) {
        const info = refInfo(ref);
        const key = normPhone(info.phone) || normName(info.name);
        const id = created.get(key);
        if (id) hit = { id };
      }
      if (!hit) return;
      const net = money(inv.net_total != null ? inv.net_total : inv.total);
      const paid = money(inv.amount_paid != null ? inv.amount_paid : 0);
      const remaining = money(inv.remaining != null ? inv.remaining : net - paid);
      insI.run(String(inv.number || inv.invoice_number), hit.id, inv.date || inv.invoice_date,
        net, net, paid, remaining, inv.status || 'تم التسليم', batch);
      result.invoicesImported += 1;
    });

    // 3) الأرصدة الافتتاحية = رصيد النظام القديم − مجموع باقي الفواتير المستوردة
    const upd = db.prepare('UPDATE customers SET opening_balance = ? WHERE id = ?');
    const findNew = db.prepare('SELECT id FROM customers WHERE phone_norm = ? OR name_norm = ? LIMIT 1');
    p.balancePlan.forEach((b) => {
      let id = b.existingId;
      if (!id && b.newKey) {
        const hit = findNew.get(b.newKey, b.newKey);
        id = hit ? hit.id : null;
      }
      if (!id) return;
      upd.run(b.openingToWrite, id);
      result.openings.push({ id, opening: b.openingToWrite });
    });

    // 4) تصفير النقاط (اختياري وصريح)
    if (resetPoints) {
      const n = db.prepare("SELECT COUNT(*) c FROM loyalty_ledger").get().c;
      db.prepare('DELETE FROM loyalty_ledger').run();
      db.prepare('UPDATE customers SET points_balance = 0, loyalty_use_count = 0').run();
      db.prepare('UPDATE invoices SET points_earned = 0').run();
      result.pointsReset = n;
    }

    // 5) إعدادات القطع والتصنيف
    const cfg = db.prepare('INSERT INTO app_config (key, value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
    cfg.run('loyalty_cutoff_date', cutoffDate);
    cfg.run('import_batch_id', batch);
    cfg.run('tier_basis', opts.tierBasis || 'points');
  });
  tx();

  // 6) الكاش يطابق الليدجر
  try { crm.rebuildBalances(db, { dryRun: false }); } catch (e) {}
  return result;
}

// ─── التحقق بعد الترحيل ─────────────────────────────────────────────────────
function verify(db, opts = {}) {
  const batch = opts.batch || null;
  const checks = [];
  const add = (name, ok, detail) => checks.push({ name, ok: !!ok, detail: detail || '' });
  const hasImported = hasCol(db, 'invoices', 'is_imported');
  if (!hasImported) { add('عمود is_imported موجود', false, 'مش موجود'); return { checks, ok: false }; }

  const imported = db.prepare(`SELECT COUNT(*) AS n FROM invoices WHERE is_imported = 1${batch ? ' AND import_batch = ?' : ''}`)
    .get(...(batch ? [batch] : []));
  add('الفواتير المستوردة مسجّلة', Number(imported.n) > 0, Number(imported.n) + ' فاتورة');

  const ptsOnImported = db.prepare('SELECT COALESCE(SUM(points_earned),0) AS p FROM invoices WHERE is_imported = 1').get().p;
  add('المستورد ملهوش نقاط على الفواتير', Number(ptsOnImported) === 0, 'مجموع النقاط: ' + Number(ptsOnImported));

  const ledgerOnImported = db.prepare(`SELECT COUNT(*) AS n FROM loyalty_ledger l
     JOIN invoices i ON i.id = l.invoice_id WHERE i.is_imported = 1`).get().n;
  add('مفيش سطور نقاط للفواتير المستوردة', Number(ledgerOnImported) === 0, Number(ledgerOnImported) + ' سطر');

  const cutoff = crm.loyaltyConfig(db).cutoff;
  if (cutoff) {
    const beforeCut = db.prepare(`SELECT COUNT(*) AS n FROM invoices
       WHERE date(invoice_date) < ? AND COALESCE(points_earned,0) > 0`).get(cutoff).n;
    add('مفيش فاتورة قبل القطع عليها نقاط', Number(beforeCut) === 0, Number(beforeCut) + ' فاتورة');
  }

  // الرصيد من الليدجر لازم يطابق المخزّن (اللي المفروض يكون رصيد النظام القديم)
  let balanceMismatch = [];
  try {
    const diff = crm.rebuildBalances(db, { dryRun: true });
    balanceMismatch = diff.diffs || [];
  } catch (e) {}
  add('الليدجر مطابق للرصيد المخزّن', balanceMismatch.length === 0, balanceMismatch.length + ' عميل فيهم فرق');

  // التصنيف: الكل جديد بعد الترحيل
  let notNew = [];
  try {
    const rows = db.prepare('SELECT id, name FROM customers').all();
    notNew = rows.filter((r) => crm.tierForCustomer(db, r.id).key !== 'new');
  } catch (e) {}
  add('كل العملاء «جديد» بعد الترحيل', notNew.length === 0, notNew.length + ' عميل مش جديد');

  // النقاط: الديسكتوب = الأبليكيشن (لو الأرقام جاية من السحابة)
  if (opts.appPoints && typeof opts.appPoints === 'object') {
    const rows = db.prepare('SELECT id, phone, points_balance FROM customers').all();
    const bad = [];
    rows.forEach((r) => {
      const key = normPhone(r.phone);
      if (!key || !(key in opts.appPoints)) return;
      if (Number(opts.appPoints[key]) !== Number(r.points_balance || 0)) bad.push({ phone: key, desktop: Number(r.points_balance || 0), app: Number(opts.appPoints[key]) });
    });
    add('نقاط الديسكتوب = نقاط الأبليكيشن', bad.length === 0, bad.length ? JSON.stringify(bad.slice(0, 5)) : rows.length + ' عميل متطابقين');
  }

  return { checks, ok: checks.every((c) => c.ok) };
}

module.exports = { plan, apply, verify, normPhone, normName };
