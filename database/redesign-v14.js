'use strict';
// Redesign V14: tailor app access, QR order flow, loyalty points.
const crypto = require('crypto');
const bcrypt = require('bcryptjs');

function migrate(db, runSafe) {
  // Tailor (craftsman) app access, tied to the employee row.
  runSafe("ALTER TABLE employees ADD COLUMN app_code TEXT");
  runSafe("ALTER TABLE employees ADD COLUMN app_pin_hash TEXT");
  runSafe("ALTER TABLE employees ADD COLUMN app_access INTEGER DEFAULT 0");
  runSafe("ALTER TABLE employees ADD COLUMN app_last_login TEXT");
  runSafe("ALTER TABLE employees ADD COLUMN app_device_id TEXT");
  runSafe("ALTER TABLE employees ADD COLUMN app_device_label TEXT");
  runSafe("CREATE UNIQUE INDEX IF NOT EXISTS idx_emp_app_code ON employees(app_code)");
  runSafe("ALTER TABLE app_sessions ADD COLUMN device_id TEXT");

  // Invoice QR + workflow timestamps + loyalty.
  runSafe("ALTER TABLE invoices ADD COLUMN qr_token TEXT");
  runSafe("ALTER TABLE invoices ADD COLUMN is_held INTEGER DEFAULT 0");
  runSafe("ALTER TABLE invoices ADD COLUMN ready_at TEXT");
  // The craftsman scans the same QR twice: the first scan says he started the
  // piece on the machine, the second says it is ready. Both moments are kept,
  // with who started it, so time on the machine is readable later.
  runSafe("ALTER TABLE invoices ADD COLUMN work_started_at TEXT");
  runSafe("ALTER TABLE invoices ADD COLUMN work_started_by INTEGER");
  runSafe("ALTER TABLE invoices ADD COLUMN work_at TEXT");
  runSafe("ALTER TABLE invoices ADD COLUMN delivered_at TEXT");
  runSafe("ALTER TABLE invoices ADD COLUMN points_earned INTEGER DEFAULT 0");
  runSafe("ALTER TABLE invoices ADD COLUMN points_redeemed INTEGER DEFAULT 0");
  runSafe("ALTER TABLE invoices ADD COLUMN loyalty_discount REAL DEFAULT 0");
  runSafe("CREATE UNIQUE INDEX IF NOT EXISTS idx_invoices_qr ON invoices(qr_token)");
  // Every invoice carries its own QR, including the ones written before this build.
  try { backfillQrTokens(db); } catch (e) {}

  // الترحيل من نظام قديم: الفواتير المستوردة مسجّلة بعلامة، ومحرك النقاط بيتجاهلها
  // ومعاها أي فاتورة قبل تاريخ القطع (يوم النقل). القديم سجل تاريخي بس.
  runSafe("ALTER TABLE invoices ADD COLUMN is_imported INTEGER DEFAULT 0");
  runSafe("ALTER TABLE invoices ADD COLUMN import_batch TEXT");
  runSafe("ALTER TABLE invoices ADD COLUMN imported_at TEXT");
  runSafe("CREATE INDEX IF NOT EXISTS idx_invoices_imported ON invoices(is_imported, invoice_date)");
  runSafe("ALTER TABLE invoices ADD COLUMN source TEXT");            // 'craftsman' for phone-created invoices
  runSafe("ALTER TABLE invoices ADD COLUMN needs_pricing INTEGER DEFAULT 0");
  runSafe("ALTER TABLE customers ADD COLUMN points_balance INTEGER DEFAULT 0");
  // The discount ladder: 10% then 20% then 30% then back to 10%, one rung per
  // use. Using it never spends points, so the balance is not the ladder.
  runSafe("ALTER TABLE customers ADD COLUMN loyalty_use_count INTEGER DEFAULT 0");

  // Pickup appointment (موعد الاستلام). Internal: printed on the receipt and
  // used by the shop, never mirrored to the customer app.
  runSafe("ALTER TABLE invoices ADD COLUMN pickup_at TEXT");
  // Express surcharge: 0 / 50 / 100 percent, chosen per invoice. The amount is
  // stored too, so a later rate change never re-prices an old invoice.
  runSafe("ALTER TABLE invoices ADD COLUMN express_percent REAL DEFAULT 0");
  runSafe("ALTER TABLE invoices ADD COLUMN express_amount REAL DEFAULT 0");
  runSafe("ALTER TABLE company_settings ADD COLUMN default_turnaround_hours INTEGER DEFAULT 48");

  // One workshop word for "finished, waiting for the customer". Older invoices
  // carry «جاهز للاستلام» from the two-scan days; every screen already treats it
  // as the same thing, but the reports count the new word, so the rows follow.
  // Safe to run on every start: once they are relabelled there is nothing left
  // to match.
  try { db.prepare("UPDATE invoices SET status='في انتظار الاستلام' WHERE status='جاهز للاستلام'").run(); } catch (e) {}

  // v2.3.48: a counter invoice is «استلام الطلب» until the craftsman scans it.
  // The column default had been «تحت الشغل», so a freshly written invoice was
  // already past the first rung and the craftsman's first scan had no step to
  // take: the status stood still in the shop and in the customer app. Invoices
  // nobody has scanned yet, and that are still live, go back to the first rung
  // once; after that the scan moves them.
  try {
    const stamped = db.prepare('SELECT 1 FROM schema_migrations WHERE version = 23048').get();
    if (!stamped) {
      db.prepare(`UPDATE invoices SET status = 'استلام الطلب'
        WHERE status = 'تحت الشغل' AND work_started_at IS NULL AND ready_at IS NULL
          AND delivered_at IS NULL AND coalesce(is_returned,0) = 0 AND coalesce(is_held,0) = 0
          AND invoice_date >= date('now','localtime','-7 days')`).run();
      db.prepare('INSERT OR IGNORE INTO schema_migrations (version) VALUES (23048)').run();
    }
  } catch (e) {}

  db.exec(`
    CREATE TABLE IF NOT EXISTS app_sessions (
      token TEXT PRIMARY KEY,
      kind TEXT NOT NULL,                 -- 'tailor' | 'customer'
      employee_id INTEGER REFERENCES employees(id) ON DELETE CASCADE,
      customer_id INTEGER REFERENCES customers(id) ON DELETE CASCADE,
      device_id TEXT,                     -- the phone a tailor session is bound to
      created_at TEXT DEFAULT (datetime('now')),
      last_seen TEXT
    );
    CREATE TABLE IF NOT EXISTS app_config (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE IF NOT EXISTS customer_accounts (
      customer_id INTEGER PRIMARY KEY REFERENCES customers(id) ON DELETE CASCADE,
      phone TEXT NOT NULL UNIQUE,
      pass_hash TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS customer_notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
      invoice_id INTEGER,
      title TEXT, body TEXT,
      read INTEGER DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS app_chat (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
      from_shop INTEGER NOT NULL DEFAULT 0,
      body TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS loyalty_ledger (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_id INTEGER NOT NULL REFERENCES customers(id),
      invoice_id INTEGER REFERENCES invoices(id),
      kind TEXT NOT NULL,                 -- 'earn' | 'redeem' | 'adjust' | 'reverse'
      points INTEGER NOT NULL,            -- signed
      note TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_ledger_customer ON loyalty_ledger(customer_id);
    CREATE TABLE IF NOT EXISTS loyalty_tiers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      points_required INTEGER NOT NULL UNIQUE,
      discount_percent REAL NOT NULL
    );
    CREATE TABLE IF NOT EXISTS loyalty_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      enabled INTEGER DEFAULT 1,
      egp_per_point REAL DEFAULT 10       -- 1 point per 10 EGP (1000 EGP = 100 points)
    );
    INSERT OR IGNORE INTO loyalty_settings (id) VALUES (1);
    INSERT OR IGNORE INTO loyalty_tiers (points_required, discount_percent) VALUES (100, 10), (200, 20), (300, 30);
  `);
  // Loyalty extras (Dec 11, 2026): a third tier, a cap on the discount, and an
  // expiry window. Additive: shops that already have the two tiers get the third
  // one added, and the settings columns default to 12 months and a 30% cap.
  runSafe("ALTER TABLE loyalty_settings ADD COLUMN expiry_months INTEGER DEFAULT 12");
  runSafe("ALTER TABLE loyalty_settings ADD COLUMN max_discount_percent REAL DEFAULT 30");
  runSafe("INSERT OR IGNORE INTO loyalty_tiers (points_required, discount_percent) VALUES (2000, 30)");
  // القاعدة اللي قررها (Dec 12, 2026): الشرائح بتتحسب بالفلوس اللي اتصرفت،
  // ١٠٠٠ جنيه = ١٠٪، ٢٠٠٠ = ٢٠٪، ٣٠٠٠ = ٣٠٪، و٣٠٪ آخر شريحة لحد ما يرفعها.
  // النقاط بتتحسب أصلاً ١ نقطة لكل ١٠ جنيه، فـ ١٠٠٠ جنيه = ١٠٠ نقطة.
  runSafe("DELETE FROM loyalty_tiers");
  runSafe("INSERT INTO loyalty_tiers (points_required, discount_percent) VALUES (100, 10), (200, 20), (300, 30)");
  // Existing tailors keep working in the app only after an admin enables them.
}

// ─── Loyalty ───────────────────────────────────────────────────────────────
function getLoyaltySettings(db) {
  return {
    ...db.prepare('SELECT enabled, egp_per_point, expiry_months, max_discount_percent FROM loyalty_settings WHERE id = 1').get(),
    tiers: db.prepare('SELECT id, points_required, discount_percent FROM loyalty_tiers ORDER BY points_required').all()
  };
}

function pointsForAmount(db, amount) {
  const s = getLoyaltySettings(db);
  if (!s.enabled || !(s.egp_per_point > 0)) return 0;
  return Math.floor(Math.max(0, amount) / s.egp_per_point);
}

// The discount a tier actually pays: never more than the shop's cap, so a tier
// edited to something wild cannot hand out half an invoice.
function allowedDiscount(db, pointsRequired) {
  const tier = db.prepare('SELECT * FROM loyalty_tiers WHERE points_required = ?').get(pointsRequired);
  if (!tier) throw new Error('شريحة النقاط غير موجودة');
  const cap = Number((db.prepare('SELECT max_discount_percent FROM loyalty_settings WHERE id = 1').get() || {}).max_discount_percent) || 30;
  return { ...tier, discount_percent: Math.min(Number(tier.discount_percent) || 0, cap) };
}

// مميز من ٥٠٠ نقطة (٥٠٠٠ ج.م)، ذهبي من ١٠٠٠ (١٠٠٠٠ ج.م). الاسم بيظهر للعميل جنب رصيده.
const LOYALTY_LEVELS = [{ points: 1000, name: 'عميل ذهبي' }, { points: 500, name: 'عميل مميز' }];
function levelFor(db, balance) {
  const b = Number(balance) || 0;
  const hit = LOYALTY_LEVELS.find(l => b >= l.points);
  return hit ? hit.name : null;
}

// Points live for expiry_months (12 by default). Only points that a ledger row
// says were earned before the window are written off, and a customer with a
// balance but no ledger history (old shops, manual adjustments) is never
// touched: we do not guess how old those points are. Idempotent, because the
// expire rows record what has already been written off.
function expirePoints(db, customerId) {
  const s = db.prepare('SELECT expiry_months FROM loyalty_settings WHERE id = 1').get() || {};
  const months = Math.max(1, Number(s.expiry_months) || 12);
  const c = db.prepare('SELECT points_balance FROM customers WHERE id = ?').get(customerId);
  if (!c) return 0;
  const old = db.prepare(`SELECT COALESCE(SUM(points), 0) v FROM loyalty_ledger
      WHERE customer_id = ? AND kind = 'earn' AND created_at < datetime('now', ?)`).get(customerId, '-' + months + ' months').v;
  const written = -db.prepare("SELECT COALESCE(SUM(points), 0) v FROM loyalty_ledger WHERE customer_id = ? AND kind = 'expire'").get(customerId).v;
  const expired = Math.max(0, Math.min(Number(c.points_balance) || 0, old - written));
  if (expired <= 0) return 0;
  db.transaction(() => {
    db.prepare("INSERT INTO loyalty_ledger (customer_id, invoice_id, kind, points, note) VALUES (?,?,?,?,?)")
      .run(customerId, null, 'expire', -expired, `انتهت صلاحية ${expired} نقطة`);
    db.prepare('UPDATE customers SET points_balance = COALESCE(points_balance, 0) - ? WHERE id = ?').run(expired, customerId);
  })();
  return expired;
}

// Redeem a tier: returns discount percent for the chosen tier (points_required), validating balance.
function tierFor(db, customerId, pointsRequired) {
  expirePoints(db, customerId);
  const tier = allowedDiscount(db, pointsRequired);
  const c = db.prepare('SELECT points_balance FROM customers WHERE id = ?').get(customerId);
  if (!c || (c.points_balance || 0) < tier.points_required) throw new Error('رصيد النقاط غير كاف');
  return tier;
}

function addLedger(db, customerId, invoiceId, kind, points, note) {
  db.prepare('INSERT INTO loyalty_ledger (customer_id, invoice_id, kind, points, note) VALUES (?,?,?,?,?)')
    .run(customerId, invoiceId || null, kind, points, note || null);
  db.prepare('UPDATE customers SET points_balance = COALESCE(points_balance,0) + ? WHERE id = ?').run(points, customerId);
  // A change to the balance is something the customer should hear about on the
  // phone, so it writes a notification like the order stages do. Expiry stays
  // silent here: it is already shown in the ledger.
  if (points > 0) {
    const bal = db.prepare('SELECT points_balance FROM customers WHERE id = ?').get(customerId);
    db.prepare('INSERT INTO customer_notifications (customer_id, invoice_id, title, body) VALUES (?,?,?,?)')
      .run(customerId, invoiceId || null, 'نقاطك زادت', `+${points} نقطة — رصيدك ${Number(bal && bal.points_balance) || 0} نقطة`);
  } else if (points < 0 && kind === 'redeem') {
    const bal = db.prepare('SELECT points_balance FROM customers WHERE id = ?').get(customerId);
    db.prepare('INSERT INTO customer_notifications (customer_id, invoice_id, title, body) VALUES (?,?,?,?)')
      .run(customerId, invoiceId || null, 'استخدمت نقاطك', `${note || ''} — رصيدك ${Number(bal && bal.points_balance) || 0} نقطة`);
  }
}

// The rung this customer is on right now. The ladder is his own rule: 10%, then
// 20%, then 30%, then it starts again at 10%, and using it never spends a point.
// The first rung still needs its points, so the ladder belongs to customers who
// earned it.
function ladderFor(db, customerId) {
  const s = getLoyaltySettings(db);
  if (!s.enabled) return null;
  const tiers = (s.tiers || []).slice().sort((a, b) => a.points_required - b.points_required);
  if (!tiers.length) return null;
  expirePoints(db, customerId);
  const c = db.prepare('SELECT points_balance, COALESCE(loyalty_use_count,0) AS uses FROM customers WHERE id = ?').get(customerId);
  if (!c) return null;
  const uses = Number(c.uses) || 0;
  const entry = tiers[0];
  const eligible = (Number(c.points_balance) || 0) >= Number(entry.points_required);
  const tier = tiers[uses % tiers.length];
  return {
    uses, eligible,
    rung: (uses % tiers.length) + 1,
    of: tiers.length,
    points_required: Number(tier.points_required),
    discount_percent: Math.min(Number(tier.discount_percent) || 0, Number(s.max_discount_percent) || 30)
  };
}

// Called inside the saveInvoice transaction after the invoice row exists.
// Using the ladder advances it and never touches the balance.
// تاريخ القطع: يوم الترحيل من النظام القديم (YYYY-MM-DD) — أي فاتورة قبله مبتديش نقاط
function loyaltyCutoff(db) {
  try {
    const r = db.prepare("SELECT value FROM app_config WHERE key = 'loyalty_cutoff_date'").get();
    const v = r && String(r.value || '').slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(v || '') ? v : null;
  } catch (e) { return null; }
}

// فاتورة مستوردة أو قبل القطع؟ مفيش نقاط ومفيش سلّم خصم عليها
function isLoyaltyExcluded(db, invoiceId) {
  try {
    const r = db.prepare('SELECT is_imported, invoice_date FROM invoices WHERE id = ?').get(invoiceId) || {};
    if (Number(r.is_imported) === 1) return true;
    const cut = loyaltyCutoff(db);
    const d = r.invoice_date ? String(r.invoice_date).slice(0, 10) : null;
    if (cut && d && d < cut) return true;
  } catch (e) {}
  return false;
}

function applyInvoiceLoyalty(db, invoiceId, customerId, netTotal, redeemTier) {
  if (!customerId) return { earned: 0, redeemed: 0, ladderPercent: 0 };
  // بوابة الترحيل: الفواتير القديمة/المستوردة مبتديش نقاط ولا بتفتح سلّم خصم
  if (isLoyaltyExcluded(db, invoiceId)) {
    try { db.prepare('UPDATE invoices SET points_earned = 0, points_redeemed = 0 WHERE id = ?').run(invoiceId); } catch (e) {}
    return { earned: 0, redeemed: 0, ladderPercent: 0, excluded: true };
  }
  let ladderPercent = 0;
  if (redeemTier) {
    const lad = ladderFor(db, customerId);
    if (!lad || !lad.eligible) throw new Error('رصيد النقاط لا يكفي لبدء خصم الولاء');
    ladderPercent = lad.discount_percent;
    db.prepare('UPDATE customers SET loyalty_use_count = COALESCE(loyalty_use_count,0) + 1 WHERE id = ?').run(customerId);
    addLedger(db, customerId, invoiceId, 'ladder', 0, `خصم ولاء ${ladderPercent}% (استخدام رقم ${lad.uses + 1})`);
  }
  const earned = pointsForAmount(db, netTotal);
  if (earned > 0) addLedger(db, customerId, invoiceId, 'earn', earned, 'نقاط فاتورة');
  db.prepare('UPDATE invoices SET points_earned=?, points_redeemed=? WHERE id=?').run(earned, 0, invoiceId);
  return { earned, redeemed: 0, ladderPercent };
}

// ─── Tailor app access ─────────────────────────────────────────────────────
function randomPin() { return String(crypto.randomInt(100000, 1000000)); }

function nextTailorCode(db) {
  for (let i = 0; i < 50; i++) {
    const code = 'T' + String(crypto.randomInt(1000, 10000));
    if (!db.prepare('SELECT 1 FROM employees WHERE app_code = ?').get(code)) return code;
  }
  throw new Error('تعذر توليد كود');
}

// Create/enable app access for an employee. Returns { code, pin } (pin shown once).
function grantTailorAccess(db, employeeId) {
  const emp = db.prepare('SELECT id, app_code FROM employees WHERE id = ?').get(employeeId);
  if (!emp) throw new Error('الخياط غير موجود');
  const code = emp.app_code || nextTailorCode(db);
  const pin = randomPin();
  db.prepare('UPDATE employees SET app_code=?, app_pin_hash=?, app_access=1 WHERE id=?')
    .run(code, bcrypt.hashSync(pin, 10), employeeId);
  return { code, pin };
}

// Revoke: disables access and kills every open session immediately.
function revokeTailorAccess(db, employeeId) {
  db.prepare('UPDATE employees SET app_access=0 WHERE id=?').run(employeeId);
  db.prepare("DELETE FROM app_sessions WHERE kind='tailor' AND employee_id=?").run(employeeId);
}

// Unlock bound phone so the craftsman can link a new device with owner approval.
function unlockTailorDevice(db, employeeId) {
  db.prepare('UPDATE employees SET app_device_id=NULL, app_device_label=NULL WHERE id=?').run(employeeId);
  db.prepare("DELETE FROM app_sessions WHERE kind='tailor' AND employee_id=?").run(employeeId);
}

// Generate a personal QR login session token for an enabled craftsman.
function createTailorQrToken(db, employeeId) {
  const emp = db.prepare('SELECT id, name, app_code, app_access, is_active, app_device_id, app_device_label FROM employees WHERE id = ?').get(employeeId);
  if (!emp) throw new Error('الخياط غير موجود');
  if (!emp.app_access || emp.is_active === 0) throw new Error('فعّل وصول التطبيق لهذا الصنايعي أولاً');
  const token = crypto.randomBytes(24).toString('hex');
  db.prepare("INSERT INTO app_sessions (token, kind, employee_id, device_id, last_seen) VALUES (?, 'tailor', ?, ?, datetime('now'))")
    .run(token, emp.id, emp.app_device_id || null);
  return {
    token,
    employeeId: emp.id,
    name: emp.name,
    code: emp.app_code || '',
    deviceLocked: !!emp.app_device_id,
    deviceLabel: emp.app_device_label || ''
  };
}

// Claim a personal QR login token from a phone and bind the phone's device_id.
function claimTailorQr(db, token, deviceId, deviceLabel) {
  const cleanTok = String(token || '').trim();
  const cleanDev = String(deviceId || '').trim().slice(0, 120);
  const cleanLbl = String(deviceLabel || '').trim().slice(0, 120);
  if (!cleanTok) return { error: 'رابط الدخول غير صالح' };
  const row = db.prepare(`SELECT e.id, e.name, e.app_device_id, e.app_access, e.is_active
    FROM app_sessions s JOIN employees e ON e.id = s.employee_id
    WHERE s.token = ? AND s.kind = 'tailor'`).get(cleanTok);
  if (!row || !row.app_access || row.is_active === 0) {
    return { error: 'الرابط غير صالح أو تم إيقاف حسابك — تواصل مع صاحب المحل' };
  }
  if (row.app_device_id && cleanDev && row.app_device_id !== cleanDev) {
    return { locked: true, error: 'هذا الحساب مربوط بموبايل آخر — اطلب من صاحب المحل فك ربط الموبايل أولاً' };
  }
  if (!row.app_device_id && cleanDev) {
    db.prepare('UPDATE employees SET app_device_id = ?, app_device_label = ? WHERE id = ?')
      .run(cleanDev, cleanLbl || 'موبايل الصنايعي', row.id);
    db.prepare('UPDATE app_sessions SET device_id = ? WHERE token = ?').run(cleanDev, cleanTok);
  }
  db.prepare("UPDATE employees SET app_last_login = datetime('now') WHERE id = ?").run(row.id);
  db.prepare("UPDATE app_sessions SET last_seen = datetime('now') WHERE token = ?").run(cleanTok);
  return { token: cleanTok, employee: { id: row.id, name: row.name }, deviceLocked: !!(row.app_device_id || cleanDev) };
}

function tailorLogin(db, code, pin, deviceId, deviceLabel) {
  const normDigits = s => String(s || '')
    .replace(/[٠-٩]/g, d => '0123456789'['٠١٢٣٤٥٦٧٨٩'.indexOf(d)])
    .replace(/[۰-۹]/g, d => '0123456789'['۰۱۲۳۴۵۶۷۸۹'.indexOf(d)]);
  const cleanCode = normDigits(code).trim().toUpperCase();
  const cleanPin = normDigits(pin).trim();
  const cleanDev = String(deviceId || '').trim().slice(0, 120);
  const cleanLbl = String(deviceLabel || '').trim().slice(0, 120);
  if (!cleanCode || !cleanPin) return null;
  let e = db.prepare('SELECT id, name, app_pin_hash, app_access, is_active, app_device_id FROM employees WHERE UPPER(app_code) = ?').get(cleanCode);
  if (!e && /^\d+$/.test(cleanCode)) {
    e = db.prepare('SELECT id, name, app_pin_hash, app_access, is_active, app_device_id FROM employees WHERE UPPER(app_code) = ?').get('T' + cleanCode);
  }
  if (!e || !e.app_access || e.is_active === 0 || !e.app_pin_hash || !bcrypt.compareSync(cleanPin, e.app_pin_hash)) return null;
  if (e.app_device_id && cleanDev && e.app_device_id !== cleanDev) {
    return { locked: true, error: 'هذا الحساب مربوط بموبايل آخر — اطلب من صاحب المحل فك ربط الموبايل أولاً' };
  }
  if (!e.app_device_id && cleanDev) {
    db.prepare('UPDATE employees SET app_device_id = ?, app_device_label = ? WHERE id = ?')
      .run(cleanDev, cleanLbl || 'موبايل الصنايعي', e.id);
  }
  const token = crypto.randomBytes(24).toString('hex');
  db.prepare("INSERT INTO app_sessions (token, kind, employee_id, device_id, last_seen) VALUES (?, 'tailor', ?, ?, datetime('now'))")
    .run(token, e.id, cleanDev || e.app_device_id || null);
  db.prepare("UPDATE employees SET app_last_login = datetime('now') WHERE id = ?").run(e.id);
  return { token, employee: { id: e.id, name: e.name } };
}

// Checked on EVERY request, so deleting/disabling a tailor or switching phones locks them out at once.
function tailorFromToken(db, token, deviceId) {
  const e = db.prepare(`SELECT e.id, e.name, e.app_device_id FROM app_sessions s JOIN employees e ON e.id = s.employee_id
    WHERE s.token = ? AND s.kind='tailor' AND e.app_access = 1 AND e.is_active != 0`).get(token || '');
  if (!e) return null;
  const cleanDev = String(deviceId || '').trim();
  if (e.app_device_id && cleanDev && e.app_device_id !== cleanDev) return null;
  db.prepare("UPDATE app_sessions SET last_seen = datetime('now') WHERE token = ?").run(token);
  return { id: e.id, name: e.name };
}

// ─── QR order flow ─────────────────────────────────────────────────────────
// Gives a QR to every invoice that has none. Runs on install and again as its
// own migration, so shops that already have years of invoices get codes too.
function backfillQrTokens(db) {
  const missing = db.prepare("SELECT id FROM invoices WHERE qr_token IS NULL OR qr_token = ''").all();
  const set = db.prepare('UPDATE invoices SET qr_token = ? WHERE id = ?');
  for (const row of missing) set.run(crypto.randomBytes(9).toString('base64url'), row.id);
  return missing.length;
}
function ensureQrToken(db, invoiceId) {
  const r = db.prepare('SELECT qr_token FROM invoices WHERE id = ?').get(invoiceId);
  if (r && r.qr_token) return r.qr_token;
  // A unique index guards the column; retry in the (very unlikely) event of a clash.
  for (let i = 0; i < 5; i++) {
    const t = crypto.randomBytes(9).toString('base64url');
    try { db.prepare('UPDATE invoices SET qr_token = ? WHERE id = ?').run(t, invoiceId); return t; }
    catch (e) { if (!/UNIQUE/i.test(e.message)) throw e; }
  }
  throw new Error('تعذر توليد كود QR');
}

// Scan: the three rungs of one order. The label is printed when the order is
// received, the first scan puts it on the machine, the second makes it wait for
// the customer, and a third scan changes nothing.
const RECEIVED_STATUS = 'استلام الطلب';
const IN_PROGRESS_STATUS = 'تحت الشغل';
const READY_STATUS = 'في انتظار الاستلام';
const DELIVERED_STATUS = 'تم التسليم';

// A piece is out of the workshop when it waits for the customer, whatever word
// the shop used for it. Kept loose on purpose: «جاهز للاستلام» is what older
// invoices carry, and a third scan must not restart the clock on them.
function isWaitingForPickup(status) {
  const s = String(status || '').trim();
  return s === READY_STATUS || /جاهز/.test(s) || /انتظار الاستلام/.test(s);
}
function isFinished(status) {
  const s = String(status || '').trim();
  return s === DELIVERED_STATUS || /تسليم|مرتجع|ملغ/.test(s);
}

function scanInvoice(db, qrToken, opts = {}) {
  const inv = db.prepare(`SELECT i.id, i.invoice_number, i.status, i.customer_id, i.work_started_at, i.ready_at,
      c.name AS customer_name, c.phone AS customer_phone, e.name AS tailor_name
    FROM invoices i LEFT JOIN customers c ON c.id=i.customer_id
    LEFT JOIN employees e ON e.id=i.tailor_id WHERE i.qr_token = ?`).get(qrToken || '');
  if (!inv) return null;
  const status = String(inv.status || '').trim();
  const tailorId = opts.tailorId ? Number(opts.tailorId) : null;

  // Already out of his hands: waiting for the customer, handed over, returned or
  // cancelled. Nothing to do, and nothing to tell the customer a second time.
  if (isWaitingForPickup(status) || isFinished(status)) {
    return { ...inv, action: 'none', alreadyReady: true, status };
  }

  // First scan: the piece is on the machine now. It leaves «استلام الطلب» and
  // becomes work in progress, and the customer is told nothing yet.
  if (!inv.work_started_at) {
    db.prepare("UPDATE invoices SET status = ?, work_started_at = datetime('now'), work_started_by = ? WHERE id = ?")
      .run(IN_PROGRESS_STATUS, tailorId, inv.id);
    try { require('./sync-cloud').markWorkIfNeeded(db, inv.id, IN_PROGRESS_STATUS); } catch (e) {}
    return { ...inv, action: 'started', status: IN_PROGRESS_STATUS, work_started_by: tailorId };
  }

  // Second scan: finished on the machine, waiting for the customer to collect.
  db.prepare("UPDATE invoices SET status=?, ready_at=datetime('now') WHERE id=?").run(READY_STATUS, inv.id);
  try { require('./sync-cloud').markReadyIfNeeded(db, inv.id, READY_STATUS); } catch (e) {}
  return { ...inv, action: 'ready', status: READY_STATUS };
}

// رجوع خطوة: undoes the last scan for this invoice. A ready invoice goes back
// to the workshop; a started invoice loses its start stamp. The customer's
// notification is never recalled (it is already on their phone) and is never
// sent twice, so re-scanning after an undo stays quiet.
function undoScan(db, invoiceId) {
  const inv = db.prepare('SELECT id, invoice_number, status, work_started_at FROM invoices WHERE id = ?').get(Number(invoiceId));
  if (!inv) return null;
  const status = String(inv.status || '').trim();
  if (isFinished(status)) return { ...inv, action: 'locked', status };
  if (isWaitingForPickup(status)) {
    db.prepare('UPDATE invoices SET status = ?, ready_at = NULL WHERE id = ?').run(IN_PROGRESS_STATUS, inv.id);
    return { ...inv, action: 'undone-ready', status: IN_PROGRESS_STATUS };
  }
  if (inv.work_started_at) {
    // work_at is the field the customer app dates the stage with, so it has to
    // go back with the start stamp: a re-scan must show the new moment, not the
    // one that was undone.
    db.prepare('UPDATE invoices SET work_started_at = NULL, work_started_by = NULL, work_at = NULL WHERE id = ?').run(inv.id);
    return { ...inv, action: 'undone-start', status };
  }
  return { ...inv, action: 'nothing', status };
}

// ─── Craftsman invoices (no prices; owner prices them) ────────────────────
function createCraftsmanInvoice(db, tailorId, customerId, items, notes, opts = {}) {
  // The craftsman does not create customers and does not type a customer
  // number: the shop attaches the customer when it prices the invoice.
  if (customerId === undefined) customerId = null;
  if (!Array.isArray(items) || !items.length) throw new Error('أضف صنفا واحدا على الأقل');
  const pickupAt = (opts && opts.pickup_at) ? String(opts.pickup_at).trim() : null;
  const expressPct = (opts && Number(opts.express_percent) > 0) ? Number(opts.express_percent) : 0;
  return db.transaction(() => {
    const n = db.prepare("SELECT COUNT(*) c FROM invoices").get().c + 1;
    const num = 'ART-' + new Date().getFullYear() + '-' + String(n).padStart(4, '0') + '-' + crypto.randomInt(100, 999);
    const r = db.prepare(`INSERT INTO invoices (invoice_number, customer_id, tailor_id, invoice_date, payment_method,
      treasury_type, subtotal, net_total, amount_paid, remaining, notes, pickup_at, express_percent, is_held, source, needs_pricing, status)
      VALUES (?,?,?,date('now','localtime'),'نقدي','الخزينة',0,0,0,0,?,?,?,1,'craftsman',1,?)`).run(num, customerId, tailorId, notes || null, pickupAt, expressPct, RECEIVED_STATUS);
    const st = db.prepare(`INSERT INTO invoice_items (invoice_id, service_id, category_name, service_name, sell_price, quantity, item_discount, total)
      VALUES (?,?,?,?,0,?,0,0)`);
    for (const it of items) st.run(r.lastInsertRowid, it.service_id || null, it.category_name || '', String(it.service_name || '').slice(0, 120), Math.max(1, Number(it.quantity) || 1));
    ensureQrToken(db, r.lastInsertRowid);
    return { invoiceId: Number(r.lastInsertRowid), invoiceNumber: num };
  })();
}

// Owner prices a craftsman invoice: becomes a normal held invoice.
function priceCraftsmanInvoice(db, invoiceId, prices, customerId) {
  return db.transaction(() => {
    const inv = db.prepare('SELECT id, needs_pricing, customer_id FROM invoices WHERE id = ?').get(invoiceId);
    if (!inv || !inv.needs_pricing) throw new Error('الفاتورة غير موجودة أو مسعرة بالفعل');
    // An invoice may be priced with nobody named on it: the shop takes work from
    // people who are not in the customer list. The customer is attached only if
    // the shop actually names one.
    if (!inv.customer_id) {
      const cid = Number(customerId) || 0;
      if (cid && db.prepare('SELECT 1 FROM customers WHERE id = ?').get(cid)) {
        db.prepare('UPDATE invoices SET customer_id = ? WHERE id = ?').run(cid, invoiceId);
      }
    }
    const items = db.prepare('SELECT id, quantity FROM invoice_items WHERE invoice_id = ?').all(invoiceId);
    let sub = 0;
    for (const it of items) {
      const price = Number(prices[it.id]);
      if (!(price >= 0) || prices[it.id] === undefined) throw new Error('أدخل سعر كل الأصناف');
      const total = price * it.quantity; sub += total;
      db.prepare('UPDATE invoice_items SET sell_price=?, total=? WHERE id=?').run(price, total, it.id);
    }
    db.prepare('UPDATE invoices SET subtotal=?, net_total=?, remaining=?, needs_pricing=0 WHERE id=?').run(sub, sub, sub, invoiceId);
    return { subtotal: sub };
  })();
}

// ─── Customer app ──────────────────────────────────────────────────────────
function customerSignup(db, name, phone, password) {
  phone = String(phone || '').replace(/\D/g, '');
  if (phone.length < 10 || String(password || '').length < 4) throw new Error('بيانات غير صالحة');
  return db.transaction(() => {
    if (db.prepare('SELECT 1 FROM customer_accounts WHERE phone=?').get(phone)) throw new Error('الرقم مسجل بالفعل');
    // نفس الرقم مكتوب بأي طريقة هو نفس العميل: «+٢٠١٠…» في المحل و«٠١٠…» في
    // التطبيق كانوا بيعملوا عميل تاني بدل ما يتربط بالصف الموجود.
    const norm = (v) => {
      let d = String(v == null ? '' : v).replace(/[^\d]/g, '');
      if (!d) return '';
      if (d.startsWith('0020')) d = '0' + d.slice(4);
      else if (d.startsWith('20') && d.length >= 12) d = '0' + d.slice(2);
      if (d.length === 10 && d.charAt(0) === '1') d = '0' + d;
      return d;
    };
    const want = norm(phone);
    let c = db.prepare('SELECT id FROM customers WHERE phone = ?').get(phone);
    if (!c) {
      const hit = db.prepare("SELECT id, phone FROM customers WHERE ifnull(phone,'') != ''").all().find((r) => norm(r.phone) === want);
      if (hit) c = { id: hit.id };
    }
    if (!c) c = { id: db.prepare('INSERT INTO customers (name, phone) VALUES (?,?)').run(name || phone, phone).lastInsertRowid };
    db.prepare('INSERT INTO customer_accounts (customer_id, phone, pass_hash) VALUES (?,?,?)').run(c.id, phone, bcrypt.hashSync(String(password), 10));
    return customerSession(db, c.id);
  })();
}
function customerSession(db, customerId) {
  const token = crypto.randomBytes(24).toString('hex');
  db.prepare("INSERT INTO app_sessions (token, kind, customer_id, last_seen) VALUES (?, 'customer', ?, datetime('now'))").run(token, Number(customerId));
  return { token, customer_id: Number(customerId) };
}
function customerLogin(db, phone, password) {
  phone = String(phone || '').replace(/\D/g, '');
  const a = db.prepare('SELECT customer_id, pass_hash FROM customer_accounts WHERE phone=?').get(phone);
  if (!a || !bcrypt.compareSync(String(password || ''), a.pass_hash)) return null;
  return customerSession(db, a.customer_id);
}
function customerFromToken(db, token) {
  return db.prepare(`SELECT c.id, c.name, c.phone, c.points_balance FROM app_sessions s JOIN customers c ON c.id=s.customer_id
    WHERE s.token=? AND s.kind='customer'`).get(token || '') || null;
}
// Tailor scan: only after the verified match does "notify" push the message to the customer.
// Safe to call after scanInvoice (which already writes the in-app notification):
// the notification is written once per order and the chat line once per body,
// so a scan can never stack a second copy on the customer's phone.
// The first scan is the moment work starts, and the customer hears that too.
// One row per invoice, so a repeated scan of the same stage stays quiet.
function cairoClock(isoish) {
  // The shop writes UTC; the customer reads Cairo. One formatter, so the message
  // and the timeline can never disagree about the moment.
  try {
    const raw = String(isoish || '').trim();
    if (!raw) return '';
    const iso = /[Zz]|[+-]\d{2}:?\d{2}$/.test(raw) ? raw : raw.replace(' ', 'T') + 'Z';
    const d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Cairo', hour: '2-digit', minute: '2-digit', hour12: false }).format(d).split(':');
    const h24 = Number(parts[0]), mi = parts[1];
    const h12 = h24 % 12 || 12;
    return `${h12}:${mi} ${h24 >= 12 ? 'م' : 'ص'}`;
  } catch (e) { return ''; }
}

function notifyStarted(db, invoiceId) {
  const inv = db.prepare('SELECT id, invoice_number, customer_id, work_started_at, work_at FROM invoices WHERE id=?').get(invoiceId);
  if (!inv || !inv.customer_id) return null;
  const at = cairoClock(inv.work_started_at || inv.work_at);
  const body = at
    ? `طلبك رقم ${inv.invoice_number} بدأنا الشغل عليه الساعة ${at}`
    : `طلبك رقم ${inv.invoice_number} بدأنا الشغل عليه`;
  const seen = db.prepare("SELECT id FROM customer_notifications WHERE invoice_id=? AND title='بدأنا الشغل'").get(inv.id);
  if (!seen) {
    db.prepare('INSERT INTO customer_notifications (customer_id, invoice_id, title, body) VALUES (?,?,?,?)').run(inv.customer_id, inv.id, 'بدأنا الشغل', body);
  }
  const chatted = db.prepare('SELECT id FROM app_chat WHERE customer_id=? AND body=? LIMIT 1').get(inv.customer_id, body);
  if (!chatted) db.prepare('INSERT INTO app_chat (customer_id, from_shop, body) VALUES (?,1,?)').run(inv.customer_id, body);
  return { customer_id: inv.customer_id, body };
}

function notifyReady(db, invoiceId) {
  const inv = db.prepare('SELECT id, invoice_number, customer_id FROM invoices WHERE id=?').get(invoiceId);
  if (!inv || !inv.customer_id) return null;
  const body = `طلبك رقم ${inv.invoice_number} جاهز للاستلام`;
  const seen = db.prepare("SELECT id FROM customer_notifications WHERE invoice_id=? AND title='طلبك جاهز'").get(inv.id);
  if (!seen) {
    db.prepare('INSERT INTO customer_notifications (customer_id, invoice_id, title, body) VALUES (?,?,?,?)').run(inv.customer_id, inv.id, 'طلبك جاهز', body);
  }
  const chatted = db.prepare('SELECT id FROM app_chat WHERE customer_id=? AND body=? LIMIT 1').get(inv.customer_id, body);
  if (!chatted) db.prepare('INSERT INTO app_chat (customer_id, from_shop, body) VALUES (?,1,?)').run(inv.customer_id, body);
  return { customer_id: inv.customer_id, body };
}

module.exports = { loyaltyCutoff, isLoyaltyExcluded,
  createCraftsmanInvoice, priceCraftsmanInvoice, customerSignup, customerLogin, customerFromToken, notifyReady,
  migrate, getLoyaltySettings, pointsForAmount, applyInvoiceLoyalty, addLedger, ladderFor,
  allowedDiscount, levelFor, expirePoints, LOYALTY_LEVELS,
  grantTailorAccess, revokeTailorAccess, unlockTailorDevice, createTailorQrToken, claimTailorQr,
  tailorLogin, tailorFromToken, backfillQrTokens,
  ensureQrToken, scanInvoice, undoScan, notifyStarted, READY_STATUS, IN_PROGRESS_STATUS, RECEIVED_STATUS
};
