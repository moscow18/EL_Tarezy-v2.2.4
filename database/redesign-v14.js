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
  runSafe("CREATE UNIQUE INDEX IF NOT EXISTS idx_emp_app_code ON employees(app_code)");

  // Invoice QR + workflow timestamps + loyalty.
  runSafe("ALTER TABLE invoices ADD COLUMN qr_token TEXT");
  runSafe("ALTER TABLE invoices ADD COLUMN is_held INTEGER DEFAULT 0");
  runSafe("ALTER TABLE invoices ADD COLUMN ready_at TEXT");
  runSafe("ALTER TABLE invoices ADD COLUMN delivered_at TEXT");
  runSafe("ALTER TABLE invoices ADD COLUMN points_earned INTEGER DEFAULT 0");
  runSafe("ALTER TABLE invoices ADD COLUMN points_redeemed INTEGER DEFAULT 0");
  runSafe("ALTER TABLE invoices ADD COLUMN loyalty_discount REAL DEFAULT 0");
  runSafe("CREATE UNIQUE INDEX IF NOT EXISTS idx_invoices_qr ON invoices(qr_token)");

  runSafe("ALTER TABLE customers ADD COLUMN points_balance INTEGER DEFAULT 0");

  db.exec(`
    CREATE TABLE IF NOT EXISTS app_sessions (
      token TEXT PRIMARY KEY,
      kind TEXT NOT NULL,                 -- 'tailor' | 'customer'
      employee_id INTEGER REFERENCES employees(id) ON DELETE CASCADE,
      customer_id INTEGER REFERENCES customers(id) ON DELETE CASCADE,
      created_at TEXT DEFAULT (datetime('now')),
      last_seen TEXT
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
    INSERT OR IGNORE INTO loyalty_tiers (points_required, discount_percent) VALUES (500, 10), (1000, 20);
  `);
  // Existing tailors keep working in the app only after an admin enables them.
}

// ─── Loyalty ───────────────────────────────────────────────────────────────
function getLoyaltySettings(db) {
  return {
    ...db.prepare('SELECT enabled, egp_per_point FROM loyalty_settings WHERE id = 1').get(),
    tiers: db.prepare('SELECT id, points_required, discount_percent FROM loyalty_tiers ORDER BY points_required').all()
  };
}

function pointsForAmount(db, amount) {
  const s = getLoyaltySettings(db);
  if (!s.enabled || !(s.egp_per_point > 0)) return 0;
  return Math.floor(Math.max(0, amount) / s.egp_per_point);
}

// Redeem a tier: returns discount percent for the chosen tier (points_required), validating balance.
function tierFor(db, customerId, pointsRequired) {
  const tier = db.prepare('SELECT * FROM loyalty_tiers WHERE points_required = ?').get(pointsRequired);
  if (!tier) throw new Error('شريحة النقاط غير موجودة');
  const c = db.prepare('SELECT points_balance FROM customers WHERE id = ?').get(customerId);
  if (!c || (c.points_balance || 0) < tier.points_required) throw new Error('رصيد النقاط غير كاف');
  return tier;
}

function addLedger(db, customerId, invoiceId, kind, points, note) {
  db.prepare('INSERT INTO loyalty_ledger (customer_id, invoice_id, kind, points, note) VALUES (?,?,?,?,?)')
    .run(customerId, invoiceId || null, kind, points, note || null);
  db.prepare('UPDATE customers SET points_balance = COALESCE(points_balance,0) + ? WHERE id = ?').run(points, customerId);
}

// Called inside the saveInvoice transaction after the invoice row exists.
function applyInvoiceLoyalty(db, invoiceId, customerId, netTotal, redeemTier) {
  if (!customerId) return { earned: 0, redeemed: 0 };
  let redeemed = 0;
  if (redeemTier) {
    const tier = tierFor(db, customerId, Number(redeemTier));
    redeemed = tier.points_required;
    addLedger(db, customerId, invoiceId, 'redeem', -redeemed, `خصم ${tier.discount_percent}%`);
  }
  const earned = pointsForAmount(db, netTotal);
  if (earned > 0) addLedger(db, customerId, invoiceId, 'earn', earned, 'نقاط فاتورة');
  db.prepare('UPDATE invoices SET points_earned=?, points_redeemed=? WHERE id=?').run(earned, redeemed, invoiceId);
  return { earned, redeemed };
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

function tailorLogin(db, code, pin) {
  const e = db.prepare('SELECT id, name, app_pin_hash, app_access, is_active FROM employees WHERE app_code = ?').get(code);
  if (!e || !e.app_access || e.is_active === 0 || !e.app_pin_hash || !bcrypt.compareSync(String(pin), e.app_pin_hash)) return null;
  const token = crypto.randomBytes(24).toString('hex');
  db.prepare("INSERT INTO app_sessions (token, kind, employee_id, last_seen) VALUES (?, 'tailor', ?, datetime('now'))").run(token, e.id);
  db.prepare("UPDATE employees SET app_last_login = datetime('now') WHERE id = ?").run(e.id);
  return { token, employee: { id: e.id, name: e.name } };
}

// Checked on EVERY request, so deleting/disabling a tailor locks them out at once.
function tailorFromToken(db, token) {
  const e = db.prepare(`SELECT e.id, e.name FROM app_sessions s JOIN employees e ON e.id = s.employee_id
    WHERE s.token = ? AND s.kind='tailor' AND e.app_access = 1 AND e.is_active != 0`).get(token || '');
  if (e) db.prepare("UPDATE app_sessions SET last_seen = datetime('now') WHERE token = ?").run(token);
  return e || null;
}

// ─── QR order flow ─────────────────────────────────────────────────────────
function ensureQrToken(db, invoiceId) {
  const r = db.prepare('SELECT qr_token FROM invoices WHERE id = ?').get(invoiceId);
  if (r && r.qr_token) return r.qr_token;
  const t = crypto.randomBytes(9).toString('base64url');
  db.prepare('UPDATE invoices SET qr_token = ? WHERE id = ?').run(t, invoiceId);
  return t;
}

// Scan: moves the order to "waiting for pickup". Returns invoice + customer to notify, or null.
const READY_STATUS = 'جاهز للاستلام';
function scanInvoice(db, qrToken) {
  const inv = db.prepare(`SELECT i.id, i.invoice_number, i.status, i.customer_id, c.name AS customer_name, c.phone AS customer_phone,
      e.name AS tailor_name FROM invoices i LEFT JOIN customers c ON c.id=i.customer_id
      LEFT JOIN employees e ON e.id=i.tailor_id WHERE i.qr_token = ?`).get(qrToken || '');
  if (!inv) return null;
  const already = inv.status === READY_STATUS;
  if (!already) db.prepare("UPDATE invoices SET status=?, ready_at=datetime('now') WHERE id=?").run(READY_STATUS, inv.id);
  return { ...inv, status: READY_STATUS, alreadyReady: already };
}

module.exports = {
  migrate, getLoyaltySettings, pointsForAmount, applyInvoiceLoyalty, addLedger,
  grantTailorAccess, revokeTailorAccess, tailorLogin, tailorFromToken,
  ensureQrToken, scanInvoice, READY_STATUS
};
