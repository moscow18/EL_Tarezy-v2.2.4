'use strict';

const path = require('path');
const fs = require('fs');
const bcrypt = require('bcryptjs');
const roles = require('./roles');

let db = null;
let appRef = null;

// ─── Current session state (per-process) ──────────────────────────────────────
let currentSession = {
  userId: null,
  employeeId: null,
  username: null,
  role: null,
  shiftId: null,
  loginSessionId: null
};

// The shop's own cashier switches live in company_settings and can change while
// somebody is logged in, so the capability list is computed on demand rather
// than frozen at login.
function currentCaps() {
  let settings = null;
  try { settings = db.prepare('SELECT * FROM company_settings WHERE id = 1').get() || null; } catch (e) { settings = null; }
  return roles.capsFor(currentSession.role, settings);
}

function currentCapabilitySet() {
  const caps = currentCaps();
  return caps[0] === '*' ? { all: true, list: [] } : { all: false, list: caps };
}

function can(cap) {
  if (!currentSession.userId) return false;
  const caps = currentCaps();
  return caps[0] === '*' || caps.indexOf(cap) >= 0;
}

// ─── Payroll is a column-level secret, not a screen ─────────────────────────
// A manager runs the day and sees the people; what each one is paid belongs to
// the owner. That has to hold for every read, including a plain SELECT * that
// the window wrote itself, so it is enforced here rather than in a screen.
const PAY_COLUMN_RE = /(monthly_salary|gross_salary|net_salary)/i;
const PAY_TABLE_RE = /\bsalary_payments\b/i;

function sqlTouchesPayroll(sql) {
  const t = String(sql || '');
  return PAY_TABLE_RE.test(t) || PAY_COLUMN_RE.test(t);
}

function maySeePay() {
  return can('finance.salaries');
}

function stripPayColumns(row) {
  if (!row || typeof row !== 'object') return row;
  for (const k of Object.keys(row)) {
    if (PAY_COLUMN_RE.test(k)) delete row[k];
  }
  return row;
}

// An audit row keeps the numbers it recorded, so it has to be redacted too:
// a manager may read the log, but not what a salary payment put in it. The pay
// components count as pay: net, gross, advances, deductions, incentives and the
// cash that was handed over.
const AUDIT_PAY_KEY_RE = /(monthly_salary|gross_salary|net_salary|total_advances|deductions|incentives|cash_amount|vodafone_amount|instapay_amount)/i;

function stripPayFromAuditRow(row) {
  if (!row || typeof row !== 'object') return row;
  for (const k of ['old_value', 'new_value']) {
    const raw = row[k];
    if (typeof raw !== 'string' || !raw) continue;
    let parsed;
    try { parsed = JSON.parse(raw); } catch (e) { continue; }
    const clean = (v) => {
      if (Array.isArray(v)) return v.map(clean);
      if (!v || typeof v !== 'object') return v;
      const out = {};
      for (const key of Object.keys(v)) {
        if (AUDIT_PAY_KEY_RE.test(key)) continue;
        out[key] = clean(v[key]);
      }
      return out;
    };
    row[k] = JSON.stringify(clean(parsed));
  }
  return row;
}

function stripPayFromRows(rows) {
  if (Array.isArray(rows)) return rows.map(stripPayColumns);
  return stripPayColumns(rows);
}

function requirePerm(cap) {
  if (!currentSession.userId) {
    throw new Error('ACCESS_DENIED: لازم تسجل دخول الأول');
  }
  if (!can(cap)) {
    throw new Error('ACCESS_DENIED: مش مسموح لك بـ' + ' ' + roles.capLabel(cap));
  }
}

function getDb(app) {
  if (db) return db;
  appRef = app;

  const Database = require('better-sqlite3');
  const userDataPath = app.getPath('userData');
  const dbPath = path.join(userDataPath, 'el-tarzy.db');

  db = new Database(dbPath, { verbose: null });
  
  // ─── Core & High-Performance Pragmas ───
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('synchronous = NORMAL');     // Faster writes in WAL mode
  db.pragma('cache_size = -64000');      // 64MB Cache (negative = KB)
  db.pragma('temp_store = MEMORY');      // Use memory for temporary tables
  db.pragma('mmap_size = 300000000');    // Memory-mapped I/O (~300MB)

  initSchema();     // أولاً: أنشئ الجداول لو مش موجودة
  migrateSchema();  // ثانياً: طبّق الـ migrations (ALTER TABLE وغيرها)
  runSeed();

  // استعادة الشيفت المفتوح تلقائياً في الجلسة الحالية عند إعادة تشغيل البرنامج
  try {
    const activeShift = db.prepare("SELECT id FROM shifts WHERE status = 'مفتوح' ORDER BY id DESC LIMIT 1").get();
    if (activeShift) {
      currentSession.shiftId = activeShift.id;
      console.log(`[Shift] Restored active shift ID: ${activeShift.id}`);
    }
  } catch (e) {
    console.error('[Shift] Failed to restore active shift ID:', e);
  }

  return db;
}

function getDbPath() {
  if (!appRef) return null;
  return path.join(appRef.getPath('userData'), 'el-tarzy.db');
}

// ─── External Backup Path (حفظ مسار النسخ الخارجية) ─────────────────────────
function getExternalBackupSettingsPath() {
  if (!appRef) return null;
  return path.join(appRef.getPath('userData'), 'external-backup.json');
}

function getExternalBackupPath() {
  try {
    const p = getExternalBackupSettingsPath();
    if (!p || !fs.existsSync(p)) return null;
    const data = JSON.parse(fs.readFileSync(p, 'utf8'));
    return data.externalBackupDir || null;
  } catch {
    return null;
  }
}

function setExternalBackupPath(dir) {
  try {
    const p = getExternalBackupSettingsPath();
    if (!p) return { success: false, error: 'لم يتم تهيئة التطبيق' };
    fs.writeFileSync(p, JSON.stringify({ externalBackupDir: dir }), 'utf8');
    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

function migrateSchema() {
  db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY)');
  const row = db.prepare('SELECT MAX(version) as v FROM schema_migrations').get();
  let currentVersion = row ? (row.v || 0) : 0;

  const runSafe = (sql) => {
    try { db.exec(sql); } catch (e) { /* ignore if already applied */ }
  };

  // Before any migration runs: a migration block that touches a column added to
  // it later would throw on a database that already recorded its version (that
  // is how "table invoices has no column named pickup_at" reached the shop).
  // Additive only, and a no-op once the columns are there.
  try {
    require('./ensure-columns').ensureColumns(db, (m) => console.log('[DB] ' + m));
  } catch (e) { console.error('[DB] ensureColumns failed:', e.message); }
  // The Vodafone Cash destination is the shop's own setting and nothing else.
  // It used to be auto-filled here with a fixed number and holder name whenever
  // it was empty, which meant a shop that never set one still sent customers to
  // a number it does not own. Left empty, the customer app shows no wallet step
  // at all (see customer-app/app.js) instead of a destination nobody chose.

  const migrations = [
    {
      version: 1,
      run: () => {
        runSafe("ALTER TABLE shifts ADD COLUMN status TEXT DEFAULT 'مفتوح'");
        runSafe("ALTER TABLE shifts ADD COLUMN user_id INTEGER REFERENCES users(id)");
        runSafe("ALTER TABLE shifts ADD COLUMN opening_cash REAL DEFAULT 0");
        runSafe("ALTER TABLE shifts ADD COLUMN expected_cash REAL");
        runSafe("ALTER TABLE shifts ADD COLUMN actual_cash_counted REAL");
        runSafe("ALTER TABLE shifts ADD COLUMN cash_difference REAL");
        runSafe("ALTER TABLE shifts ADD COLUMN vodafone_cash_expected REAL DEFAULT 0");
        runSafe("ALTER TABLE shifts ADD COLUMN vodafone_cash_actual REAL DEFAULT 0");
        runSafe("ALTER TABLE shifts ADD COLUMN total_returns REAL DEFAULT 0");
        runSafe("ALTER TABLE shifts ADD COLUMN invoice_count INTEGER DEFAULT 0");
        runSafe("ALTER TABLE shifts ADD COLUMN closed_by_user_id INTEGER REFERENCES users(id)");
      }
    },
    {
      version: 2,
      run: () => {
        runSafe("ALTER TABLE employees ADD COLUMN commission_percent REAL DEFAULT 0");
        runSafe("ALTER TABLE employees ADD COLUMN salary_type TEXT DEFAULT 'ثابت'");
        runSafe("ALTER TABLE employees ADD COLUMN monthly_leave_days INTEGER DEFAULT 2");
      }
    },
    {
      version: 3,
      run: () => {
        runSafe("ALTER TABLE company_settings ADD COLUMN receipt_notes TEXT");
        runSafe("ALTER TABLE company_settings ADD COLUMN show_tailor_name INTEGER DEFAULT 1");
        runSafe("ALTER TABLE company_settings ADD COLUMN show_customer_phone INTEGER DEFAULT 1");
        runSafe("ALTER TABLE company_settings ADD COLUMN logo_path TEXT");
        // Where the customer sends an express payment. Empty until the shop
        // fills it in: nothing in the customer app ever hard-codes it.
        runSafe("ALTER TABLE company_settings ADD COLUMN instapay_ipa TEXT DEFAULT ''");
        runSafe("ALTER TABLE company_settings ADD COLUMN wallet_number TEXT DEFAULT ''");
        // The roll in the printer. 80 is the wide paper; 58 is the narrow one.
        // His printer cut the right edge of every line off an 80mm page, so the
        // width is his to pick and everything printed follows it.
        runSafe("ALTER TABLE company_settings ADD COLUMN paper_width_mm INTEGER DEFAULT 82");
        // The width the slip is actually drawn at. An 80mm roll prints about
        // 72mm, so drawing 78mm lost the right edge of every line. 0 means the
        // app picks the safe width for the chosen roll.
        runSafe("ALTER TABLE company_settings ADD COLUMN print_width_mm INTEGER DEFAULT 0");
        runSafe("ALTER TABLE company_settings ADD COLUMN prevent_cashier_price_edit INTEGER DEFAULT 0");
      }
    },
    {
      version: 4,
      run: () => {
        runSafe("ALTER TABLE company_settings ADD COLUMN cashier_hide_reports INTEGER DEFAULT 0");
        runSafe("ALTER TABLE company_settings ADD COLUMN cashier_hide_hr INTEGER DEFAULT 0");
        runSafe("ALTER TABLE company_settings ADD COLUMN cashier_prevent_returns INTEGER DEFAULT 0");
        runSafe("ALTER TABLE company_settings ADD COLUMN cashier_hide_finance INTEGER DEFAULT 0");
        runSafe("ALTER TABLE company_settings ADD COLUMN cashier_prevent_discount INTEGER DEFAULT 0");
        runSafe("ALTER TABLE company_settings ADD COLUMN cashier_prevent_settings INTEGER DEFAULT 0");
      }
    },
    {
      version: 5,
      run: () => {
        runSafe("ALTER TABLE company_settings ADD COLUMN wa_phone1 TEXT DEFAULT ''");
        runSafe("ALTER TABLE company_settings ADD COLUMN wa_phone2 TEXT DEFAULT ''");
        runSafe("ALTER TABLE company_settings ADD COLUMN wa_tpl_invoice_confirm TEXT DEFAULT ''");
        runSafe("ALTER TABLE company_settings ADD COLUMN wa_tpl_order_ready TEXT DEFAULT ''");
        runSafe("ALTER TABLE company_settings ADD COLUMN wa_tpl_delivered TEXT DEFAULT ''");
        runSafe("ALTER TABLE company_settings ADD COLUMN wa_tpl_full_payment TEXT DEFAULT ''");
        runSafe("ALTER TABLE company_settings ADD COLUMN wa_tpl_partial_payment TEXT DEFAULT ''");
      }
    },
    {
      version: 6,
      run: () => {
        runSafe("ALTER TABLE invoices ADD COLUMN tailor_id INTEGER REFERENCES employees(id)");
        runSafe("ALTER TABLE invoices ADD COLUMN status TEXT DEFAULT 'تحت الشغل'");
      }
    },
    {
      version: 7,
      run: () => {
        runSafe("ALTER TABLE returns ADD COLUMN shift_id INTEGER REFERENCES shifts(id)");
      }
    },
    {
      version: 8,
      run: () => {
        runSafe("DROP TABLE IF EXISTS shifts_old");
      }
    },
    {
      version: 9,
      run: () => {
        runSafe("UPDATE expenses SET payment_source = 'الخزينة' WHERE payment_source = 'خزينة'");
      }
    },
    {
      version: 10,
      run: () => {
        // High Performance Indexes
        runSafe("CREATE INDEX IF NOT EXISTS idx_invoices_customer_id ON invoices(customer_id)");
        runSafe("CREATE INDEX IF NOT EXISTS idx_invoices_shift_id ON invoices(shift_id)");
        runSafe("CREATE INDEX IF NOT EXISTS idx_invoices_employee_id ON invoices(employee_id)");
        runSafe("CREATE INDEX IF NOT EXISTS idx_invoice_items_invoice_id ON invoice_items(invoice_id)");
        runSafe("CREATE INDEX IF NOT EXISTS idx_returns_shift_id ON returns(shift_id)");
        runSafe("CREATE INDEX IF NOT EXISTS idx_return_items_return_id ON return_items(return_id)");
        runSafe("CREATE INDEX IF NOT EXISTS idx_expenses_shift_id ON expenses(shift_id)");
        runSafe("CREATE INDEX IF NOT EXISTS idx_attendance_shift_id ON attendance(shift_id)");
      }
    },
    {
      version: 11,
      run: () => {
        // جدول إعدادات مزوّد الواتساب — Multi-Provider Support
        runSafe(`
          CREATE TABLE IF NOT EXISTS whatsapp_settings (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            provider TEXT NOT NULL DEFAULT 'web_js',
            wa_phone_number_id TEXT,
            wa_access_token TEXT,
            wa_business_account_id TEXT,
            wa_api_version TEXT DEFAULT 'v20.0',
            web_session_client_id TEXT DEFAULT 'el-tarzy-whatsapp',
            web_session_path TEXT,
            is_active INTEGER DEFAULT 1,
            updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
          )
        `);

        // إدخال صف افتراضي بـ web_js للعملاء الحاليين (backward compatible)
        runSafe(`
          INSERT OR IGNORE INTO whatsapp_settings (id, provider, web_session_client_id)
          VALUES (1, 'web_js', 'el-tarzy-whatsapp')
        `);

        // جدول خريطة القوالب المنطقية → الأسماء الفعلية على Meta
        runSafe(`
          CREATE TABLE IF NOT EXISTS whatsapp_template_map (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            logical_key TEXT NOT NULL UNIQUE,
            actual_template_name TEXT NOT NULL,
            language_code TEXT DEFAULT 'ar'
          )
        `);
      }
    },
    {
      version: 12,
      run: () => {
        runSafe("ALTER TABLE company_settings ADD COLUMN admin_wa_phone TEXT DEFAULT ''");
      }
    },
    {
      version: 13,
      run: () => {
        runSafe("ALTER TABLE company_settings ADD COLUMN report_save_path TEXT DEFAULT ''");
      }
    },
    {
      version: 14,
      run: () => {
        runSafe("ALTER TABLE treasury ADD COLUMN shift_id INTEGER REFERENCES shifts(id)");
        runSafe("ALTER TABLE advances ADD COLUMN shift_id INTEGER REFERENCES shifts(id)");
        runSafe("CREATE INDEX IF NOT EXISTS idx_treasury_shift_id ON treasury(shift_id)");
        runSafe("CREATE INDEX IF NOT EXISTS idx_advances_shift_id ON advances(shift_id)");
      }
    },
    {
      version: 15,
      run: () => {
        runSafe("ALTER TABLE company_settings ADD COLUMN day_cutoff_hour INTEGER DEFAULT 0");
      }
    },
    {
      version: 16,
      run: () => {
        runSafe("ALTER TABLE shifts ADD COLUMN instapay_cash_expected REAL DEFAULT 0");
        runSafe("ALTER TABLE shifts ADD COLUMN instapay_cash_actual REAL DEFAULT 0");
      }
    },
    {
      version: 17,
      run: () => {
        runSafe(`
          INSERT OR IGNORE INTO whatsapp_template_map (logical_key, actual_template_name, language_code)
          VALUES ('daily_report', 'daily_report', 'ar')
        `);
      }
    },
    {
      version: 18,
      run: () => {
        // أعمدة إعدادات الـ Webhook
        runSafe("ALTER TABLE whatsapp_settings ADD COLUMN webhook_port INTEGER DEFAULT 3000");
        runSafe("ALTER TABLE whatsapp_settings ADD COLUMN webhook_verify_token TEXT DEFAULT 'eltarzy_wa_token'");
        runSafe("ALTER TABLE whatsapp_settings ADD COLUMN webhook_custom_url TEXT DEFAULT ''");
        runSafe("ALTER TABLE whatsapp_settings ADD COLUMN webhook_auto_tunnel INTEGER DEFAULT 1");

        // جدول رسائل ومحادثات الواتساب
        runSafe(`
          CREATE TABLE IF NOT EXISTS whatsapp_messages (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            wa_message_id TEXT UNIQUE,
            phone TEXT NOT NULL,
            sender_name TEXT,
            direction TEXT NOT NULL,
            message_type TEXT DEFAULT 'text',
            message_body TEXT,
            media_url TEXT,
            status TEXT DEFAULT 'received',
            is_read INTEGER DEFAULT 0,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
          )
        `);
        runSafe("CREATE INDEX IF NOT EXISTS idx_wa_messages_phone ON whatsapp_messages(phone)");
        runSafe("CREATE INDEX IF NOT EXISTS idx_wa_messages_created ON whatsapp_messages(created_at)");
        runSafe("CREATE INDEX IF NOT EXISTS idx_wa_messages_read ON whatsapp_messages(is_read)");
      }
    },
    {
      version: 19,
      run: () => {
        runSafe("ALTER TABLE company_settings ADD COLUMN tailor_change_pin TEXT DEFAULT '123456'");
      }
    },
    {
      // v20: redesign V14 - tailor app access, QR flow, loyalty points
      version: 20,
      run: () => {
        require('./redesign-v14').migrate(db, runSafe);
      }
    },
    {
      // v22: give every existing invoice its own QR (older invoices had none).
      version: 22,
      run: () => {
        require('./redesign-v14').backfillQrTokens(db);
      }
    },
    {
      // V15 cloud mirror: cloud ids, the sync queue and its triggers.
      version: 21,
      run: () => {
        require('./sync-cloud').migrate(db, runSafe);
      }
    }
  ];

  // Run in version order. The list is written by hand, and v22 sits above v21
  // in it: a database coming from v20 used to jump to 22 and then skip 21.
  migrations.sort((a, b) => a.version - b.version);

  for (const m of migrations) {
    if (m.version > currentVersion) {
      console.log(`[DB] Running migration v${m.version}...`);
      m.run();
      db.prepare('INSERT INTO schema_migrations (version) VALUES (?)').run(m.version);
    }
  }

  // Every launch, not only on a version bump. A column added to an older
  // migration block never reaches a shop whose database already recorded that
  // version, which is exactly how "table invoices has no column named
  // pickup_at" happened. Additive only: missing columns are added, nothing is
  // dropped or rewritten.
  try {
    require('./ensure-columns').ensureColumns(db, (m) => console.log('[DB] ' + m));
  } catch (e) { console.error('[DB] ensureColumns failed:', e.message); }
  // The Vodafone Cash destination is the shop's own setting and nothing else.
  // It used to be auto-filled here with a fixed number and holder name whenever
  // it was empty, which meant a shop that never set one still sent customers to
  // a number it does not own. Left empty, the customer app shows no wallet step
  // at all (see customer-app/app.js) instead of a destination nobody chose.
  // Both are idempotent and own their indexes, triggers and extra tables.
  try { require('./redesign-v14').migrate(db, runSafe); } catch (e) { console.error('[DB] v14 migrate failed:', e.message); }
  // CRM: ledger view + indexes (read-only; nothing here writes invoices or money)
  try { require('./crm').migrate(db, runSafe); } catch (e) { console.error('[DB] crm migrate failed:', e.message); }
  // نسبة العمولة على الفاتورة (نوع الشغل) + دمج حسابات الصنايعية
  try { require('./tailor-commission').migrate(db, runSafe); } catch (e) { console.error('[DB] commission migrate failed:', e.message); }
  try { require('./merge-employees').migrate(db, runSafe); } catch (e) { console.error('[DB] merge-employees migrate failed:', e.message); }
  try { require('./sync-cloud').migrate(db, runSafe); } catch (e) { console.error('[DB] cloud migrate failed:', e.message); }
  // The audit log is append-only, enforced by the database itself.
  try { require('./roles').migrate(db, runSafe); } catch (e) { console.error('[DB] roles migrate failed:', e.message); }
  // تطبيق صاحب المحل: جدول ربط الموبايل (قراءة فقط على بيانات المحل).
  try { require('./owner-app').migrate(db, runSafe); } catch (e) { console.error('[DB] owner-app migrate failed:', e.message); }
}

function initSchema() {
  const schemaPath = path.join(__dirname, 'schema.sql');
  const schema = fs.readFileSync(schemaPath, 'utf8');
  db.exec(schema);
}

function runSeed() {
  const { seedData } = require('./seed');
  seedData(db);
}

// ─── Role checking helper ─────────────────────────────────────────────────────
function requireAdmin() {
  if (roles.normalizeRole(currentSession.role) !== 'owner') {
    throw new Error('ACCESS_DENIED: هذه العملية متاحة لمالك المحل فقط');
  }
}

// ─── Audit log helper ─────────────────────────────────────────────────────────
function logAudit(action, tableName, recordId, oldValue, newValue, note) {
  try {
    let actorName = currentSession.username || null;
    if (currentSession.employeeId) {
      const emp = db.prepare('SELECT name FROM employees WHERE id = ?').get(currentSession.employeeId);
      if (emp && emp.name) actorName = emp.name;
    }
    db.prepare(`
      INSERT INTO audit_log (user_id, action, table_name, record_id, old_value, new_value, actor_name, actor_role, note)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(currentSession.userId, action, tableName, recordId,
      oldValue ? JSON.stringify(oldValue) : null,
      newValue ? JSON.stringify(newValue) : null,
      actorName,
      currentSession.role ? roles.normalizeRole(currentSession.role) : null,
      note || null
    );
  } catch (e) {
    console.error('Audit log error:', e.message);
  }
}

// ─── Generic query helpers ────────────────────────────────────────────────────
function query(sql, params = []) {
  try {
    const stmt = db.prepare(sql);
    return { success: true, data: stmt.all(...params) };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

function queryOne(sql, params = []) {
  try {
    const stmt = db.prepare(sql);
    return { success: true, data: stmt.get(...params) };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

function run(sql, params = []) {
  try {
    const stmt = db.prepare(sql);
    const info = stmt.run(...params);
    return { success: true, lastInsertRowid: info.lastInsertRowid, changes: info.changes };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

// ─── Invoice Number Generator ─────────────────────────────────────────────────
function generateInvoiceNumber() {
  const year = new Date().getFullYear();
  let row = db.prepare('SELECT * FROM invoice_sequence WHERE id = 1').get();

  if (!row) {
    db.prepare('INSERT INTO invoice_sequence (id, last_number, year) VALUES (1, 0, ?)').run(year);
    row = { last_number: 0, year: year };
  }

  let nextNum = row.year === year ? row.last_number : 0;
  let candidateStr = '';
  
  const checkStmt = db.prepare('SELECT id FROM invoices WHERE invoice_number = ?');
  
  while (true) {
    nextNum++;
    candidateStr = `INV-${year}-${String(nextNum).padStart(4, '0')}`;
    const exists = checkStmt.get(candidateStr);
    if (!exists) {
      break;
    }
  }

  db.prepare('UPDATE invoice_sequence SET last_number = ?, year = ? WHERE id = 1').run(nextNum, year);
  return candidateStr;
}

function previewInvoiceNumber() {
  const year = new Date().getFullYear();
  let row = db.prepare('SELECT * FROM invoice_sequence WHERE id = 1').get();
  
  let nextNum = (row && row.year === year) ? row.last_number : 0;
  let candidateStr = '';
  
  const checkStmt = db.prepare('SELECT id FROM invoices WHERE invoice_number = ?');
  
  while (true) {
    nextNum++;
    candidateStr = `INV-${year}-${String(nextNum).padStart(4, '0')}`;
    const exists = checkStmt.get(candidateStr);
    if (!exists) {
      return candidateStr;
    }
  }
}

// ─── Local Time Helper ───────────────────────────────────────────────────────
function getLocalISOString(d = new Date()) {
  const offset = d.getTimezoneOffset() * 60000;
  const localD = new Date(d.getTime() - offset);
  return localD.toISOString().replace('T', ' ').substring(0, 19);
}

// ─── Business Date (يراعي قلب اليوم / day_cutoff_hour) ─────────────────────
// لو الساعة الحالية أقل من ساعة القلب، نرجع تاريخ أمس (نفس اليوم التجاري السابق)
function getBusinessDate(d = new Date()) {
  const offset = d.getTimezoneOffset() * 60000;
  const localD = new Date(d.getTime() - offset);
  try {
    const settings = db.prepare('SELECT day_cutoff_hour FROM company_settings WHERE id = 1').get();
    const cutoffHour = (settings && settings.day_cutoff_hour) ? parseInt(settings.day_cutoff_hour, 10) : 0;
    if (cutoffHour > 0 && localD.getUTCHours() < cutoffHour) {
      // بعد منتصف الليل وقبل ساعة القلب → نحسبها على اليوم السابق
      localD.setUTCDate(localD.getUTCDate() - 1);
    }
  } catch (e) {
    // لو فشل الاستعلام، نرجع التاريخ الطبيعي بدون تعديل
  }
  return localD.toISOString().split('T')[0];
}

// ─── Treasury helpers ─────────────────────────────────────────────────────────
function getTreasuryBalance(treasuryType = 'الخزينة') {
  const row = db.prepare(
    `SELECT balance_after FROM treasury WHERE treasury_type = ? ORDER BY id DESC LIMIT 1`
  ).get(treasuryType);
  return row ? row.balance_after : 0;
}

function addTreasuryEntry(type, description, amount, treasuryType = 'الخزينة', shiftId = null) {
  const currentBalance = getTreasuryBalance(treasuryType);
  const newBalance = type === 'إيراد' ? currentBalance + amount : currentBalance - amount;
  
  const d = new Date();
  const offset = d.getTimezoneOffset() * 60000;
  const localD = new Date(d.getTime() - offset);
  const localDate = getBusinessDate(d);     // ← يراعي قلب اليوم
  const localTime = localD.toISOString().split('T')[1].substring(0, 8);

  const activeShiftId = shiftId || currentSession.shiftId || null;

  let finalDesc = description || '';
  if (!finalDesc.includes('(بواسطة:')) {
    let authorName = '';
    if (currentSession && currentSession.employeeId) {
      try {
        const emp = db.prepare('SELECT name FROM employees WHERE id = ?').get(currentSession.employeeId);
        if (emp && emp.name) authorName = emp.name;
      } catch(e) {}
    }
    if (!authorName && currentSession && currentSession.username) {
      authorName = currentSession.username;
    }
    if (!authorName && activeShiftId) {
      try {
        const s = db.prepare('SELECT e.name, u.username FROM shifts s LEFT JOIN employees e ON s.employee_id = e.id LEFT JOIN users u ON s.user_id = u.id WHERE s.id = ?').get(activeShiftId);
        if (s && s.name) authorName = s.name;
        else if (s && s.username) authorName = s.username;
      } catch(e) {}
    }
    if (authorName && (finalDesc.includes('سلفة') || finalDesc.includes('استرداد'))) {
      finalDesc += ` (بواسطة: ${authorName})`;
    }
  }

  db.prepare(
    `INSERT INTO treasury (type, description, amount, balance_after, treasury_type, date, time, shift_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(type, finalDesc, amount, newBalance, treasuryType, localDate, localTime, activeShiftId);
  
  return newBalance;
}

// ─── Auth helpers ─────────────────────────────────────────────────────────────
function authenticateUser(username, password) {
  const user = db.prepare(`
    SELECT u.*, e.name as employee_name
    FROM users u
    LEFT JOIN employees e ON u.employee_id = e.id
    WHERE u.username = ? AND u.is_active = 1
  `).get(username);

  if (!user) {
    return { success: false, error: 'اسم المستخدم غير موجود' };
  }

  const valid = bcrypt.compareSync(password, user.password_hash);
  if (!valid) {
    return { success: false, error: 'كلمة المرور غير صحيحة' };
  }

  // Update last_login
  db.prepare('UPDATE users SET last_login = datetime(\'now\') WHERE id = ?').run(user.id);

  // Create login session
  const session = db.prepare(`
    INSERT INTO login_sessions (user_id, login_time) VALUES (?, datetime('now'))
  `).run(user.id);

  // Update current session state
  currentSession = {
    userId: user.id,
    employeeId: user.employee_id,
    username: user.username,
    role: user.role,
    shiftId: null,
    loginSessionId: session.lastInsertRowid
  };

  // Check for open shift
  const openShift = db.prepare(`SELECT id FROM shifts WHERE user_id = ? AND status = 'مفتوح' ORDER BY id DESC LIMIT 1`).get(user.id);
  if (openShift) {
    currentSession.shiftId = openShift.id;
  }

  const caps = currentCapabilitySet();
  return {
    success: true,
    data: {
      userId: user.id,
      employeeId: user.employee_id,
      employeeName: user.employee_name || user.username,
      username: user.username,
      role: roles.normalizeRole(user.role),
      roleLabel: roles.roleLabel(user.role),
      perms: caps.all ? ['*'] : caps.list,
      shiftId: currentSession.shiftId
    }
  };
}

function logoutUser() {
  if (currentSession.loginSessionId) {
    db.prepare(`UPDATE login_sessions SET logout_time = datetime('now') WHERE id = ?`)
      .run(currentSession.loginSessionId);
  }
  const prev = { ...currentSession };
  currentSession = { userId: null, employeeId: null, username: null, role: null, shiftId: null, loginSessionId: null };
  return { success: true, data: prev };
}

// ─── Shift helpers ────────────────────────────────────────────────────────────
function startShift(openingCash) {
  if (!currentSession.userId) {
    return { success: false, error: 'يجب تسجيل الدخول أولاً' };
  }

  // Check for existing open shift
  const existing = db.prepare(`SELECT id FROM shifts WHERE user_id = ? AND status = 'مفتوح'`).get(currentSession.userId);
  if (existing) {
    currentSession.shiftId = existing.id;
    return { success: true, data: { shiftId: existing.id, alreadyOpen: true } };
  }

  const startTime = getLocalISOString();

  const result = db.prepare(`
    INSERT INTO shifts (employee_id, user_id, opening_cash, status, start_time)
    VALUES (?, ?, ?, 'مفتوح', ?)
  `).run(currentSession.employeeId, currentSession.userId, openingCash || 0, startTime);

  currentSession.shiftId = result.lastInsertRowid;
  logAudit('open_shift', 'shifts', result.lastInsertRowid, null, { opening_cash: openingCash || 0 }, 'فتح شيفت');
  return { success: true, data: { shiftId: result.lastInsertRowid, alreadyOpen: false } };
}

function getShiftSummary(shiftId) {
  const shift = db.prepare('SELECT * FROM shifts WHERE id = ?').get(shiftId);
  if (!shift) return { success: false, error: 'الشيفت غير موجود' };

  const shiftStartTimeStr = shift.start_time ? shift.start_time.substring(0, 19) : '';
  const shiftEndTimeStr = shift.end_time ? shift.end_time.substring(0, 19) : '';

  // Invoice count during this shift
  const invCount = db.prepare(`
    SELECT COUNT(*) as cnt FROM invoices WHERE shift_id = ? OR (
      created_at >= ? AND (? = '' OR created_at <= ?)
    )
  `).get(shiftId, shiftStartTimeStr, shiftEndTimeStr, shiftEndTimeStr);

  // Fetch detailed treasury movements for this shift
  let treasuryDetails = [];
  try {
    if (shiftEndTimeStr) {
      treasuryDetails = db.prepare(`
        SELECT type, description, amount, treasury_type, time, date, shift_id
        FROM treasury
        WHERE shift_id = ? OR (
          (date || ' ' || time) >= ? AND (date || ' ' || time) <= ?
        )
        ORDER BY date ASC, time ASC, id ASC
      `).all(shiftId, shiftStartTimeStr, shiftEndTimeStr);
    } else if (shiftStartTimeStr) {
      treasuryDetails = db.prepare(`
        SELECT type, description, amount, treasury_type, time, date, shift_id
        FROM treasury
        WHERE shift_id = ? OR (
          (date || ' ' || time) >= ?
        )
        ORDER BY date ASC, time ASC, id ASC
      `).all(shiftId, shiftStartTimeStr);
    } else {
      treasuryDetails = db.prepare(`
        SELECT type, description, amount, treasury_type, time, date, shift_id
        FROM treasury
        WHERE shift_id = ?
        ORDER BY date ASC, time ASC, id ASC
      `).all(shiftId);
    }
  } catch (err) {
    console.error('Error fetching treasuryDetails:', err);
  }

  // حساب كروت ملخص الشيفت بناءً على حركات الخزينة الفعلية (الداخل والخارج)
  // لضمان تطابق المعادلة المعروضة: المتوقع = العهدة + مبيعات نقدي - مرتجعات - مصروفات - سلف
  let totalSalesCash = 0;
  let totalSalesVodafone = 0;
  let totalReturns = 0;   // مرتجعات نقدي
  let totalExpenses = 0;  // مصروفات نقدي
  let totalAdvances = 0;  // سلف ورواتب نقدي

  let expectedVodafone = 0;
  let totalReturnsVodafone = 0;
  let totalExpensesVodafone = 0;
  let totalAdvancesVodafone = 0;

  let expectedInstapay = 0;
  let totalSalesInstapay = 0;
  let totalReturnsInstapay = 0;
  let totalExpensesInstapay = 0;
  let totalAdvancesInstapay = 0;

  for (const t of treasuryDetails) {
    const isRevenue = t.type === 'إيراد';
    const desc = t.description || '';
    const isReturn = desc.includes('مرتجع') || desc.includes('إرجاع');
    const isAdvanceOrSalary = desc.includes('سلفة') || desc.includes('راتب');

    if (t.treasury_type === 'الخزينة') {
      if (isRevenue) {
        totalSalesCash += t.amount;
      } else {
        if (isReturn) {
          totalReturns += t.amount;
        } else if (isAdvanceOrSalary) {
          totalAdvances += t.amount;
        } else {
          totalExpenses += t.amount;
        }
      }
    } else if (t.treasury_type === 'فودافون كاش') {
      if (isRevenue) {
        totalSalesVodafone += t.amount;
      } else {
        if (isReturn) {
          totalReturnsVodafone += t.amount;
        } else if (isAdvanceOrSalary) {
          totalAdvancesVodafone += t.amount;
        } else {
          totalExpensesVodafone += t.amount;
        }
      }
    } else if (t.treasury_type === 'إنستا باي') {
      if (isRevenue) {
        totalSalesInstapay += t.amount;
      } else {
        if (isReturn) {
          totalReturnsInstapay += t.amount;
        } else if (isAdvanceOrSalary) {
          totalAdvancesInstapay += t.amount;
        } else {
          totalExpensesInstapay += t.amount;
        }
      }
    }
  }

  const expectedCash = (shift.opening_cash || 0) + totalSalesCash - totalReturns - totalExpenses - totalAdvances;
  expectedVodafone = totalSalesVodafone - totalReturnsVodafone - totalExpensesVodafone - totalAdvancesVodafone;
  expectedInstapay = totalSalesInstapay - totalReturnsInstapay - totalExpensesInstapay - totalAdvancesInstapay;

  return {
    success: true,
    data: {
      shift,
      totalSalesCash,
      totalSalesVodafone,
      totalSalesInstapay,
      totalSales: totalSalesCash + totalSalesVodafone + totalSalesInstapay,
      totalReturns,
      totalExpenses,
      totalAdvances,
      expectedCash,
      expectedVodafone,
      expectedInstapay,
      totalReturnsVodafone,
      totalExpensesVodafone,
      totalAdvancesVodafone,
      totalReturnsInstapay,
      totalExpensesInstapay,
      totalAdvancesInstapay,
      invoiceCount: invCount.cnt || 0,
      treasuryDetails
    }
  };
}

function endShift(shiftId, actualCash, actualVodafone, actualInstapay, notes) {
  const summary = getShiftSummary(shiftId);
  if (!summary.success) return summary;

  const { expectedCash, expectedVodafone, expectedInstapay, totalSalesCash, totalSalesVodafone, totalSales, totalReturns, totalExpenses, invoiceCount } = summary.data;

  const cashDifference = (actualCash || 0) - expectedCash;
  const vodafoneDiff = (actualVodafone || 0) - expectedVodafone;
  const instapayDiff = (actualInstapay || 0) - (expectedInstapay || 0);
  const endTime = getLocalISOString();

  db.prepare(`
    UPDATE shifts SET
      end_time = ?,
      expected_cash = ?,
      actual_cash_counted = ?,
      cash_difference = ?,
      vodafone_cash_expected = ?,
      vodafone_cash_actual = ?,
      instapay_cash_expected = ?,
      instapay_cash_actual = ?,
      total_sales = ?,
      total_returns = ?,
      total_expenses = ?,
      invoice_count = ?,
      status = 'مغلق',
      notes = ?,
      closed_by_user_id = ?
    WHERE id = ?
  `).run(
    endTime,
    expectedCash, actualCash, cashDifference,
    expectedVodafone, actualVodafone || 0,
    expectedInstapay || 0, actualInstapay || 0,
    totalSales, totalReturns, totalExpenses,
    invoiceCount, notes || null,
    currentSession.userId, shiftId
  );

  logAudit('close_shift', 'shifts', shiftId,
    { expected_cash: expectedCash, expected_vodafone: expectedVodafone, expected_instapay: expectedInstapay },
    { actual_cash: actualCash, actual_vodafone: actualVodafone || 0, actual_instapay: actualInstapay || 0, cash_difference: cashDifference },
    'قفل شيفت');
  currentSession.shiftId = null;
  return { success: true, data: { cashDifference, vodafoneDifference: vodafoneDiff, instapayDifference: instapayDiff } };
}

// ─── Selective Reset ──────────────────────────────────────────────────────────
// options: { keepCustomers, keepServices, keepEmployees, keepSettings }
function selectiveReset(options = {}) {
  try {
    requireAdmin();
    const { keepCustomers = false, keepServices = false, keepEmployees = false, keepSettings = false } = options;
    const errors = [];

    // ── تعطيل FK constraints أولاً لتجنب مشاكل الترابط بين الجداول ──────────
    db.pragma('foreign_keys = OFF');

    try {
      // The log refuses deletes from everyone; a deliberate full reset is the
      // one moment the owner may clear it, and that is recorded as a row first.
      db.prepare('UPDATE audit_guard SET allow_delete = 1 WHERE id = 1').run();
      const resetTx = db.transaction(() => {
        const alwaysDelete = [
          'audit_log', 'login_sessions',
          'return_items', 'returns',
          'invoice_items', 'invoices',
          'attendance', 'leaves', 'advances', 'deductions',
          'incentives', 'custody', 'salary_payments',
          'expenses', 'revenues', 'treasury',
          'purchase_items', 'purchases',
          'shifts', 'partners', 'suppliers', 'backups'
        ];

        for (const tbl of alwaysDelete) {
          try {
            db.prepare(`DELETE FROM ${tbl}`).run();
          } catch (e) {
            errors.push(`فشل مسح جدول ${tbl}: ${e.message}`);
          }
        }

        // إعادة تسلسل الفواتير
        try {
          db.prepare('DELETE FROM invoice_sequence').run();
          db.prepare("INSERT OR REPLACE INTO invoice_sequence (id, last_number, year) VALUES (1, 0, strftime('%Y', 'now'))").run();
        } catch (e) {
          errors.push(`فشل إعادة تسلسل الفواتير: ${e.message}`);
        }

        // ─── مسح العملاء ──────────────────────────────────────────────────────
        if (!keepCustomers) {
          try { db.prepare('DELETE FROM customers').run(); }
          catch (e) { errors.push(`فشل مسح العملاء: ${e.message}`); }
        }

        // ─── مسح الأصناف والخدمات ─────────────────────────────────────────────
        if (!keepServices) {
          try { db.prepare('DELETE FROM services').run(); }
          catch (e) { errors.push(`فشل مسح الخدمات: ${e.message}`); }
          try { db.prepare('DELETE FROM service_categories').run(); }
          catch (e) { errors.push(`فشل مسح الفئات: ${e.message}`); }
        }

        // ─── مسح الموظفين والمستخدمين ─────────────────────────────────────────
        if (!keepEmployees) {
          const currentUserId = currentSession.userId;
          try {
            if (currentUserId) {
              db.prepare('DELETE FROM users WHERE id != ?').run(currentUserId);
            } else {
              const adminUser = db.prepare("SELECT id FROM users WHERE role IN ('owner','admin') ORDER BY id LIMIT 1").get();
              if (adminUser) {
                db.prepare('DELETE FROM users WHERE id != ?').run(adminUser.id);
              }
            }
          } catch (e) { errors.push(`فشل مسح المستخدمين: ${e.message}`); }

          try {
            const adminEmpId = currentSession.employeeId;
            if (adminEmpId) {
              db.prepare('DELETE FROM employees WHERE id != ?').run(adminEmpId);
            } else {
              db.prepare('DELETE FROM employees').run();
            }
          } catch (e) { errors.push(`فشل مسح الموظفين: ${e.message}`); }
        }

        // ─── إعادة الإعدادات ──────────────────────────────────────────────────
        if (!keepSettings) {
          try {
            db.prepare(`UPDATE company_settings SET
              company_name='EL-Tarzy', address='', phone='', logo_path=NULL,
              tax_number='', receipt_footer='شكراً لزيارتكم', receipt_notes='',
              show_tailor_name=1, show_customer_phone=1, currency='جنيه',
              prevent_cashier_price_edit=0,
              cashier_hide_reports=0, cashier_hide_hr=0, cashier_prevent_returns=0,
              cashier_hide_finance=0, cashier_prevent_discount=0, cashier_prevent_settings=0,
              wa_phone1='', wa_phone2='',
              wa_tpl_invoice_confirm='', wa_tpl_order_ready='', wa_tpl_delivered='',
              wa_tpl_full_payment='', wa_tpl_partial_payment=''
              WHERE id=1`).run();
          } catch (e) { errors.push(`فشل إعادة الإعدادات: ${e.message}`); }
          try { db.prepare('DELETE FROM whatsapp_settings').run(); } catch (e) {}
          try { db.prepare('DELETE FROM whatsapp_template_map').run(); } catch (e) {}
        }
      });

      resetTx();
    } finally {
      // ── إعادة تفعيل FK constraints دائماً حتى لو حدث خطأ ─────────────────
      db.pragma('foreign_keys = ON');
      // Lock the log again whatever happened, then leave one row saying the
      // wipe happened and who did it.
      try { db.prepare('UPDATE audit_guard SET allow_delete = 0 WHERE id = 1').run(); } catch (e) {}
      try {
        logAudit('selective_reset', 'audit_log', null, null, { keepCustomers: !!options.keepCustomers, keepServices: !!options.keepServices, keepEmployees: !!options.keepEmployees, keepSettings: !!options.keepSettings }, 'تصفير بيانات المحل');
      } catch (e) {}
    }

    if (errors.length > 0) {
      return { success: false, error: 'أخطاء أثناء المسح:\n' + errors.join('\n') };
    }
    return { success: true };

  } catch (err) {
    try { db.pragma('foreign_keys = ON'); } catch(e) {}
    return { success: false, error: err.message };
  }
}

// ─── Backup helpers ───────────────────────────────────────────────────────────
async function createBackup(backupType = 'يدوي', customDir = null) {
  const bType = typeof backupType === 'string' ? backupType : 'يدوي';
  const dbPath = getDbPath();
  if (!dbPath) return { success: false, error: 'لم يتم العثور على مسار قاعدة البيانات' };

  const now = new Date();
  // milliseconds in the name: two copies taken in the same second must not
  // overwrite each other.
  const dateStr = now.toISOString().replace(/[:.]/g, '-').slice(0, 23);
  const fileName = `backup_${dateStr}.db`;

  let backupDir;
  if (customDir) {
    backupDir = customDir;
  } else {
    backupDir = path.join(path.dirname(dbPath), 'backups');
  }

  if (!fs.existsSync(backupDir)) {
    fs.mkdirSync(backupDir, { recursive: true });
  }

  const destPath = path.join(backupDir, fileName);

  try {
    // Use better-sqlite3's backup API synchronously / awaited
    await db.backup(destPath);
    const stats = fs.statSync(destPath);
    const sizeKb = (stats.size / 1024).toFixed(2);

    db.prepare(`
      INSERT INTO backups (file_name, file_path, file_size_kb, backup_type)
      VALUES (?, ?, ?, ?)
    `).run(fileName, destPath, sizeKb, bType);

    copyBackupToExternal(destPath);

    // Off the machine: the same file goes to the shop's own row in the cloud
    // through the token it already uses for invoices. A dead PC then costs a
    // day, not six months. It never blocks the local file: if the upload fails
    // the reason is written next to the copy instead.
    let cloud = { success: false, error: 'المزامنة مش مفعّلة' };
    try {
      const sync = global.__cloudSync;
      if (sync && typeof sync.pushBackup === 'function' && sync.isEnabled && sync.isEnabled()) {
        cloud = await sync.pushBackup(destPath);
      }
    } catch (e) { cloud = { success: false, error: e.message }; }
    try {
      db.prepare('UPDATE backups SET cloud_state = ?, cloud_error = ? WHERE file_path = ?')
        .run(cloud.success ? 'ok' : 'failed', cloud.success ? null : String(cloud.error || '').slice(0, 300), destPath);
    } catch (e) {}

    return { success: true, data: { fileName, filePath: destPath, cloud } };
  } catch (err) {
    // Fallback: copy file directly
    try {
      fs.copyFileSync(dbPath, destPath);
      const stats = fs.statSync(destPath);
      const sizeKb = (stats.size / 1024).toFixed(2);

      db.prepare(`
        INSERT INTO backups (file_name, file_path, file_size_kb, backup_type)
        VALUES (?, ?, ?, ?)
      `).run(fileName, destPath, sizeKb, bType);

      copyBackupToExternal(destPath);

      return { success: true, data: { fileName, filePath: destPath } };
    } catch (copyErr) {
      return { success: false, error: copyErr.message };
    }
  }
}

// ─── Copy latest backup to external path ────────────────────────────────────
// ─── What would importing this sheet do? ────────────────────────────────────
// One row per line of the file, each marked new, duplicate or invalid, with the
// reason in the shop's own words. Nothing is written here.
function buildCustomerImport(filePath) {
  const importer = require('./customer-import');
  const { map, dataRows } = importer.readSheet(filePath);
  const existing = new Set();
  const known = db.prepare('SELECT phone, phone_norm FROM customers').all();
  for (const c of known) {
    const p = String(c.phone_norm || '').trim() || importer.normalizePhone(c.phone);
    if (p) existing.add(p);
  }
  const seen = new Map();
  const rows = [];
  dataRows.forEach((cells, i) => {
    const name = String(cells[map.name] === undefined ? '' : cells[map.name]).trim();
    const rawPhone = map.phone === undefined ? '' : cells[map.phone];
    const phone = importer.normalizePhone(rawPhone);
    const rawBal = map.balance === undefined ? '' : cells[map.balance];
    const balance = Number(String(rawBal == null ? '' : rawBal).replace(/[^\d.-]/g, '')) || 0;
    const address = map.address === undefined ? '' : String(cells[map.address] || '').trim();
    let status = 'new';
    let reason = '';
    if (!name) { status = 'invalid'; reason = 'من غير اسم'; }
    else if (!phone) { status = 'invalid'; reason = 'من غير رقم موبايل'; }
    else if (existing.has(phone)) { status = 'duplicate'; reason = 'العميل موجود بالفعل بنفس الرقم'; }
    else if (seen.has(phone)) { status = 'duplicate'; reason = 'مكرر جوه الملف نفسه (سطر ' + seen.get(phone) + ')'; }
    if (status === 'new') seen.set(phone, i + 2);
    rows.push({ line: i + 2, name, phone, balance, address, status, reason });
  });
  return rows;
}

// ─── Is this file really the shop's database? ────────────────────────────────
// Read it with a throwaway read-only connection: a file that is not a database,
// or one whose own integrity check fails, never gets near the real data.
function inspectBackupFile(filePath) {
  const Database = require('better-sqlite3');
  if (!filePath || !fs.existsSync(filePath)) {
    return { success: false, error: 'ملف النسخة الاحتياطية غير موجود' };
  }
  let conn = null;
  try {
    conn = new Database(filePath, { readonly: true, fileMustExist: true });
    const integrity = conn.pragma('integrity_check', { simple: true });
    if (String(integrity).toLowerCase() !== 'ok') {
      return { success: false, error: 'الملف تالف — فحص السلامة رجّع: ' + String(integrity).slice(0, 120) };
    }
    const tables = conn.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(r => r.name);
    const missing = ['invoices', 'customers', 'company_settings'].filter(t => tables.indexOf(t) < 0);
    if (missing.length) {
      return { success: false, error: 'الملف مش قاعدة بيانات المحل — ناقصه: ' + missing.join('، ') };
    }
    const invoices = Number(conn.prepare('SELECT COUNT(*) AS n FROM invoices').get().n);
    const customers = Number(conn.prepare('SELECT COUNT(*) AS n FROM customers').get().n);
    let shopName = '';
    try { shopName = (conn.prepare('SELECT company_name FROM company_settings WHERE id = 1').get() || {}).company_name || ''; } catch (e) {}
    const st = fs.statSync(filePath);
    return {
      success: true,
      data: {
        filePath, invoices, customers, shopName,
        sizeKb: Math.round(st.size / 1024),
        modified: st.mtime.toISOString()
      }
    };
  } catch (e) {
    return { success: false, error: 'الملف مش مقروء كقاعدة بيانات: ' + e.message };
  } finally {
    try { if (conn) conn.close(); } catch (e) {}
  }
}

// Replaces the shop's database with a file that already passed inspection, and
// keeps a copy of what was there before it does.
async function restoreFromFile(filePath, info) {
  let safety = null;
  try { safety = await createBackup('قبل الاسترجاع'); } catch (e) { safety = { success: false, error: e.message }; }
  const dbPath = getDbPath();
  db.close();
  db = null;
  fs.copyFileSync(filePath, dbPath);
  const after = inspectBackupFile(dbPath);
  try {
    logAudit('restore_backup', 'backups', null, null,
      { file: path.basename(filePath), invoices: info && info.invoices, customers: info && info.customers },
      'استرجاع نسخة احتياطية');
  } catch (e) {}
  return {
    success: true,
    data: {
      requiresRestart: true,
      restored: info || null,
      safetyFile: safety && safety.success ? safety.data.fileName : null,
      verifiedAfter: after.success ? after.data : null
    }
  };
}

// Once a day, without anyone pressing anything. The check runs on start and
// then hourly: if the newest automatic copy is older than twenty hours, take
// another one. A shop that leaves the program open all week still gets a copy.
let dailyBackupInFlight = false;

async function runDailyBackupIfDue() {
  // Two timers (or a second window) must not both decide a copy is due in the
  // same second: the second one waits for the next hour instead.
  if (dailyBackupInFlight) return { success: true, skipped: 'in-flight' };
  dailyBackupInFlight = true;
  try {
    {
      if (!db) return { success: false, error: 'no db' };
      const last = db.prepare("SELECT created_at FROM backups WHERE backup_type = 'تلقائي' ORDER BY id DESC LIMIT 1").get();
      const lastMs = last ? Date.parse(String(last.created_at).replace(' ', 'T')) : 0;
      if (lastMs && Date.now() - lastMs < 20 * 3600 * 1000) return { success: true, skipped: 'recent' };
      const res = await createBackup('تلقائي');
      if (res && res.success) {
        try { logAudit('auto_backup', 'backups', null, null, { file: res.data.fileName }, 'نسخة احتياطية يومية'); } catch (e) {}
        console.log('[Backup] daily copy written:', res.data.fileName);
        return { success: true, data: res.data };
      }
      console.error('[Backup] daily copy failed:', res && res.error);
      return { success: false, error: res && res.error };
    }
  } catch (e) {
    console.error('[Backup] daily check failed:', e.message);
    return { success: false, error: e.message };
  } finally {
    dailyBackupInFlight = false;
  }
}

function startDailyBackup() {
  const run = () => { runDailyBackupIfDue().catch(() => {}); };
  setTimeout(run, 45 * 1000);
  setInterval(run, 60 * 60 * 1000);
}

function copyBackupToExternal(srcFilePath) {
  try {
    const extDir = getExternalBackupPath();
    if (!extDir) return; // No external path configured
    if (!fs.existsSync(extDir)) {
      fs.mkdirSync(extDir, { recursive: true });
    }
    const destFile = path.join(extDir, path.basename(srcFilePath));
    fs.copyFileSync(srcFilePath, destFile);
    console.log('[Backup] Copied to external path:', destFile);
  } catch (err) {
    console.error('[Backup] Failed to copy to external path:', err.message);
  }
}

function listBackups() {
  try {
    const rows = db.prepare('SELECT * FROM backups ORDER BY created_at DESC').all();
    // Verify files still exist
    return {
      success: true,
      data: rows.map(r => ({
        ...r,
        exists: fs.existsSync(r.file_path)
      }))
    };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

// ─── Daily Report ───────────────────────────────────────────────────────────────
function getDailyReport(date) {
  try {
    const dateLike = date + '%';

    // ── 1. Invoices created today ───────────────────────────────────────────────
    const invoices = db.prepare(`
      SELECT i.*, c.name as customer_name, e.name as tailor_name,
             COALESCE(i.amount_paid,0) as paid,
             COALESCE(i.remaining,0) as remaining_amount
      FROM invoices i 
      LEFT JOIN customers c ON i.customer_id = c.id
      LEFT JOIN employees e ON i.tailor_id = e.id
      WHERE i.invoice_date LIKE ?
    `).all(dateLike);

    // ── 2. Today's treasury movements on OLD invoices (تسديد/استلام اليوم لفواتير قديمة) ──
    // كل حركة خزينة اليوم نوعها "إيراد" ومرتبطة بفاتورة من تاريخ مختلف
    const todayTreasury = db.prepare(`SELECT * FROM treasury WHERE date LIKE ? AND type='إيراد' ORDER BY time ASC`).all(dateLike);
    
    // رابط الوصف بالفاتورة: نبحث عن فواتير مذكورة في الـ treasury اليوم لكنها ليست من اليوم
    const todayInvoiceNumbers = new Set(invoices.map(i => i.invoice_number));
    const todayPaymentsOnOldInvoices = [];
    
    for (const tr of todayTreasury) {
      // استخراج رقم الفاتورة من الوصف
      if (!tr.description) continue;
      const m = tr.description.match(/(?:فاتورة|invoice)\s*([\w-]+)/i);
      if (!m) continue;
      const invNum = m[1];
      // لو الفاتورة مش من تقرير اليوم — يعني فاتورة قديمة
      if (!todayInvoiceNumbers.has(invNum)) {
        // نجيب بيانات الفاتورة نفسها
        const oldInv = db.prepare(`
          SELECT i.*, c.name as customer_name, c.phone as customer_phone
          FROM invoices i LEFT JOIN customers c ON i.customer_id = c.id
          WHERE i.invoice_number = ?
        `).get(invNum);
        todayPaymentsOnOldInvoices.push({
          treasury_row: tr,
          invoice: oldInv || null,
          invoice_number: invNum
        });
      }
    }

    const expenses = db.prepare(`SELECT * FROM expenses WHERE date LIKE ?`).all(dateLike);

    const advances = db.prepare(`
      SELECT a.*, e.name as emp_name 
      FROM advances a 
      LEFT JOIN employees e ON a.employee_id = e.id 
      WHERE a.date LIKE ?
    `).all(dateLike);

    const attendance = db.prepare(`
      SELECT a.*, e.name as emp_name, e.salary_type 
      FROM attendance a 
      LEFT JOIN employees e ON a.employee_id = e.id 
      WHERE a.date LIKE ?
    `).all(dateLike);

    const returns = db.prepare(`
      SELECT r.*, i.invoice_number, c.name as customer_name
      FROM returns r
      LEFT JOIN invoices i ON r.original_invoice_id = i.id
      LEFT JOIN customers c ON i.customer_id = c.id
      WHERE r.return_date LIKE ?
    `).all(dateLike);

    const treasury = db.prepare(`SELECT * FROM treasury WHERE date LIKE ? ORDER BY time ASC`).all(dateLike);

    const salaries = db.prepare(`
      SELECT s.*, e.name as emp_name
      FROM salary_payments s
      LEFT JOIN employees e ON s.employee_id = e.id
      WHERE s.paid_date LIKE ?
    `).all(dateLike);

    const revenues = (() => {
      try { return db.prepare(`SELECT * FROM revenues WHERE date LIKE ?`).all(dateLike); }
      catch(e) { return []; }
    })();

    // Summary totals
    // دفعات اليوم على فواتير قديمة تُحتسب ضمن الإيرادات
    const todayOldPaymentsTotal = todayPaymentsOnOldInvoices.reduce((s, p) => s + (p.treasury_row.amount || 0), 0);
    const invoicesPaid   = invoices.reduce((s, i) => s + (i.paid || 0), 0);
    const revenuesTotal  = revenues.reduce ? revenues.reduce((s, r) => s + (r.amount || 0), 0) : 0;
    const expensesTotal  = expenses.reduce((s, e) => s + (e.amount || 0), 0);
    const returnsTotal   = returns.reduce((s, r) => s + (r.total_returned || 0), 0);
    const advancesTotal  = advances.reduce((s, a) => s + (a.amount || 0), 0);
    const salariesTotal  = salaries.reduce((s, s2) => s + (s2.net_salary || 0), 0);

    const summary = {
      invoices_paid: invoicesPaid + todayOldPaymentsTotal,
      revenues: revenuesTotal,
      expenses: expensesTotal,
      returns: returnsTotal,
      advances: advancesTotal,
      salaries: salariesTotal
    };

    // Treasury daily net — بدون "البنك"
    const allTypes = ['الخزينة', 'فودافون كاش', 'إنستا باي'];
    const treasuryBalances = allTypes.map(t => {
      const row = db.prepare(
        `SELECT COALESCE(SUM(CASE WHEN type='إيراد' THEN amount ELSE -amount END),0) as net FROM treasury WHERE date LIKE ? AND treasury_type = ?`
      ).get(dateLike, t);
      return { treasury_type: t, balance: row ? row.net : 0 };
    });

    const advanceRefunds = db.prepare(`
      SELECT t.*, s.employee_id as shift_emp_id, u.username as shift_username, eu.name as shift_emp_name
      FROM treasury t
      LEFT JOIN shifts s ON t.shift_id = s.id
      LEFT JOIN users u ON s.user_id = u.id
      LEFT JOIN employees eu ON u.employee_id = eu.id
      WHERE t.date LIKE ? AND t.type = 'إيراد' AND (t.description LIKE '%استرداد سلفة%' OR t.description LIKE '%سلفة محذوفة%')
      ORDER BY t.time ASC
    `).all(dateLike);

    // Pay is the owner's. For anyone else the day's payroll rows leave the
    // payload entirely and the money is folded into the advances total, so the
    // day's outflow still adds up without naming what anyone is paid.
    if (!maySeePay()) {
      return {
        success: true,
        data: {
          summary: Object.assign({}, summary, {
            advances: advancesTotal + salariesTotal,
            salaries: 0
          }),
          treasuryBalances, invoices, expenses, advances, attendance, returns,
          treasury, salaries: [], revenues, todayPaymentsOnOldInvoices, advanceRefunds
        }
      };
    }

    return {
      success: true,
      data: { summary, treasuryBalances, invoices, expenses, advances, attendance, returns, treasury, salaries, revenues, todayPaymentsOnOldInvoices, advanceRefunds }
    };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

// ─── IPC Handler Map ──────────────────────────────────────────────────────────
function setupIpcHandlers(ipcMain, app) {
  getDb(app);
  try { registerCrmHandlers(ipcMain); } catch (e) { console.error('[CRM] handlers failed:', e.message); }

  // ─── Auth ─────────────────────────────────────────────────────────────────
  ipcMain.handle('auth:login', (_, username, password) => {
    try {
      return authenticateUser(username, password);
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  ipcMain.handle('auth:logout', () => {
    try {
      return logoutUser();
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  ipcMain.handle('auth:getSession', () => {
    if (!currentSession.userId) {
      return { success: false, error: 'غير مسجل دخول' };
    }
    // Fetch employee name
    let employeeName = currentSession.username;
    if (currentSession.employeeId) {
      const emp = db.prepare('SELECT name FROM employees WHERE id = ?').get(currentSession.employeeId);
      if (emp) employeeName = emp.name;
    }
    const caps = currentCapabilitySet();
    return {
      success: true,
      data: {
        ...currentSession,
        role: roles.normalizeRole(currentSession.role),
        roleLabel: roles.roleLabel(currentSession.role),
        perms: caps.all ? ['*'] : caps.list,
        employeeName
      }
    };
  });

  // ─── Shift ────────────────────────────────────────────────────────────────
  ipcMain.handle('shift:start', (_, openingCash) => {
    try {
      return startShift(openingCash);
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  ipcMain.handle('shift:end', (_, shiftId, actualCash, actualVodafone, actualInstapay, notes) => {
    try {
      return endShift(shiftId, actualCash, actualVodafone, actualInstapay, notes);
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  ipcMain.handle('shift:getSummary', (_, shiftId) => {
    try {
      return getShiftSummary(shiftId);
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  ipcMain.handle('shift:getCurrent', () => {
    if (!currentSession.shiftId) {
      return { success: false, error: 'لا يوجد شيفت مفتوح' };
    }
    return getShiftSummary(currentSession.shiftId);
  });

  // ─── Generic query ────────────────────────────────────────────────────────
  // A craftsman's account has exactly one read door (mywork:list). Raw SQL would
  // let any query see other people's work and the shop's money, so it is closed
  // for that role outright.
  ipcMain.handle('db:query', (_, sql, params) => {
    if (roles.normalizeRole(currentSession.role) === 'craftsman') {
      return { success: false, error: 'ACCESS_DENIED: الحساب ده بيشوف شغله بس' };
    }
    if (!maySeePay() && sqlTouchesPayroll(sql)) {
      return { success: false, error: 'ACCESS_DENIED: مش مسموح لك بأرقام المرتبات' };
    }
    const res = query(sql, params || []);
    if (!maySeePay() && res && res.success && res.data) {
      res.data = stripPayFromRows(res.data);
    }
    return res;
  });
  ipcMain.handle('db:queryOne', (_, sql, params) => {
    if (roles.normalizeRole(currentSession.role) === 'craftsman') {
      return { success: false, error: 'ACCESS_DENIED: الحساب ده بيشوف شغله بس' };
    }
    if (!maySeePay() && sqlTouchesPayroll(sql)) {
      return { success: false, error: 'ACCESS_DENIED: مش مسموح لك بأرقام المرتبات' };
    }
    const res = queryOne(sql, params || []);
    if (!maySeePay() && res && res.success && res.data) {
      res.data = stripPayColumns(res.data);
    }
    return res;
  });
  ipcMain.handle('db:run', (_, sql, params) => {
    const sqlLower = (sql || '').toLowerCase().trim();
    const isWrite = sqlLower.startsWith('insert') || sqlLower.startsWith('update') || sqlLower.startsWith('delete') || sqlLower.startsWith('replace');
    const isStructural = sqlLower.startsWith('drop') || sqlLower.startsWith('alter') || sqlLower.startsWith('create') || sqlLower.startsWith('vacuum');
    const owner = roles.normalizeRole(currentSession.role) === 'owner';
    if (roles.normalizeRole(currentSession.role) === 'craftsman') {
      return { success: false, error: 'ACCESS_DENIED: الحساب ده بيشوف شغله بس' };
    }

    // ─── Raw SQL is a door around every button, so it follows the role ─────
    // The window draws what a role may use; this is what actually refuses.
    if (!owner) {
      if (!currentSession.userId) {
        return { success: false, error: 'ACCESS_DENIED: لازم تسجل دخول الأول' };
      }
      if (isStructural) {
        return { success: false, error: 'ACCESS_DENIED: هذه العملية متاحة لمالك المحل فقط' };
      }
      // The log is never written by hand, from anywhere.
      if (sqlLower.includes('audit_log')) {
        return { success: false, error: 'ACCESS_DENIED: سجل العمليات بيتكتب لوحده ومينفعش يتعدل' };
      }
      const touch = (t) => sqlLower.includes(t);
      if (isWrite && !maySeePay() && sqlTouchesPayroll(sql)) {
        return { success: false, error: 'ACCESS_DENIED: المرتبات للمالك فقط' };
      }
      if (isWrite) {
        if ((touch('salary_payments') || touch('company_settings') || touch('users')) && !can('settings.edit') && !can('finance.salaries')) {
          return { success: false, error: 'ACCESS_DENIED: هذه العملية متاحة لمالك المحل فقط' };
        }
        if (touch('services') && touch('sell_price') && !can('services.edit')) {
          return { success: false, error: 'ACCESS_DENIED: مش مسموح لك بتعديل الأسعار' };
        }
        if ((touch('invoices') || touch('invoice_items')) && !can('invoice.edit') && !can('invoice.create')) {
          return { success: false, error: 'ACCESS_DENIED: مش مسموح لك بتعديل الفواتير' };
        }
        if (sqlLower.startsWith('delete') && !can('invoice.delete') && !can('settings.edit')) {
          return { success: false, error: 'ACCESS_DENIED: الحذف متاح للمالك والمدير فقط' };
        }
      }
    }

    // A price change has to leave a trace whoever makes it, the owner included.
    if (isWrite && sqlLower.includes('services') && sqlLower.includes('sell_price')) {
      try { logAudit('change_price', 'services', null, null, { sql: (sql || '').substring(0, 300) }, 'تعديل سعر'); } catch (e) {}
    }

    // ─── Audit logging for write operations ────────────────────────────────
    if (sqlLower.startsWith('insert') || sqlLower.startsWith('update') || sqlLower.startsWith('delete')) {
      try {
        logAudit('db:run', 'raw_sql', null, null, { sql: sql.substring(0, 200) });
      } catch (e) { /* ignore audit errors */ }
    }

    return run(sql, params || []);
  });

  // ─── Invoice number ───────────────────────────────────────────────────────
  ipcMain.handle('db:previewInvoiceNumber', () => {
    try {
      return { success: true, data: previewInvoiceNumber() };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  // ─── Treasury ─────────────────────────────────────────────────────────────
  ipcMain.handle('db:getTreasuryBalance', (_, treasuryType) => {
    try {
      return { success: true, data: getTreasuryBalance(treasuryType) };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  ipcMain.handle('db:addTreasuryEntry', (_, type, description, amount, treasuryType) => {
    try {
      requirePerm('treasury.entry');
      const balance = addTreasuryEntry(type, description, amount, treasuryType);
      return { success: true, data: balance };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  // ─── Expenses and advances: the row and the money, or neither ─────────────
  // The screens used to write the document row and then the treasury movement in
  // two separate calls from the window. If the second one failed, the report
  // counted an expense the drawer never paid and nothing said so. Both rows are
  // written here, inside one transaction, so a half-recorded expense or advance
  // cannot exist.
  const TREASURY_FOR_SOURCE = (src, explicit) => {
    const s = String(explicit || '').trim();
    if (s === 'الخزينة' || s === 'فودافون كاش' || s === 'إنستا باي') return s;
    const p = String(src || '').trim();
    if (p === 'فودافون كاش') return 'فودافون كاش';
    if (p === 'إنستا باي') return 'إنستا باي';
    return 'الخزينة';
  };

  ipcMain.handle('expenses:add', (_, data) => {
    try {
      if (!currentSession.userId) return { success: false, error: 'ACCESS_DENIED: لازم تسجل دخول الأول' };
      if (roles.normalizeRole(currentSession.role) === 'craftsman') {
        return { success: false, error: 'ACCESS_DENIED: الحساب ده بيشوف شغله بس' };
      }
      const d = data || {};
      const amount = Number(d.amount) || 0;
      if (!(amount > 0)) return { success: false, error: 'المبلغ لازم يكون أكبر من صفر' };
      const typeName = String(d.type_name || 'مصروف عام').trim() || 'مصروف عام';
      const description = String(d.description || '').trim();
      const source = String(d.payment_source || 'الخزينة').trim();
      const treasuryType = TREASURY_FOR_SOURCE(source, d.treasury_type);
      const date = String(d.date || getBusinessDate());
      const time = String(d.time || getLocalISOString().slice(11, 16));
      const shiftId = d.shift_id != null ? Number(d.shift_id) : (currentSession.shiftId || null);

      const addExpenseTx = db.transaction(() => {
        const info = db.prepare(`INSERT INTO expenses (type_id, type_name, amount, description, employee_id, payment_source, date, time, shift_id)
          VALUES (?,?,?,?,?,?,?,?,?)`).run(
          d.type_id != null && Number(d.type_id) > 0 ? Number(d.type_id) : null,
          typeName, amount, description || null,
          d.employee_id ? Number(d.employee_id) : null,
          source, date, time, shiftId);
        const balance = addTreasuryEntry('مصروف', typeName + (description ? ': ' + description : ''), amount, treasuryType);
        logAudit('add_expense', 'expenses', info.lastInsertRowid, null, { type_name: typeName, amount, description, treasury_type: treasuryType }, 'تسجيل مصروف');
        return { expenseId: Number(info.lastInsertRowid), balance, treasuryType };
      });
      return { success: true, data: addExpenseTx() };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  ipcMain.handle('advances:add', (_, data) => {
    try {
      if (!currentSession.userId) return { success: false, error: 'ACCESS_DENIED: لازم تسجل دخول الأول' };
      if (roles.normalizeRole(currentSession.role) === 'craftsman') {
        return { success: false, error: 'ACCESS_DENIED: الحساب ده بيشوف شغله بس' };
      }
      const d = data || {};
      const amount = Number(d.amount) || 0;
      const employeeId = Number(d.employee_id) || 0;
      if (!employeeId) return { success: false, error: 'اختر الموظف' };
      if (!(amount > 0)) return { success: false, error: 'المبلغ لازم يكون أكبر من صفر' };
      const emp = db.prepare('SELECT id, name FROM employees WHERE id = ?').get(employeeId);
      if (!emp) return { success: false, error: 'الموظف غير موجود' };
      const notes = String(d.notes || '').trim();
      const treasuryType = TREASURY_FOR_SOURCE('الخزينة', d.treasury_type);

      const addAdvanceTx = db.transaction(() => {
        const info = db.prepare('INSERT INTO advances (employee_id, amount, notes) VALUES (?,?,?)')
          .run(employeeId, amount, notes || null);
        // The treasury helper names the person who took it, so the screen does not
        // have to describe the same movement twice.
        const desc = `سلفة موظف: ${emp.name}${notes ? ' - ' + notes : ''}`;
        const balance = addTreasuryEntry('مصروف', desc, amount, treasuryType);
        logAudit('add_advance', 'advances', info.lastInsertRowid, null, { employee_id: employeeId, amount, notes, treasury_type: treasuryType }, 'تسجيل سلفة');
        return { advanceId: Number(info.lastInsertRowid), balance, treasuryType };
      });
      return { success: true, data: addAdvanceTx() };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  // ─── Factory Reset ────────────────────────────────────────────────────────
  ipcMain.handle('app:factoryReset', () => {
    try {
      requireAdmin();
      const dbPath = getDbPath();
      db.close();
      
      if (fs.existsSync(dbPath)) fs.unlinkSync(dbPath);
      if (fs.existsSync(dbPath + '-wal')) fs.unlinkSync(dbPath + '-wal');
      if (fs.existsSync(dbPath + '-shm')) fs.unlinkSync(dbPath + '-shm');
      
      app.relaunch();
      app.exit(0);
      return { success: true };
    } catch (err) {
      console.error(err);
      return { success: false, error: err.message };
    }
  });

  // ─── Save full invoice (transaction) ──────────────────────────────────────
  ipcMain.handle('db:saveInvoice', (_, invoiceData, items) => {
    try {
      requirePerm('invoice.create');
      const saveInvoiceTx = db.transaction(() => {
        // V14: every invoice must show its tailor (held invoices may wait for assignment)
        if (!invoiceData.tailor_id && !invoiceData.is_held) throw new Error('يجب اختيار الترزي للفاتورة');
        if (invoiceData.tailor_id && !db.prepare('SELECT 1 FROM employees WHERE id = ?').get(invoiceData.tailor_id)) throw new Error('الترزي غير موجود');
        // V14: a craftsman held invoice resumed directly in POS becomes the real invoice and keeps its QR
        let inheritedQr = null;
        if (invoiceData.from_craftsman_id) {
          const ph = db.prepare('SELECT id, qr_token, needs_pricing, status FROM invoices WHERE id = ? AND source = ?').get(invoiceData.from_craftsman_id, 'craftsman');
          if (ph) {
            inheritedQr = ph.qr_token;
            db.prepare('DELETE FROM invoice_items WHERE invoice_id = ?').run(ph.id);
            db.prepare('DELETE FROM invoices WHERE id = ?').run(ph.id);
          }
        }
        let invNum;
        if (invoiceData.invoiceNumber) {
          // Check if this number already exists in DB
          const existing = db.prepare('SELECT id FROM invoices WHERE invoice_number = ?').get(invoiceData.invoiceNumber);
          if (existing) {
            // Already used → generate fresh number
            invNum = generateInvoiceNumber();
          } else {
            // Not used → use it as-is (don't increment counter again)
            invNum = invoiceData.invoiceNumber;
          }
        } else {
          invNum = generateInvoiceNumber();
        }
        const invStmt = db.prepare(`
          INSERT INTO invoices (invoice_number, customer_id, employee_id, tailor_id, invoice_date,
            payment_method, invoice_type, treasury_type, subtotal, discount_percent,
            discount_amount, net_total, amount_paid, remaining, notes, pickup_at,
            express_percent, express_amount, shift_id, status)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        const invInfo = invStmt.run(
          invNum,
          invoiceData.customer_id || null,
          invoiceData.employee_id || null,
          invoiceData.tailor_id || null,
          invoiceData.invoice_date || getBusinessDate(),
          invoiceData.payment_method || 'نقدي',
          invoiceData.invoice_type || null,
          invoiceData.treasury_type || 'الخزينة',
          invoiceData.subtotal || 0,
          invoiceData.discount_percent || 0,
          invoiceData.discount_amount || 0,
          invoiceData.net_total || 0,
          invoiceData.amount_paid || 0,
          invoiceData.remaining || 0,
          invoiceData.notes || null,
          invoiceData.pickup_at || null,
          invoiceData.express_percent || 0,
          invoiceData.express_amount || 0,
          currentSession.shiftId || invoiceData.shift_id || null,
          // The first rung of the ladder: received, not yet on the machine. The
          // craftsman's first scan is what puts it under work, and it is the
          // step the shop and the customer app both see happen.
          invoiceData.status || require('./redesign-v14').RECEIVED_STATUS
        );
        const invoiceId = invInfo.lastInsertRowid;
        const v14 = require('./redesign-v14');
        db.prepare('UPDATE invoices SET is_held = ? WHERE id = ?').run(invoiceData.is_held ? 1 : 0, invoiceId);
        if (inheritedQr) db.prepare('UPDATE invoices SET qr_token = ? WHERE id = ?').run(inheritedQr, invoiceId);
        v14.ensureQrToken(db, invoiceId);
        // A new invoice enters the workshop now, which is the date the customer
        // app prints under تحت الشغل.
        try {
          const st = db.prepare('SELECT status FROM invoices WHERE id = ?').get(invoiceId);
          require('./sync-cloud').markWorkIfNeeded(db, invoiceId, st && st.status);
        } catch (workErr) { console.warn('[work] work_at skipped:', workErr.message); }
        let pointsEarned = 0, pointsRedeemed = 0;
        if (!invoiceData.is_held) {
          const loy = v14.applyInvoiceLoyalty(db, invoiceId, invoiceData.customer_id, invoiceData.net_total || 0, invoiceData.redeem_points || null);
          pointsEarned = loy.earned || 0;
          pointsRedeemed = loy.redeemed || 0;
          if (loy.ladderPercent) {
            const claimed = Number(invoiceData.loyalty_discount) || 0;
            const maxBase = (invoiceData.subtotal || 0) + (invoiceData.express_amount || 0);
            if (claimed > maxBase * (loy.ladderPercent / 100) + 0.01) throw new Error('خصم الولاء أكبر من المسموح');
            db.prepare('UPDATE invoices SET loyalty_discount = ? WHERE id = ?').run(claimed, invoiceId);
          }
        }

        const itemStmt = db.prepare(`
          INSERT INTO invoice_items (invoice_id, service_id, category_name, service_name,
            barcode, sell_price, quantity, item_discount, total)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        for (const item of items) {
          itemStmt.run(
            invoiceId,
            item.service_id || null,
            item.category_name || '',
            item.service_name || '',
            item.barcode || null,
            item.sell_price || 0,
            item.quantity || 1,
            item.item_discount || 0,
            item.total || 0
          );
        }

        // نسبة عمولة الخياط على الفاتورة نفسها: من تصنيف بنودها (تفصيل/تصليح)،
        // ولو مش قاطعة بترجع لنسبة الموظف وبتتسجل الحالة.
        try {
          require('./tailor-commission').stampInvoice(db, invoiceId, items, invoiceData.tailor_id || null);
        } catch (e) { console.error('[Commission] stamp failed:', e.message); }

        // Update customer balance if remaining amount exists (دين على العميل)
        if (invoiceData.customer_id && (invoiceData.remaining > 0 || invoiceData.payment_method === 'أجل')) {
          db.prepare(`UPDATE customers SET current_balance = current_balance + ? WHERE id = ?`)
            .run(invoiceData.remaining || 0, invoiceData.customer_id);
        }

        // Add treasury entry for cash payment
        if (invoiceData.amount_paid > 0) {
          addTreasuryEntry('إيراد', `فاتورة رقم ${invNum}`,
            invoiceData.amount_paid, invoiceData.treasury_type || 'الخزينة');
        }

        return { invoiceId, invoiceNumber: invNum, pointsEarned, pointsRedeemed };
      });

      const result = saveInvoiceTx();
      // A discount is money leaving the drawer without a sale behind it, so it
      // gets its own line in the log, whoever gave it.
      const discAmt = Number(invoiceData.discount_amount || 0);
      const discPct = Number(invoiceData.discount_percent || 0);
      if (discAmt > 0 || discPct > 0) {
        logAudit('apply_discount', 'invoices', result.invoiceId,
          null,
          { discount_amount: discAmt, discount_percent: discPct, net_total: Number(invoiceData.net_total || 0) },
          'خصم على الفاتورة ' + result.invoiceNumber);
      }
      return { success: true, data: result };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  // ─── V14: tailor app access + loyalty settings ───────────────────────────
  ipcMain.handle('v14:tailorAccessList', () => {
    try {
      return { success: true, data: db.prepare(`SELECT id, name, job_title, is_active, app_access, app_code, app_last_login
        FROM employees WHERE employee_type = 'ترزي' OR job_title LIKE '%ترزي%' OR job_title LIKE '%صنايعي%' ORDER BY name`).all() };
    } catch (err) { return { success: false, error: err.message }; }
  });
  ipcMain.handle('v14:tailorGrant', (_, employeeId) => {
    try {
      requirePerm('craftsman.manage'); return { success: true, data: require('./redesign-v14').grantTailorAccess(db, employeeId) }; }
    catch (err) { return { success: false, error: err.message }; }
  });
  ipcMain.handle('v14:tailorRevoke', (_, employeeId) => {
    try {
      requirePerm('craftsman.manage'); require('./redesign-v14').revokeTailorAccess(db, employeeId); return { success: true }; }
    catch (err) { return { success: false, error: err.message }; }
  });
  ipcMain.handle('v14:tailorUnlockDevice', (_, employeeId) => {
    try {
      requirePerm('craftsman.manage');
      require('./redesign-v14').unlockTailorDevice(db, employeeId);
      return { success: true };
    } catch (err) { return { success: false, error: err.message }; }
  });
  ipcMain.handle('v14:tailorQrLogin', async (_, employeeId) => {
    try {
      requirePerm('craftsman.manage');
      const info = require('./redesign-v14').createTailorQrToken(db, employeeId);
      const tunnelUrl = global.__workerTunnelUrl ? String(global.__workerTunnelUrl).replace(/\/+$/, '') : null;
      const hostInfo = appHostInfo();
      const lanUrl = hostInfo.url;
      let hotspotActive = false;
      try {
        const nets = require('os').networkInterfaces();
        for (const list of Object.values(nets)) {
          if ((list || []).some(a => a && a.family === 'IPv4' && a.address === '192.168.137.1')) {
            hotspotActive = true;
            break;
          }
        }
      } catch (e) {}
      const localBase = hotspotActive ? `http://192.168.137.1:${hostInfo.port || 3737}` : lanUrl;
      const baseUrl = tunnelUrl || localBase;
      const qSuffix = '/worker.html?auth=' + encodeURIComponent(info.token);
      const loginUrl = baseUrl + qSuffix;
      const localLoginUrl = localBase + qSuffix;
      const QR = require('qrcode');
      const qrDataUrl = await QR.toDataURL(loginUrl, { margin: 1, width: 240 });
      const localQrDataUrl = (localLoginUrl === loginUrl)
        ? qrDataUrl
        : await QR.toDataURL(localLoginUrl, { margin: 1, width: 240 });
      return {
        success: true,
        data: {
          ...info,
          url: loginUrl,
          baseUrl,
          isCloudflare: !!tunnelUrl,
          hotspotActive,
          lanUrl: localLoginUrl,
          qrDataUrl,
          lanQrDataUrl: localQrDataUrl
        }
      };
    } catch (err) { return { success: false, error: err.message }; }
  });
  ipcMain.handle('v14:craftsmanList', () => {
    try {
      const rows = db.prepare(`SELECT i.id, i.invoice_number, i.invoice_date, i.created_at, i.pickup_at, i.notes,
          COALESCE(i.express_percent,0) AS express_percent,
          i.needs_pricing, i.customer_id, i.tailor_id, c.name AS customer_name, c.phone AS customer_phone, e.name AS tailor_name
        FROM invoices i LEFT JOIN customers c ON c.id=i.customer_id LEFT JOIN employees e ON e.id=i.tailor_id
        WHERE i.source='craftsman' AND i.is_held=1
        ORDER BY COALESCE(NULLIF(TRIM(i.created_at),''), i.invoice_date) DESC, i.id DESC`).all();
      const it = db.prepare(`SELECT ii.id, COALESCE(ii.service_id, s2.id) AS service_id,
          COALESCE(NULLIF(TRIM(ii.category_name), ''), sc.name, sc2.name, 'عام') AS category_name,
          ii.service_name, ii.quantity,
          CASE WHEN ii.sell_price > 0 THEN ii.sell_price ELSE COALESCE(s.sell_price, s2.sell_price, 0) END AS sell_price
        FROM invoice_items ii
        LEFT JOIN services s ON s.id = ii.service_id
        LEFT JOIN service_categories sc ON sc.id = s.category_id
        LEFT JOIN services s2 ON ii.service_id IS NULL AND TRIM(s2.name) = TRIM(ii.service_name)
        LEFT JOIN service_categories sc2 ON sc2.id = s2.category_id
        WHERE ii.invoice_id = ?`);
      return { success: true, data: rows.map(r => ({ ...r, items: it.all(r.id) })) };
    } catch (err) { return { success: false, error: err.message }; }
  });
  ipcMain.handle('v14:craftsmanDelete', (_, id) => {
    try {
      const inv = db.prepare("SELECT id FROM invoices WHERE id = ? AND source = 'craftsman' AND is_held = 1").get(Number(id));
      if (!inv) return { success: false, error: 'الفاتورة غير موجودة' };
      db.prepare('DELETE FROM invoice_items WHERE invoice_id = ?').run(inv.id);
      db.prepare('DELETE FROM invoices WHERE id = ?').run(inv.id);
      return { success: true };
    } catch (err) { return { success: false, error: err.message }; }
  });
  ipcMain.handle('v14:craftsmanPrice', (_, id, prices, customerId) => {
    try {
      requirePerm('services.edit');
      const data = require('./redesign-v14').priceCraftsmanInvoice(db, Number(id), prices || {}, customerId);
      // The craftsman's phone shows the priced invoice without a refresh.
      try {
        const row = db.prepare('SELECT tailor_id, invoice_number FROM invoices WHERE id = ?').get(id);
        if (row && row.tailor_id) require('../api-server').pushTailor(row.tailor_id, 'invoice', { invoice_number: row.invoice_number, priced: true });
      } catch (e) {}
      return { success: true, data };
    }
    catch (err) { return { success: false, error: err.message }; }
  });
  ipcMain.handle('v14:qrDataUrl', async (_, invoiceId) => {
    try {
      const r = db.prepare('SELECT qr_token FROM invoices WHERE id = ?').get(invoiceId);
      if (!r) return { success: false, error: 'not found' };
      const token = r.qr_token || require('./redesign-v14').ensureQrToken(db, invoiceId);
      // The printed QR carries a URL, not a bare token: a phone camera outside
      // the app can open it, which is the only way to scan without a secure
      // origin (browsers refuse the camera on plain http).
      const payload = appHostInfo().url + '/worker.html?scan=' + encodeURIComponent(token);
      return { success: true, data: await require('qrcode').toDataURL(payload, { margin: 1, width: 420 }) };
    } catch (err) { return { success: false, error: err.message }; }
  });
  const appHostInfo = () => {
    const cfg = Object.fromEntries(db.prepare('SELECT key, value FROM app_config').all().map(r => [r.key, r.value]));
    const nets = require('os').networkInterfaces(); let auto = 'localhost';
    for (const k of Object.keys(nets)) for (const n of nets[k]) if (n.family === 'IPv4' && !n.internal) { auto = n.address; break; }
    const host = (cfg.app_host || '').trim() || auto, port = parseInt(cfg.app_port) || 3737;
    return { host, port, auto, configured: !!(cfg.app_host || '').trim(), url: 'http://' + host + ':' + port };
  };
  ipcMain.handle('v14:appChatThreads', () => { try { return { success: true, data: getDb(appRef).prepare(`
    SELECT c.id, c.cloud_id, c.name, c.phone, m.body AS last_body, m.created_at AS last_at, m.from_shop AS last_from_shop,
      (SELECT COUNT(*) FROM app_chat x WHERE x.customer_id=c.id AND x.from_shop=0 AND x.id > COALESCE((SELECT MAX(y.id) FROM app_chat y WHERE y.customer_id=c.id AND y.from_shop=1 AND y.body NOT LIKE 'طلبك رقم%'),0)) AS waiting
    FROM customers c JOIN app_chat m ON m.id=(SELECT MAX(id) FROM app_chat WHERE customer_id=c.id) ORDER BY m.id DESC`).all() }; } catch (err) { return { success: false, error: err.message }; } });
  ipcMain.handle('v14:appChatMessages', (_, customerId) => { try { return { success: true, data: getDb(appRef).prepare('SELECT id, from_shop, body, created_at, read_at, kind, media_path, media_mime, media_dur FROM app_chat WHERE customer_id=? ORDER BY id').all(Number(customerId)) }; } catch (err) { return { success: false, error: err.message }; } });
  ipcMain.handle('v14:appChatReply', (_, customerId, body, media) => { try {
    const kind = media && media.path ? String(media.kind || 'image') : 'text';
    if (!['text', 'image', 'voice'].includes(kind)) return { success: false, error: 'نوع الرسالة غير معروف' };
    const b = String(body || '').trim().slice(0, 2000);
    if (kind === 'text' && !b) return { success: false, error: 'الرسالة فارغة' };
    const d = getDb(appRef); if (!d.prepare('SELECT 1 FROM customers WHERE id=?').get(Number(customerId))) return { success: false, error: 'العميل غير موجود' };
    d.prepare('INSERT INTO app_chat (customer_id, from_shop, body, kind, media_path, media_mime, media_dur) VALUES (?,1,?,?,?,?,?)')
      .run(Number(customerId), b, kind,
        kind === 'text' ? null : String(media.path),
        kind === 'text' ? null : (media.mime || null),
        kind === 'text' ? null : (Number(media.dur) || null));
    const note = kind === 'text' ? b.slice(0, 120) : (kind === 'image' ? 'صورة' : 'رسالة صوتية');
    d.prepare('INSERT INTO customer_notifications (customer_id, title, body) VALUES (?,?,?)').run(Number(customerId), 'رسالة من المحل', note);
    if (global.__cloudSync && typeof global.__cloudSync.syncNow === 'function') {
      global.__cloudSync.syncNow().catch(() => {});
    }
    return { success: true }; } catch (err) { return { success: false, error: err.message }; } });
  // Photos and voice notes: the file never passes through the database. The main
  // process talks to the chat-media function with the shop's own sync token, so
  // no key of any kind sits in the page.
  // «بيكتب…» from the shop: a hint on the live socket, nothing written anywhere.
  ipcMain.handle('v14:chatTyping', (_, customerId) => {
    try {
      const row = getDb(appRef).prepare('SELECT cloud_id FROM customers WHERE id = ?').get(Number(customerId));
      if (!row || !row.cloud_id || !global.__cloudSync) return { success: false };
      global.__cloudSync.broadcast('typing', { type: 'typing', who: 'shop', customer: row.cloud_id, at: Date.now() });
      return { success: true };
    } catch (err) { return { success: false, error: err.message }; }
  });
  ipcMain.handle('v14:chatMedia', async (_, req) => {
    try {
      const cfg = (global.__cloudSync && typeof global.__cloudSync.config === 'function') ? global.__cloudSync.config() : {};
      if (!cfg.cloud_url || !cfg.shop_id || !cfg.sync_token) return { success: false, error: 'السحابة مش متظبطة على الجهاز ده' };
      const payload = JSON.stringify(Object.assign({ shop_id: cfg.shop_id, shop_token: cfg.sync_token }, req || {}));
      const url = new URL(String(cfg.cloud_url).replace(/\/+$/, '') + '/functions/v1/chat-media');
      const https = require('https');
      const res = await new Promise((resolve, reject) => {
        const r = https.request({ hostname: url.hostname, port: url.port || 443, path: url.pathname, method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } }, (out) => {
          let t = ''; out.setEncoding('utf8');
          out.on('data', (d) => { t += d; });
          out.on('end', () => resolve({ status: out.statusCode, text: t }));
        });
        r.on('error', reject); 
        
        r.setTimeout(60000, () => r.destroy(new Error('انتهت مهلة الرفع')));
        r.write(payload); r.end();
      });
      let data = {};
      try { data = JSON.parse(res.text); } catch (e) { data = {}; }
      if (res.status !== 200 || !data.ok) return { success: false, error: data.error || ('خطأ ' + res.status) };
      return { success: true, data };
    } catch (err) { return { success: false, error: err.message }; }
  });
  ipcMain.handle('v14:appChatUnreadTotal', () => {
    try {
      const row = getDb(appRef).prepare(`
        SELECT COALESCE(SUM(
          (SELECT COUNT(*) FROM app_chat x WHERE x.customer_id=c.id AND x.from_shop=0
            AND x.id > COALESCE((SELECT MAX(y.id) FROM app_chat y WHERE y.customer_id=c.id AND y.from_shop=1 AND y.body NOT LIKE 'طلبك رقم%'),0))
        ), 0) AS total
        FROM customers c WHERE EXISTS (SELECT 1 FROM app_chat a WHERE a.customer_id=c.id AND a.from_shop=0)
      `).get();
      return { success: true, data: Number(row && row.total) || 0 };
    } catch (err) { return { success: false, error: err.message, data: 0 }; }
  });
  ipcMain.handle('v14:appUrl', () => {
    try {
      const tunnelUrl = global.__workerTunnelUrl ? String(global.__workerTunnelUrl).replace(/\/+$/, '') : null;
      return { success: true, data: tunnelUrl || appHostInfo().url, lanUrl: appHostInfo().url, tunnelUrl };
    } catch (err) { return { success: false, error: err.message }; }
  });
  ipcMain.handle('v14:appConfigGet', () => { try { return { success: true, data: appHostInfo() }; } catch (err) { return { success: false, error: err.message }; } });
  ipcMain.handle('v14:appConfigSet', (_, cfg) => {
    try {
      requirePerm('settings.edit');
      const host = String((cfg && cfg.host) || '').trim();
      if (host && !/^[A-Za-z0-9.\-]{1,100}$/.test(host)) return { success: false, error: 'العنوان غير صالح (مثال: 192.168.1.20)' };
      const port = parseInt(cfg && cfg.port) || 3737;
      if (port < 1024 || port > 65535) return { success: false, error: 'رقم المنفذ غير صالح' };
      const up = db.prepare('INSERT INTO app_config (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
      up.run('app_host', host); up.run('app_port', String(port));
      return { success: true, data: appHostInfo(), note: 'تغيير المنفذ يحتاج إعادة تشغيل البرنامج' };
    } catch (err) { return { success: false, error: err.message }; }
  });
  ipcMain.handle('v14:appQr', async (_, which) => {
    try {
      const i = appHostInfo();
      const tunnelUrl = (which !== 'customer' && global.__workerTunnelUrl) ? String(global.__workerTunnelUrl).replace(/\/+$/, '') : null;
      const base = tunnelUrl || i.url;
      return { success: true, data: await require('qrcode').toDataURL(base + (which === 'customer' ? '/customer.html' : '/worker.html'), { margin: 1, width: 200 }) };
    }
    catch (err) { return { success: false, error: err.message }; }
  });
  // ─── تطبيق صاحب المحل ────────────────────────────────────────────────────
  // كود الربط بيتولد هنا (على جهاز المحل) وبس، وصالح 15 دقيقة ولمرة واحدة.
  // توكن صاحب المحل للسحابة: بيتولد هنا ويتخزن محلياً، والسحابة بتحتفظ بهاشه
  // بس. بيسمح بقراءة الطلبات والعملاء من بره المحل، ومابيسمحش بأي كتابة.
  const ownerCloudConfig = () => {
    try {
      const cfg = Object.fromEntries(db.prepare('SELECT key, value FROM sync_config').all().map(r => [r.key, r.value]));
      const tok = db.prepare("SELECT value FROM app_config WHERE key = 'owner_cloud_token'").get();
      return {
        url: String(cfg.cloud_url || '').replace(/\/+$/, ''),
        anonKey: cfg.anon_key || '',
        shopId: cfg.shop_id || '',
        token: tok ? String(tok.value || '') : '',
        configured: !!(cfg.cloud_url && cfg.anon_key && cfg.shop_id && cfg.sync_token)
      };
    } catch (e) { return { url: '', anonKey: '', shopId: '', token: '', configured: false }; }
  };
  const pushOwnerTokenToCloud = async (ownerToken) => {
    try {
      const cfg = ownerCloudConfig();
      if (!cfg.configured || !global.__cloudSync || typeof global.__cloudSync.call !== 'function') return { ok: false, error: 'السحابة مش متظبطة' };
      const syncToken = db.prepare("SELECT value FROM sync_config WHERE key = 'sync_token'").get();
      const res = await global.__cloudSync.call('shop_owner_token_set', {
        p_shop: cfg.shopId, p_token: syncToken ? String(syncToken.value || '') : '', p_owner: ownerToken
      });
      return { ok: !!(res && res.ok), error: res && res.error };
    } catch (e) { return { ok: false, error: e.message }; }
  };
  const ensureOwnerCloudToken = async () => {
    let tok = db.prepare("SELECT value FROM app_config WHERE key = 'owner_cloud_token'").get();
    let value = tok ? String(tok.value || '') : '';
    if (!value) {
      value = require('crypto').randomBytes(24).toString('hex');
      db.prepare("INSERT INTO app_config (key, value) VALUES ('owner_cloud_token', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(value);
    }
    // كل مرة بنتأكد إن السحابة عندها الهاش الصح (لو اتولدت وهي أوفلاين).
    const pushed = await pushOwnerTokenToCloud(value);
    return { token: value, pushed: pushed.ok, error: pushed.error };
  };
  ipcMain.handle('v14:ownerCloudToken', async () => {
    try {
      requirePerm('settings.edit');
      const r = await ensureOwnerCloudToken();
      const cfg = ownerCloudConfig();
      return { success: true, data: { configured: cfg.configured, pushed: r.pushed, error: r.error || null } };
    } catch (err) { return { success: false, error: err.message }; }
  });
  ipcMain.handle('v14:ownerQr', async () => {
    try {
      requirePerm('settings.view');
      const owner = require('./owner-app');
      // كود الربط المحلي + توكن السحابة (لو السحابة متظبطة) في نفس الفتحة.
      let cloud = { configured: false, pushed: false };
      try { cloud = await ensureOwnerCloudToken(); } catch (e) {}
      const info = owner.createPairToken(db);
      const hostInfo = appHostInfo();
      const tunnelUrl = global.__workerTunnelUrl ? String(global.__workerTunnelUrl).replace(/\/+$/, '') : null;
      const base = tunnelUrl || hostInfo.url;
      const path = '/owner.html?pair=' + encodeURIComponent(info.token);
      const url = base + path;
      const lanUrl = hostInfo.url + path;
      const QR = require('qrcode');
      const qrDataUrl = await QR.toDataURL(url, { margin: 1, width: 260 });
      const lanQrDataUrl = lanUrl === url ? qrDataUrl : await QR.toDataURL(lanUrl, { margin: 1, width: 260 });
      const cfg = ownerCloudConfig();
      return { success: true, data: { ...info, url, lanUrl, qrDataUrl, lanQrDataUrl, base, viaTunnel: !!tunnelUrl,
        status: owner.ownerStatus(db), cloud: { configured: cfg.configured, tokenReady: !!cfg.token, pushed: !!cloud.pushed } } };
    } catch (err) { return { success: false, error: err.message }; }
  });
  ipcMain.handle('v14:ownerStatus', () => {
    try { requirePerm('settings.view'); return { success: true, data: require('./owner-app').ownerStatus(db) }; }
    catch (err) { return { success: false, error: err.message }; }
  });
  ipcMain.handle('v14:ownerUnpair', async () => {
    try {
      requirePerm('settings.edit');
      const data = require('./owner-app').unpair(db);
      // فك الربط بيقفل النسخة السحابية كمان، مش الموبايل المحلي بس.
      try {
        const cfg = ownerCloudConfig();
        const syncToken = db.prepare("SELECT value FROM sync_config WHERE key = 'sync_token'").get();
        if (cfg.configured && global.__cloudSync && typeof global.__cloudSync.call === 'function') {
          await global.__cloudSync.call('shop_owner_token_clear', { p_shop: cfg.shopId, p_token: syncToken ? String(syncToken.value || '') : '' });
        }
      } catch (e) {}
      db.prepare("DELETE FROM app_config WHERE key = 'owner_cloud_token'").run();
      return { success: true, data };
    } catch (err) { return { success: false, error: err.message }; }
  });
  // Read-only: whether the local server is up, and how many phones have talked
  // to it, by kind. Counts and kinds only: the settings screen has no business
  // naming the shop's customers or tailors, so no name ever leaves this query.
  ipcMain.handle('v14:appDevices', () => {
    try {
      requirePerm('settings.view');
      const listening = !!(global.__v14Api && global.__v14Api.listening);
      // One device, not one login: every sign-in writes a new session token, so
      // the same phone showed up twice with the same minute.
      const rows = db.prepare(`
        SELECT s.kind,
               COUNT(DISTINCT s.kind || ':' || COALESCE(s.employee_id, -1) || ':' || COALESCE(s.customer_id, -1)) AS devices,
               COUNT(*) AS sessions,
               MAX(s.last_seen) AS last_seen
        FROM app_sessions s
        GROUP BY s.kind
        ORDER BY last_seen DESC`).all();
      return { success: true, data: { listening, kinds: rows } };
    } catch (err) { return { success: false, error: err.message }; }
  });
  ipcMain.handle('v14:loyaltyLadder', (_, customerId) => {
    try {
      const lad = require('./redesign-v14').ladderFor(getDb(appRef), Number(customerId));
      return { success: true, data: lad };
    } catch (err) { return { success: false, error: err.message }; }
  });
  ipcMain.handle('v14:loyaltyGet', () => {
    try { return { success: true, data: require('./redesign-v14').getLoyaltySettings(db) }; }
    catch (err) { return { success: false, error: err.message }; }
  });
  ipcMain.handle('v14:loyaltySave', (_, data) => {
    try {
      requirePerm('loyalty.manage');
      db.transaction(() => {
        db.prepare('UPDATE loyalty_settings SET enabled = ?, egp_per_point = ? WHERE id = 1')
          .run(data.enabled ? 1 : 0, Math.max(1, Number(data.egp_per_point) || 10));
        db.prepare('DELETE FROM loyalty_tiers').run();
        const ins = db.prepare('INSERT INTO loyalty_tiers (points_required, discount_percent) VALUES (?, ?)');
        for (const t of data.tiers || []) {
          const pts = Math.floor(Number(t.points_required)), pct = Number(t.discount_percent);
          if (pts > 0 && pct > 0 && pct <= 100) ins.run(pts, pct);
        }
      })();
      return { success: true };
    } catch (err) { return { success: false, error: err.message }; }
  });

  // ─── Save return (transaction) ────────────────────────────────────────────
  ipcMain.handle('db:saveReturn', (_, returnData, returnItems) => {
    try {
      requirePerm('invoice.return');
      const saveReturnTx = db.transaction(() => {
        const retStmt = db.prepare(`
          INSERT INTO returns (original_invoice_id, employee_id, return_date, total_returned, notes, shift_id)
          VALUES (?, ?, ?, ?, ?, ?)
        `);
        const retInfo = retStmt.run(
          returnData.original_invoice_id,
          returnData.employee_id || currentSession.employeeId || null,
          getBusinessDate(),
          returnData.total_returned || 0,
          returnData.notes || null,
          currentSession.shiftId || null
        );
        const returnId = retInfo.lastInsertRowid;

        // Calculate return ratio from original invoice to ensure accuracy
        const invStmt = db.prepare(`SELECT customer_id, subtotal, net_total, remaining, amount_paid, treasury_type FROM invoices WHERE id = ?`);
        const invInfo = invStmt.get(returnData.original_invoice_id);
        if (!invInfo) throw new Error('Original invoice not found');

        let ratio = 1;
        if (invInfo.subtotal > 0) {
          ratio = invInfo.net_total / invInfo.subtotal;
        }

        let calculatedTotalReturned = 0;

        const itemStmt = db.prepare(`
          INSERT INTO return_items (return_id, invoice_item_id, product_name, quantity_returned,
            price_before_discount, item_discount, price_after_discount, total)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `);
        for (const item of returnItems) {
          // Calculate item total using ratio
          const unitPrice = item.price_before_discount - (item.item_discount || 0);
          // Money is kept to the piaster: the discount ratio makes a raw float
          // (60 x 250/270 = 55.5555...), and that float used to reach the returns
          // table, the treasury and the reports as it was.
          const itemTotal = Math.round((unitPrice * item.quantity_returned) * ratio * 100) / 100;
          calculatedTotalReturned = Math.round((calculatedTotalReturned + itemTotal) * 100) / 100;

          itemStmt.run(
            returnId,
            item.invoice_item_id || null,
            item.product_name || '',
            item.quantity_returned || 1,
            item.price_before_discount || 0,
            item.item_discount || 0,
            unitPrice,
            itemTotal
          );
        }

        // Update total_returned in returns table
        db.prepare('UPDATE returns SET total_returned = ? WHERE id = ?').run(calculatedTotalReturned, returnId);

        // V14: reverse earned points in proportion to the returned value
        if (invInfo.customer_id && invInfo.net_total > 0) {
          const pe = db.prepare('SELECT points_earned FROM invoices WHERE id = ?').get(returnData.original_invoice_id);
          const rev = Math.min(pe?.points_earned || 0, Math.floor((pe?.points_earned || 0) * Math.min(1, calculatedTotalReturned / invInfo.net_total)));
          if (rev > 0) require('./redesign-v14').addLedger(db, invInfo.customer_id, returnData.original_invoice_id, 'reverse', -rev, 'مرتجع');
        }

        // Update original invoice's remaining and is_returned flag only
        const remainingDebt = invInfo ? (invInfo.remaining || 0) : 0;
        const originalTreasury = invInfo ? (invInfo.treasury_type || 'الخزينة') : 'الخزينة';
        
        let cashRefund = calculatedTotalReturned;
        let newRemaining = remainingDebt;
        
        if (remainingDebt > 0) {
          cashRefund = Math.max(0, calculatedTotalReturned - remainingDebt);
          newRemaining = Math.max(0, remainingDebt - calculatedTotalReturned);
        }

        const debtCancelled = remainingDebt - newRemaining;
        if (invInfo.customer_id && debtCancelled > 0) {
          db.prepare('UPDATE customers SET current_balance = MAX(0, current_balance - ?) WHERE id = ?')
            .run(debtCancelled, invInfo.customer_id);
        }

        const qtyCheck = db.prepare(`
          SELECT 
            (SELECT SUM(quantity) FROM invoice_items WHERE invoice_id = ?) as total_orig,
            (SELECT SUM(ri.quantity_returned) 
             FROM return_items ri 
             JOIN returns r ON ri.return_id = r.id 
             WHERE r.original_invoice_id = ?) as total_ret
        `).get(returnData.original_invoice_id, returnData.original_invoice_id);
        
        const isFullyReturned = (qtyCheck.total_orig > 0 && qtyCheck.total_orig <= qtyCheck.total_ret) ? 1 : 0;

        db.prepare(`UPDATE invoices SET is_returned = ?, remaining = ? WHERE id = ?`)
          .run(isFullyReturned, newRemaining, returnData.original_invoice_id);

        // Refund to treasury ONLY for cash refund
        // Use user-selected treasury_type if provided, otherwise fall back to original invoice treasury
        const refundTreasury = returnData.treasury_type || originalTreasury;
        if (cashRefund > 0) {
          addTreasuryEntry('مصروف', `مرتجع نقدي لفاتورة رقم ${returnData.original_invoice_id}`,
            cashRefund, refundTreasury);
        }

        return returnId;
      });

      const result = saveReturnTx();
      return { success: true, data: result };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  // ─── Pay Invoice Remaining ────────────────────────────────────────────────
  ipcMain.handle('db:payInvoiceRemaining', (_, invoiceId, amount, safeType) => {
    try {
      const payTx = db.transaction(() => {
        db.prepare(`
          UPDATE invoices
          SET amount_paid = amount_paid + ?, remaining = MAX(0, remaining - ?)
          WHERE id = ?
        `).run(amount, amount, invoiceId);

        const inv = db.prepare('SELECT invoice_number, customer_id, remaining FROM invoices WHERE id = ?').get(invoiceId);

        addTreasuryEntry('إيراد', `سداد مديونية فاتورة ${inv.invoice_number}`, amount, safeType || 'الخزينة');

        if (inv.customer_id) {
          db.prepare('UPDATE customers SET current_balance = current_balance - ? WHERE id = ?').run(amount, inv.customer_id);
        }

        return true;
      });
      payTx();
      return { success: true };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  // ─── Reverse Payment (Admin) ────────────────────────────────────────────────
  ipcMain.handle('db:reversePayment', (_, invoiceId, amountToReverse) => {
    try {
      requirePerm('invoice.return');
      const reverseTx = db.transaction(() => {
        const inv = db.prepare('SELECT invoice_number, customer_id, remaining, amount_paid, treasury_type FROM invoices WHERE id = ?').get(invoiceId);
        if (!inv) throw new Error('الفاتورة غير موجودة');

        const newPaid = Math.max(0, inv.amount_paid - amountToReverse);
        const newRemaining = inv.remaining + amountToReverse;

        db.prepare(`
          UPDATE invoices
          SET amount_paid = ?, remaining = ?
          WHERE id = ?
        `).run(newPaid, newRemaining, invoiceId);

        addTreasuryEntry('مصروف', `إرجاع تسديد خاطئ لفاتورة ${inv.invoice_number}`, amountToReverse, inv.treasury_type || 'الخزينة');

        if (inv.customer_id) {
          db.prepare('UPDATE customers SET current_balance = current_balance + ? WHERE id = ?').run(amountToReverse, inv.customer_id);
        }

        return true;
      });
      reverseTx();
      return { success: true };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  // ─── Update Invoice Status ──────────────────────────────────────────────────
  ipcMain.handle('db:updateInvoiceStatus', (_, invoiceId, status) => {
    try {
      requirePerm('invoice.edit');
      db.prepare('UPDATE invoices SET status = ? WHERE id = ?').run(status, invoiceId);
      try {
        const syncCloud = require('./sync-cloud');
        syncCloud.markWorkIfNeeded(db, invoiceId, status);
        syncCloud.markReadyIfNeeded(db, invoiceId, status);
        syncCloud.markDeliveredIfNeeded(db, invoiceId, status);
      } catch (notifyErr) {
        console.warn('[sync] status hook skipped:', notifyErr.message);
      }
      return { success: true };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  // ─── Update Invoice Tailor (Protected by 6-digit PIN) ──────────────────────
  ipcMain.handle('db:updateInvoiceTailor', (_, { invoiceId, newTailorId, pin }) => {
    try {
      requirePerm('invoice.tailor');
      // 1. فحص رمز الأمان المكون من 6 أرقام
      const settings = db.prepare('SELECT tailor_change_pin FROM company_settings WHERE id = 1').get();
      const expectedPin = settings?.tailor_change_pin || '123456';
      const cleanInputPin = String(pin || '').trim();

      if (cleanInputPin !== String(expectedPin).trim()) {
        return { success: false, error: 'رمز المرور غير صحيح! يرجى إدخال الرمز المكون من 6 أرقام المصرح به.' };
      }

      // 2. التحقق من وجود الفاتورة
      const invoice = db.prepare('SELECT id, invoice_number, tailor_id, net_total FROM invoices WHERE id = ?').get(invoiceId);
      if (!invoice) {
        return { success: false, error: 'الفاتورة المطلوبة غير موجودة في قاعدة البيانات' };
      }

      // 3. التحقق من الخياط الجديد
      const newTailor = db.prepare('SELECT id, name FROM employees WHERE id = ?').get(newTailorId);
      if (!newTailor) {
        return { success: false, error: 'الخياط المحدد غير موجود في قائمة الموظفين' };
      }

      const oldTailor = invoice.tailor_id ? db.prepare('SELECT id, name FROM employees WHERE id = ?').get(invoice.tailor_id) : null;

      if (Number(invoice.tailor_id) === Number(newTailorId)) {
        return { success: false, error: `الفاتورة مسندة بالفعل للخياط (${newTailor.name})` };
      }

      // 4. تحديث الخياط داخل transaction وتسجيل في audit_log
      const updateTx = db.transaction(() => {
        db.prepare('UPDATE invoices SET tailor_id = ? WHERE id = ?').run(newTailorId, invoiceId);
        logAudit('CHANGE_INVOICE_TAILOR', 'invoices', invoiceId,
          { tailor_id: invoice.tailor_id, tailor_name: oldTailor?.name || 'غير محدد' },
          { tailor_id: newTailorId, tailor_name: newTailor.name }
        );
      });
      updateTx();

      // The invoice has to leave one craftsman's phone and appear on the other's
      // at once. Both phones get the event: the old one refetches and the
      // invoice is gone from it, the new one refetches and it is there. Without
      // this, an open app kept showing a copy that no longer belonged to it.
      try {
        const api = require('../api-server');
        api.pushTailor(newTailorId, 'invoice', { invoice_number: invoice.invoice_number, moved: true });
        if (invoice.tailor_id) api.pushTailor(invoice.tailor_id, 'invoice', { invoice_number: invoice.invoice_number, moved: true, dropped: true });
      } catch (e) {}

      return {
        success: true,
        message: `تم تحويل الفاتورة رقم (${invoice.invoice_number}) بنجاح من الخياط (${oldTailor?.name || 'غير محدد'}) إلى الخياط (${newTailor.name})، وتم تحديث الحسابات والمرتبات فوراً.`,
        oldTailorName: oldTailor?.name || 'غير محدد',
        newTailorName: newTailor.name
      };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  // ─── Salary payment (transaction) ─────────────────────────────────────────
  ipcMain.handle('db:paySalary', (_, salaryData) => {
    try {
      requirePerm('finance.salaries');
      const payTx = db.transaction(() => {
        const stmt = db.prepare(`
          INSERT INTO salary_payments (employee_id, month, gross_salary, total_advances,
            deductions, incentives, net_salary, paid_by)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `);
        const info = stmt.run(
          salaryData.employee_id,
          salaryData.month,
          salaryData.gross_salary,
          salaryData.total_advances || 0,
          salaryData.deductions || 0,
          salaryData.incentives || 0,
          salaryData.net_salary,
          currentSession.employeeId || salaryData.paid_by || null
        );

        // Mark advances for this month as paid
        db.prepare(`
          UPDATE advances 
          SET paid_back = 1 
          WHERE employee_id = ? AND strftime('%Y-%m', date) = ? AND paid_back = 0
        `).run(salaryData.employee_id, salaryData.month);

        // دعم تقسيم الصرف بين الخزائن (الخزينة النقدية، فودافون كاش، إنستا باي)
        const cashAmount = salaryData.cash_amount || 0;
        const vodafoneAmount = salaryData.vodafone_amount || 0;
        const instapayAmount = salaryData.instapay_amount || 0;

        if (cashAmount > 0) {
          addTreasuryEntry('مصروف', `راتب موظف - ${salaryData.month}`, cashAmount, 'الخزينة');
        }
        if (vodafoneAmount > 0) {
          addTreasuryEntry('مصروف', `راتب موظف - ${salaryData.month}`, vodafoneAmount, 'فودافون كاش');
        }
        if (instapayAmount > 0) {
          addTreasuryEntry('مصروف', `راتب موظف - ${salaryData.month}`, instapayAmount, 'إنستا باي');
        }
        // fallback لو مفيش تقسيم
        if (cashAmount === 0 && vodafoneAmount === 0 && instapayAmount === 0) {
          addTreasuryEntry('مصروف', `راتب موظف - ${salaryData.month}`, salaryData.net_salary, salaryData.treasury_type || 'الخزينة');
        }

        logAudit('pay_salary', 'salary_payments', info.lastInsertRowid, null, salaryData);

        return info.lastInsertRowid;
      });

      const result = payTx();
      return { success: true, data: result };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  // ─── Reverse Salary payment (transaction) ─────────────────────────────────
  ipcMain.handle('db:reverseSalaryPayment', (_, employeeId, month) => {
    try {
      requirePerm('finance.salaries');
      const reverseTx = db.transaction(() => {
        const payments = db.prepare('SELECT * FROM salary_payments WHERE employee_id = ? AND month = ?').all(employeeId, month);
        if (!payments || payments.length === 0) {
          throw new Error('لا يوجد صرف راتب مسجل لهذا الموظف في هذا الشهر');
        }

        for (const p of payments) {
          // Look up audit log to find exact cash/vodafone/instapay split
          const audit = db.prepare(`SELECT new_value FROM audit_log WHERE action = 'pay_salary' AND table_name = 'salary_payments' AND record_id = ?`).get(p.id);
          let cashAmount = 0;
          let vodafoneAmount = 0;
          let instapayAmount = 0;
          let fallbackNet = p.net_salary;
          let hasAudit = false;

          if (audit && audit.new_value) {
            try {
              const salaryData = JSON.parse(audit.new_value);
              cashAmount = salaryData.cash_amount || 0;
              vodafoneAmount = salaryData.vodafone_amount || 0;
              instapayAmount = salaryData.instapay_amount || 0;
              hasAudit = true;
            } catch (e) {}
          }

          if (hasAudit && (cashAmount > 0 || vodafoneAmount > 0 || instapayAmount > 0)) {
            if (cashAmount > 0) addTreasuryEntry('إيراد', `إلغاء صرف راتب موظف - ${month}`, cashAmount, 'الخزينة');
            if (vodafoneAmount > 0) addTreasuryEntry('إيراد', `إلغاء صرف راتب موظف - ${month}`, vodafoneAmount, 'فودافون كاش');
            if (instapayAmount > 0) addTreasuryEntry('إيراد', `إلغاء صرف راتب موظف - ${month}`, instapayAmount, 'إنستا باي');
          } else {
            // Fallback if no specific split recorded
            addTreasuryEntry('إيراد', `إلغاء صرف راتب موظف - ${month}`, fallbackNet, 'الخزينة');
          }

          // Revert advances
          db.prepare(`
            UPDATE advances 
            SET paid_back = 0 
            WHERE employee_id = ? AND strftime('%Y-%m', date) = ? AND paid_back = 1
          `).run(employeeId, month);

          // Delete the payment record
          db.prepare('DELETE FROM salary_payments WHERE id = ?').run(p.id);
          logAudit('reverse_salary', 'salary_payments', p.id, p, null);
        }
        return true;
      });

      reverseTx();
      return { success: true };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  // ─── Company settings ─────────────────────────────────────────────────────
  ipcMain.handle('db:getSettings', () => {
    try {
      const settings = db.prepare('SELECT * FROM company_settings WHERE id = 1').get();
      if (settings) {
        delete settings.tailor_change_pin;
      }
      return { success: true, data: settings };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  ipcMain.handle('db:updateSettings', (_, data) => {
    try {
      requirePerm('settings.edit');
      db.prepare(`
        UPDATE company_settings SET
          company_name = ?, address = ?, phone = ?, logo_path = ?,
          tax_number = ?, receipt_footer = ?, receipt_notes = ?,
          show_tailor_name = ?, show_customer_phone = ?, currency = ?,
          prevent_cashier_price_edit = ?,
          cashier_hide_reports = ?, cashier_hide_hr = ?, cashier_prevent_returns = ?,
          cashier_hide_finance = ?, cashier_prevent_discount = ?, cashier_prevent_settings = ?,
          wa_phone1 = ?, wa_phone2 = ?,
          wa_tpl_invoice_confirm = ?, wa_tpl_order_ready = ?, wa_tpl_delivered = ?,
          wa_tpl_full_payment = ?, wa_tpl_partial_payment = ?,
          admin_wa_phone = ?,
          report_save_path = ?,
          day_cutoff_hour = ?,
          default_turnaround_hours = ?,
          instapay_ipa = ?, wallet_number = ?, wallet_name = ?, paper_width_mm = ?, print_width_mm = ?,
          receipt_printer = ?,
          tailor_change_pin = COALESCE(?, tailor_change_pin)
        WHERE id = 1
      `).run(
        data.company_name, data.address, data.phone, data.logo_path || null,
        data.tax_number, data.receipt_footer, data.receipt_notes || '',
        data.show_tailor_name ? 1 : 0, data.show_customer_phone ? 1 : 0,
        data.currency || 'جنيه',
        data.prevent_cashier_price_edit ? 1 : 0,
        data.cashier_hide_reports ? 1 : 0,
        data.cashier_hide_hr ? 1 : 0,
        data.cashier_prevent_returns ? 1 : 0,
        data.cashier_hide_finance ? 1 : 0,
        data.cashier_prevent_discount ? 1 : 0,
        data.cashier_prevent_settings ? 1 : 0,
        data.wa_phone1 || '',
        data.wa_phone2 || '',
        data.wa_tpl_invoice_confirm || '',
        data.wa_tpl_order_ready || '',
        data.wa_tpl_delivered || '',
        data.wa_tpl_full_payment || '',
        data.wa_tpl_partial_payment || '',
        data.admin_wa_phone || '',
        data.report_save_path || '',
        parseInt(data.day_cutoff_hour || 0, 10),
        Math.min(720, Math.max(1, parseInt(data.default_turnaround_hours, 10) || 48)),
        String(data.instapay_ipa || '').trim(),
        String(data.wallet_number || '').trim(),
        String(data.wallet_name || '').trim(),
        ([58, 80, 82].indexOf(parseInt(data.paper_width_mm, 10)) >= 0 ? parseInt(data.paper_width_mm, 10) : 80),
        Math.min(78, Math.max(0, parseInt(data.print_width_mm, 10) || 0)),
        String(data.receipt_printer || '').trim(),
        data.tailor_change_pin ? String(data.tailor_change_pin).trim() : null
      );
      logAudit('update_settings', 'company_settings', 1, null, data);
      return { success: true };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  // تغيير رمز أمان تعديل الخياط مع التحقق من الرمز القديم
  ipcMain.handle('db:changeTailorPin', (_, { oldPin, newPin }) => {
    try {
      requirePerm('settings.edit');
      const current = db.prepare('SELECT tailor_change_pin FROM company_settings WHERE id = 1').get();
      const actualPin = (current && current.tailor_change_pin) ? String(current.tailor_change_pin).trim() : '123456';

      const cleanOld = String(oldPin || '').trim();
      const cleanNew = String(newPin || '').trim();

      if (!cleanOld) {
        return { success: false, error: 'يرجى إدخال الرمز السري الحالي (القديم)' };
      }

      if (cleanOld !== actualPin) {
        return { success: false, error: 'الرمز السري الحالي (القديم) غير صحيح!' };
      }

      if (!cleanNew || cleanNew.length !== 6 || !/^\d{6}$/.test(cleanNew)) {
        return { success: false, error: 'يجب أن يتكون الرمز الجديد من 6 أرقام بالضبط (0-9)' };
      }

      if (cleanOld === cleanNew) {
        return { success: false, error: 'الرمز الجديد مطابق للرمز الحالي، يرجى اختيار رمز جديد مختلف' };
      }

      db.prepare('UPDATE company_settings SET tailor_change_pin = ? WHERE id = 1').run(cleanNew);
      logAudit('update_tailor_change_pin', 'company_settings', 1, null, { tailor_change_pin: '******' });
      return { success: true, message: 'تم تغيير رمز الأمان بنجاح' };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  // حفظ رمز مرور تغيير الخياط بشكل منفصل ومباشر (توافق خلفي)
  ipcMain.handle('db:saveTailorChangePin', (_, pin) => {
    try {
      requirePerm('settings.edit');
      const cleanPin = String(pin || '').trim();
      if (!cleanPin || cleanPin.length !== 6 || !/^\d{6}$/.test(cleanPin)) {
        return { success: false, error: 'يجب أن يتكون رمز المرور من 6 أرقام بالضبط (0-9)' };
      }
      db.prepare('UPDATE company_settings SET tailor_change_pin = ? WHERE id = 1').run(cleanPin);
      logAudit('update_tailor_change_pin', 'company_settings', 1, null, { tailor_change_pin: '******' });
      return { success: true };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  // ─── User management (admin only) ─────────────────────────────────────────
  ipcMain.handle('users:list', () => {
    try {
      requirePerm('users.manage');
      const users = db.prepare(`
        SELECT u.id, u.employee_id, u.username, u.role, u.is_active, u.last_login, u.created_at,
               e.name as employee_name
        FROM users u
        LEFT JOIN employees e ON u.employee_id = e.id
        ORDER BY u.id
      `).all();
      return { success: true, data: users };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  ipcMain.handle('users:create', (_, userData) => {
    try {
      requirePerm('users.manage');
      const hash = bcrypt.hashSync(userData.password, 10);
      const result = db.prepare(`
        INSERT INTO users (employee_id, username, password_hash, role, is_active)
        VALUES (?, ?, ?, ?, 1)
      `).run(userData.employee_id || null, userData.username, hash, userData.role || 'cashier');
      logAudit('create_user', 'users', result.lastInsertRowid, null, { username: userData.username, role: userData.role });
      return { success: true, data: result.lastInsertRowid };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  ipcMain.handle('users:toggleActive', (_, userId) => {
    try {
      requirePerm('users.manage');
      const user = db.prepare('SELECT is_active, username FROM users WHERE id = ?').get(userId);
      if (!user) return { success: false, error: 'المستخدم غير موجود' };
      const newStatus = user.is_active ? 0 : 1;
      db.prepare('UPDATE users SET is_active = ? WHERE id = ?').run(newStatus, userId);
      logAudit('toggle_user', 'users', userId, { is_active: user.is_active }, { is_active: newStatus });
      return { success: true, data: newStatus };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  ipcMain.handle('users:resetPassword', (_, userId, newPassword) => {
    try {
      requirePerm('users.manage');
      const hash = bcrypt.hashSync(newPassword, 10);
      db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hash, userId);
      logAudit('reset_password', 'users', userId, null, null);
      return { success: true };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  ipcMain.handle('users:setRole', (_, userId, newRole) => {
    try {
      requirePerm('users.manage');
      const role = roles.normalizeRole(newRole);
      if (!roles.ROLE_CAPS[role]) return { success: false, error: 'الدور غير معروف' };
      const user = db.prepare('SELECT id, username, role FROM users WHERE id = ?').get(userId);
      if (!user) return { success: false, error: 'المستخدم غير موجود' };
      // The shop must always keep one owner who can get back in.
      if (roles.normalizeRole(user.role) === 'owner' && role !== 'owner') {
        const owners = db.prepare("SELECT COUNT(*) AS n FROM users WHERE is_active = 1 AND (role = 'owner' OR role = 'admin')").get();
        if (Number(owners.n) <= 1) return { success: false, error: 'لازم يفضل مالك واحد على الأقل للمحل' };
      }
      db.prepare('UPDATE users SET role = ? WHERE id = ?').run(role, userId);
      logAudit('change_role', 'users', userId, { role: user.role }, { role }, 'تغيير صلاحية ' + user.username + ' إلى ' + roles.roleLabel(role));
      return { success: true, data: role };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  // ─── Audit log ────────────────────────────────────────────────────────────
  // Read-only by construction: there is no update or delete path here, and the
  // database refuses one anyway.
  ipcMain.handle('audit:list', (_, filters) => {
    try {
      requirePerm('audit.view');
      const f = filters || {};
      const where = [];
      const params = [];
      if (f.from) { where.push('date(a.created_at) >= date(?)'); params.push(f.from); }
      if (f.to) { where.push('date(a.created_at) <= date(?)'); params.push(f.to); }
      if (f.userId) { where.push('a.user_id = ?'); params.push(Number(f.userId)); }
      if (f.action) { where.push('a.action = ?'); params.push(f.action); }
      if (f.q) {
        where.push('(COALESCE(a.note,\'\') LIKE ? OR COALESCE(a.actor_name,\'\') LIKE ? OR a.action LIKE ? OR COALESCE(a.new_value,\'\') LIKE ?)');
        const q = '%' + f.q + '%';
        params.push(q, q, q, q);
      }
      const limit = Math.min(Math.max(Number(f.limit) || 200, 1), 1000);
      const sql = `SELECT a.id, a.created_at, a.action, a.table_name, a.record_id,
                          a.old_value, a.new_value, a.note,
                          COALESCE(a.actor_name, e.name, u.username, 'النظام') AS actor,
                          COALESCE(a.actor_role, u.role, '') AS role
                   FROM audit_log a
                   LEFT JOIN users u ON u.id = a.user_id
                   LEFT JOIN employees e ON e.id = u.employee_id
                   ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
                   ORDER BY a.id DESC
                   LIMIT ${limit}`;
      const rows = db.prepare(sql).all(...params);
      const total = db.prepare(`SELECT COUNT(*) AS n FROM audit_log a ${where.length ? 'WHERE ' + where.join(' AND ') : ''}`).get(...params);
      if (!maySeePay()) rows.forEach(stripPayFromAuditRow);
      return { success: true, data: { rows, total: Number(total.n) } };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  // ─── The craftsman's own work ─────────────────────────────────────────────
  // No tailor id comes from the window: it is the employee behind the login, so
  // there is no argument to tamper with.
  ipcMain.handle('mywork:list', (_, status) => {
    try {
      requirePerm('mywork.view');
      if (!currentSession.employeeId) {
        return { success: false, error: 'الحساب ده مش مربوط بموظف، فمفيش شغل يتعرض. كلّم صاحب المحل.' };
      }
      const params = [currentSession.employeeId];
      let where = 'i.tailor_id = ?';
      if (status) { where += ' AND i.status = ?'; params.push(String(status)); }
      const rows = db.prepare(`
        SELECT i.id, i.invoice_number, i.invoice_date, i.pickup_at, i.status,
               c.name AS customer_name, c.phone AS customer_phone,
               (SELECT GROUP_CONCAT(ii.service_name || ' ×' || ii.quantity, ' ، ')
                  FROM invoice_items ii WHERE ii.invoice_id = i.id) AS items
          FROM invoices i
          LEFT JOIN customers c ON c.id = i.customer_id
         WHERE ${where}
         ORDER BY COALESCE(NULLIF(TRIM(i.pickup_at), ''), i.invoice_date) ASC, i.id DESC
         LIMIT 300`).all(...params);
      return { success: true, data: rows };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  // ─── Importing a shop's customer list from a spreadsheet ─────────────────
  // The file is read again on commit, not taken from the window, so what is
  // imported is what is in the file.
  ipcMain.handle('import:preview', (_, filePath) => {
    try {
      requirePerm('customers.edit');
      return { success: true, data: buildCustomerImport(filePath) };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  ipcMain.handle('import:commit', (_, filePath) => {
    try {
      requirePerm('customers.edit');
      const rows = buildCustomerImport(filePath);
      const fresh = rows.filter(r => r.status === 'new');
      if (!fresh.length) {
        return { success: true, data: { inserted: 0, skipped: rows.length, rows } };
      }
      const cols = db.prepare('PRAGMA table_info(customers)').all().map(c => c.name);
      const hasAddress = cols.indexOf('address') >= 0;
      const hasNotes = cols.indexOf('notes') >= 0;
      const sql = `INSERT INTO customers (name, phone, phone_norm, opening_balance, current_balance${hasAddress ? ', address' : ''}${hasNotes ? ', notes' : ''})
                   VALUES (?, ?, ?, ?, ?${hasAddress ? ', ?' : ''}${hasNotes ? ', ?' : ''})`;
      const stmt = db.prepare(sql);
      const tx = db.transaction(() => {
        for (const r of fresh) {
          const args = [r.name, r.phone, r.phone, Number(r.balance) || 0, Number(r.balance) || 0];
          if (hasAddress) args.push(r.address || null);
          if (hasNotes) args.push(null);
          stmt.run(...args);
        }
      });
      tx();
      logAudit('import_customers', 'customers', null, null,
        { file: path.basename(String(filePath)), inserted: fresh.length, skipped: rows.length - fresh.length },
        'استيراد ' + fresh.length + ' عميل من ملف');
      return { success: true, data: { inserted: fresh.length, skipped: rows.length - fresh.length, rows } };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  ipcMain.handle('audit:facets', () => {
    try {
      requirePerm('audit.view');
      const people = db.prepare(`SELECT u.id, COALESCE(e.name, u.username) AS name, u.username, u.role
        FROM users u LEFT JOIN employees e ON e.id = u.employee_id ORDER BY name`).all();
      const actions = db.prepare(`SELECT action, COUNT(*) AS n FROM audit_log GROUP BY action ORDER BY n DESC`).all();
      const first = db.prepare('SELECT MIN(created_at) AS first_at, COUNT(*) AS n FROM audit_log').get();
      return { success: true, data: { people, actions, firstAt: first.first_at, count: Number(first.n) } };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  // ─── Backup ───────────────────────────────────────────────────────────────
  ipcMain.handle('backup:create', async (_, backupType) => {
    try {
      requirePerm('backup.run');
      const result = await createBackup(backupType || 'يدوي');
      return result;
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  ipcMain.handle('backup:getExternalPath', () => {
    return { success: true, data: getExternalBackupPath() };
  });

  ipcMain.handle('backup:setExternalPath', (_, dir) => {
    return setExternalBackupPath(dir);
  });

  ipcMain.handle('backup:clearExternalPath', () => {
    return setExternalBackupPath(null);
  });

  ipcMain.handle('backup:list', () => {
    try {
      return listBackups();
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  // What is inside a file, before anyone commits to it.
  ipcMain.handle('backup:inspect', (_, filePath) => {
    try {
      requirePerm('backup.restore');
      return inspectBackupFile(filePath);
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  ipcMain.handle('backup:cloudList', async () => {
    try {
      requirePerm('backup.restore');
      const sync = global.__cloudSync;
      if (!sync || !sync.isEnabled || !sync.isEnabled()) {
        return { success: false, error: 'المزامنة مع السحابة مش مفعّلة' };
      }
      return await sync.listCloudBackups();
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  // Pull a cloud copy down and read it, so the confirmation can say what is in
  // it before anything is replaced. The downloaded file is what gets restored.
  ipcMain.handle('backup:cloudInspect', async (_, name) => {
    try {
      requirePerm('backup.restore');
      const sync = global.__cloudSync;
      if (!sync || !sync.isEnabled || !sync.isEnabled()) {
        return { success: false, error: 'المزامنة مع السحابة مش مفعّلة' };
      }
      const tmp = path.join(appRef.getPath('temp'), 'cloud-restore-' + Date.now() + '.db');
      const got = await sync.pullBackup(name, tmp);
      if (!got.success) return got;
      const check = inspectBackupFile(tmp);
      if (!check.success) return check;
      return { success: true, data: Object.assign({}, check.data, { tempPath: tmp, cloudName: name }) };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  ipcMain.handle('backup:restore', async (_, filePath) => {
    try {
      requirePerm('backup.restore');
      // Nothing replaces the shop's data until the file proves it opens.
      const check = inspectBackupFile(filePath);
      if (!check.success) return check;
      return await restoreFromFile(filePath, check.data);
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  // ─── Logo file copy ───────────────────────────────────────────────────────
  ipcMain.handle('settings:copyLogo', (_, sourcePath) => {
    try {
      requirePerm('settings.edit');
      const logoDir = path.join(appRef.getPath('userData'), 'assets', 'logo');
      if (!fs.existsSync(logoDir)) {
        fs.mkdirSync(logoDir, { recursive: true });
      }
      const ext = path.extname(sourcePath);
      const destPath = path.join(logoDir, `shop_logo${ext}`);
      fs.copyFileSync(sourcePath, destPath);
      return { success: true, data: destPath };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  // ─── Selective Reset ──────────────────────────────────────────────────────
  ipcMain.handle('db:selectiveReset', (_, options) => {
    try {
      requirePerm('reset.factory');
      return selectiveReset(options);
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  // ─── اسأل نظامك: أسئلة بالمصري على داتابيز المحل ─────────────────────────
  // الأرقام بتتقرا من نفس الداتابيز اللي الشاشات بتقرا منها، وكل إجابة بترجع
  // الاستعلام اللي جابها. الصلاحية هي صلاحية التقارير: نفس اللي بيشوف المبيعات
  // والحسابات هو اللي بيسأل، والكاشير ممنوع زي ما هو ممنوع من التقارير.
  // الصلاحية بتتحسب هنا من الدور والضبط بتاع المحل، وبتتنفذ قبل أي استعلام:
  // قاعدة الصفحة هي نفس صلاحية التقارير، وكل سؤال ليه صلاحية البيانات بتاعته
  // (مرتبات، حسابات، عملاء، شؤون موظفين، سجل عمليات…). يعني المانجر بيسأل عن
  // المبيعات والحسابات، ومش بيسأل عن مرتبات ولا خصومات، ومفيش استعلام بيتبني
  // أصلاً للسؤال المرفوض.
  ipcMain.handle('ask:question', (_, question) => {
    try {
      requirePerm('reports.view');
      const engine = require('./ask');
      return { success: true, data: engine.ask(db, String(question || ''), { can }) };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  ipcMain.handle('ask:suggest', () => {
    try {
      requirePerm('reports.view');
      const engine = require('./ask');
      return { success: true, data: engine.suggest(db, can) };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  // ─── Daily Report ─────────────────────────────────────────────────────────
  ipcMain.handle('db:getDailyReport', (_, date) => {
    return getDailyReport(date);
  });

  // ─── Income statement costs ───────────────────────────────────────────────
  // The payroll line is a pay figure, so for anyone who may not see pay it is
  // added into the expenses total here, before the numbers reach the window.
  // The statement stays arithmetically right without naming what anyone earns.
  ipcMain.handle('report:costTotals', (_, startDate, endDate, month) => {
    if (!currentSession.userId) {
      return { success: false, error: 'ACCESS_DENIED: لازم تسجل دخول الأول' };
    }
    if (roles.normalizeRole(currentSession.role) === 'craftsman') {
      return { success: false, error: 'ACCESS_DENIED: الحساب ده بيشوف شغله بس' };
    }
    try {
      const exp = db.prepare('SELECT COALESCE(SUM(amount),0) AS t FROM expenses WHERE date BETWEEN ? AND ?')
        .get(startDate, endDate);
      const expenses = (exp && exp.t) || 0;
      const sal = db.prepare('SELECT COALESCE(SUM(net_salary),0) AS t FROM salary_payments WHERE month = ?')
        .get(month);
      const salaries = (sal && sal.t) || 0;
      if (!maySeePay()) {
        return { success: true, data: { expenses: expenses + salaries, salaries: null } };
      }
      return { success: true, data: { expenses, salaries } };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  // ─── WhatsApp Messages & Chat IPC ─────────────────────────────────────────
  ipcMain.handle('db:getWhatsAppConversations', (_, searchQuery) => {
    return getWhatsAppConversations(searchQuery);
  });

  ipcMain.handle('db:getWhatsAppMessages', (_, phone) => {
    return getWhatsAppMessages(phone);
  });

  ipcMain.handle('db:saveWhatsAppMessage', (_, msg) => {
    return saveWhatsAppMessage(msg);
  });

  ipcMain.handle('db:markWhatsAppConversationAsRead', (_, phone) => {
    return markWhatsAppConversationAsRead(phone);
  });

  ipcMain.handle('db:getWhatsAppUnreadTotal', () => {
    return getWhatsAppUnreadTotal();
  });

  ipcMain.handle('db:deleteWhatsAppConversation', (_, phone) => {
    return deleteWhatsAppConversation(phone);
  });

  ipcMain.handle('db:deleteWhatsAppMessage', (_, id) => {
    return deleteWhatsAppMessage(id);
  });

  // ─── DB backup (legacy — kept for backward compatibility) ─────────────────
  ipcMain.handle('db:backup', async (_, destPath) => {
    try {
      await db.backup(destPath);
      return { success: true };
    } catch (err) {
      // Fallback to file copy
      try {
        const dbPath = getDbPath();
        fs.copyFileSync(dbPath, destPath);
        return { success: true };
      } catch (copyErr) {
        return { success: false, error: copyErr.message };
      }
    }
  });
}

// ─── WhatsApp Messages & Conversations Database Functions ────────────────────
function normalizePhone(p) {
  if (!p) return '';
  return String(p).replace(/[\s\+\-\(\)]/g, '');
}

function getWhatsAppConversations(searchQuery = '') {
  try {
    let sql = `
      SELECT 
        m.phone,
        COALESCE(c.name, m.sender_name, m.phone) AS display_name,
        m.message_body AS last_message,
        m.direction AS last_direction,
        m.message_type AS last_type,
        m.created_at AS last_time,
        COALESCE(u.unread_count, 0) AS unread_count
      FROM whatsapp_messages m
      INNER JOIN (
        SELECT phone, MAX(id) AS max_id
        FROM whatsapp_messages
        GROUP BY phone
      ) latest ON m.id = latest.max_id
      LEFT JOIN customers c ON (
        c.phone = m.phone OR 
        REPLACE(REPLACE(REPLACE(c.phone, ' ', ''), '+', ''), '-', '') = REPLACE(REPLACE(REPLACE(m.phone, ' ', ''), '+', ''), '-', '') OR
        (LENGTH(m.phone) >= 10 AND c.phone LIKE '%' || SUBSTR(m.phone, -10))
      )
      LEFT JOIN (
        SELECT phone, COUNT(*) AS unread_count
        FROM whatsapp_messages
        WHERE direction = 'inbound' AND is_read = 0
        GROUP BY phone
      ) u ON m.phone = u.phone
    `;

    const params = [];
    if (searchQuery && searchQuery.trim()) {
      const q = `%${searchQuery.trim()}%`;
      sql += ` WHERE (c.name LIKE ? OR m.sender_name LIKE ? OR m.phone LIKE ? OR m.message_body LIKE ?) `;
      params.push(q, q, q, q);
    }

    sql += ` ORDER BY m.id DESC LIMIT 100`;

    const rows = db.prepare(sql).all(...params);
    return { success: true, data: rows };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

function getWhatsAppMessages(phone) {
  try {
    if (!phone) return { success: false, error: 'رقم الهاتف مطلوب' };
    const clean = normalizePhone(phone);
    const suffix = clean.length >= 10 ? clean.slice(-10) : clean;

    const rows = db.prepare(`
      SELECT * FROM whatsapp_messages 
      WHERE phone = ? OR phone LIKE '%' || ?
      ORDER BY id ASC
    `).all(phone, suffix);

    return { success: true, data: rows };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

function saveWhatsAppMessage({ wa_message_id, phone, sender_name, direction, message_type = 'text', message_body, media_url = null, status = 'received', is_read = 0 }) {
  try {
    if (!phone) return { success: false, error: 'رقم الهاتف مطلوب' };
    const stmt = db.prepare(`
      INSERT OR REPLACE INTO whatsapp_messages 
      (wa_message_id, phone, sender_name, direction, message_type, message_body, media_url, status, is_read, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now', 'localtime'))
    `);
    const info = stmt.run(
      wa_message_id || null,
      String(phone).trim(),
      sender_name || null,
      direction || 'inbound',
      message_type || 'text',
      message_body || '',
      media_url || null,
      status || (direction === 'outbound' ? 'sent' : 'received'),
      is_read ? 1 : 0
    );
    return { success: true, id: info.lastInsertRowid };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

function markWhatsAppConversationAsRead(phone) {
  try {
    if (!phone) return { success: false, error: 'رقم الهاتف مطلوب' };
    const clean = normalizePhone(phone);
    const suffix = clean.length >= 10 ? clean.slice(-10) : clean;

    db.prepare(`
      UPDATE whatsapp_messages 
      SET is_read = 1 
      WHERE direction = 'inbound' AND (phone = ? OR phone LIKE '%' || ?)
    `).run(phone, suffix);

    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

function getWhatsAppUnreadTotal() {
  try {
    const row = db.prepare(`
      SELECT COUNT(*) AS total 
      FROM whatsapp_messages 
      WHERE direction = 'inbound' AND is_read = 0
    `).get();
    return { success: true, total: row ? row.total : 0 };
  } catch (err) {
    return { success: false, total: 0, error: err.message };
  }
}

function deleteWhatsAppConversation(phone) {
  try {
    if (!phone) return { success: false, error: 'رقم الهاتف مطلوب' };
    const clean = normalizePhone(phone);
    const suffix = clean.length >= 10 ? clean.slice(-10) : clean;

    const info = db.prepare(`
      DELETE FROM whatsapp_messages 
      WHERE phone = ? OR phone LIKE '%' || ?
    `).run(phone, suffix);

    return { success: true, deletedCount: info.changes };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

function deleteWhatsAppMessage(id) {
  try {
    if (!id) return { success: false, error: 'معرف الرسالة مطلوب' };
    const info = db.prepare('DELETE FROM whatsapp_messages WHERE id = ?').run(id);
    return { success: true, deletedCount: info.changes };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

// ─── CRM: كشف الحساب والأرصدة المحسوبة من الليدجر (قراءة فقط) ────────────────
function registerCrmHandlers(ipcMainRef) {
  const ipcMain = ipcMainRef;
  const crm = require('./crm');
  ipcMain.handle('crm:ledger', (_, customerId, from, to) => {
    try { return { success: true, data: crm.ledger(db, Number(customerId), from || null, to || null) }; }
    catch (e) { return { success: false, error: e.message }; }
  });
  // صيانة: فحص/مسح العملاء الوهميين + نسخة احتياطية قبل المسح
  ipcMain.handle('crm:lapsed', (_, opts) => {
    try { return { success: true, data: crm.lapsedCustomers(db, opts || {}) }; }
    catch (e) { return { success: false, error: e.message }; }
  });
  ipcMain.handle('crm:aging', () => {
    try { return { success: true, data: crm.agingReport(db) }; }
    catch (e) { return { success: false, error: e.message }; }
  });
  ipcMain.handle('maint:fakeScan', () => {
    try { return { success: true, data: require('./maintenance').scanFakeCustomers(db) }; }
    catch (e) { return { success: false, error: e.message }; }
  });
  ipcMain.handle('maint:fakeDelete', (_, ids) => {
    try {
      const maint = require('./maintenance');
      const backup = maint.backupDatabase(db, getDbPath());
      const res = maint.deleteFakeCustomers(db, ids);
      return { success: true, data: { ...res, backup } };
    } catch (e) { return { success: false, error: e.message }; }
  });
  // تصفير نقاط الترحيل (مرة واحدة بعد أول تنزيل): dry-run → نسخة احتياطية → تنفيذ → فحص
  ipcMain.handle('loyalty:resetScan', () => {
    try { return { success: true, data: require('./loyalty-reset').scan(db) }; }
    catch (e) { return { success: false, error: e.message }; }
  });
  ipcMain.handle('loyalty:resetApply', (_, opts) => {
    try {
      const reset = require('./loyalty-reset');
      const o = opts || {};
      const dry = reset.scan(db, o);
      if (!dry.willMark && !dry.customersWithPoints && !dry.ledgerRows) {
        return { success: false, error: 'مفيش حاجة تتصفّر: كل الفواتير معلّمة مستوردة والنقاط صفر بالفعل' };
      }
      const backup = require('./maintenance').backupDatabase(db, getDbPath(), '', 'backup-before-loyalty-reset');
      const res = reset.apply(db, o);
      const check = reset.verify(db, { cutoff: res.cutoff, balancesBefore: dry.balancesTotal, invoicesBefore: dry.invoicesTotal });
      // النقاط صفر لازم تطلع للسحابة، وإلا الـpull اللي بعده يرجّع القديم
      try { if (global.__cloudSync && typeof global.__cloudSync.syncNow === 'function') global.__cloudSync.syncNow().catch(() => {}); } catch (e) {}
      return { success: true, data: Object.assign({}, res, { backup, check }) };
    } catch (e) { return { success: false, error: e.message }; }
  });
  // ─── نسبة عمولة الخياط (على الفاتورة) + دمج حسابات الصنايعية ─────────────
  ipcMain.handle('hr:commission', (_, employeeId, month) => {
    try {
      return { success: true, data: require('./tailor-commission').commissionForMonth(db, Number(employeeId), month) };
    } catch (e) { return { success: false, error: e.message }; }
  });
  ipcMain.handle('hr:percentSettings', (_, patch) => {
    try {
      const tc = require('./tailor-commission');
      if (patch && typeof patch === 'object') {
        if (!can('hr.edit')) return { success: false, error: 'ACCESS_DENIED: مش مسموح لك بتعديل نسب العمولة' };
        const next = tc.setShopPercents(db, patch);
        logAudit('commission_percents', 'company_settings', 1, null, next, 'تعديل نسب عمولة الخياط');
        return { success: true, data: next };
      }
      return { success: true, data: tc.shopPercents(db) };
    } catch (e) { return { success: false, error: e.message }; }
  });
  ipcMain.handle('hr:commissionBackfill', (_, opts) => {
    try {
      requirePerm('hr.edit');
      const tc = require('./tailor-commission');
      const o = opts || {};
      const dry = tc.backfill(db, { dryRun: true });
      if (o.dryRun) return { success: true, data: dry };
      const backup = require('./maintenance').backupDatabase(db, getDbPath(), '', 'backup-before-commission-backfill');
      const res = tc.backfill(db, { dryRun: false });
      logAudit('commission_backfill', 'invoices', null, dry, res, 'ترحيل نسبة العمولة على الفواتير القديمة');
      return { success: true, data: Object.assign({}, res, { backup, plan: dry }) };
    } catch (e) { return { success: false, error: e.message }; }
  });
  ipcMain.handle('hr:mergeDuplicates', () => {
    try {
      if (!can('hr.view')) return { success: false, error: 'ACCESS_DENIED: مش مسموح لك بشئون الموظفين' };
      return { success: true, data: require('./merge-employees').findDuplicates(db) };
    } catch (e) { return { success: false, error: e.message }; }
  });
  ipcMain.handle('hr:mergePreview', (_, keepId, dropId, month) => {
    try {
      if (!can('hr.view')) return { success: false, error: 'ACCESS_DENIED: مش مسموح لك بشئون الموظفين' };
      return { success: true, data: require('./merge-employees').preview(db, Number(keepId), Number(dropId), month) };
    } catch (e) { return { success: false, error: e.message }; }
  });
  ipcMain.handle('hr:merge', (_, opts) => {
    try {
      if (!can('hr.edit')) return { success: false, error: 'ACCESS_DENIED: دمج الحسابات متاح لمالك المحل والمدير' };
      const o = opts || {};
      const mergeMod = require('./merge-employees');
      const check = mergeMod.preview(db, Number(o.keepId), Number(o.dropId), o.month);
      if (!check.canMerge) return { success: false, error: check.blockers[0] };
      const backup = require('./maintenance').backupDatabase(db, getDbPath(), '', 'backup-before-employee-merge');
      const res = mergeMod.merge(db, Number(o.keepId), Number(o.dropId), o);
      logAudit('merge_employees', 'employees', res.keep.id, res.before,
        { keep: res.keep, merged: res.merged, moved: res.moved },
        'دمج حسابين صنايعي: «' + res.before.drop.name + '» في «' + res.before.keep.name + '»');
      try { if (global.__cloudSync && typeof global.__cloudSync.syncNow === 'function') global.__cloudSync.syncNow().catch(() => {}); } catch (e) {}
      return { success: true, data: Object.assign({}, res, { backup }) };
    } catch (e) { return { success: false, error: e.message }; }
  });
  ipcMain.handle('crm:customers', (_, opts) => {
    try { return { success: true, data: crm.searchCustomers(db, opts || {}) }; }
    catch (e) { return { success: false, error: e.message }; }
  });
  ipcMain.handle('crm:refresh', (_, customerId) => {
    try { return { success: true, data: crm.refreshCache(db, Number(customerId)) }; }
    catch (e) { return { success: false, error: e.message }; }
  });
  ipcMain.handle('crm:summary', (_, customerId) => {
    try { return { success: true, data: crm.summary(db, Number(customerId)) }; }
    catch (e) { return { success: false, error: e.message }; }
  });
  ipcMain.handle('crm:balances', () => {
    try { return { success: true, data: Array.from(crm.balancesAll(db).entries()).map(([id, balance]) => ({ id, balance })) }; }
    catch (e) { return { success: false, error: e.message }; }
  });
  ipcMain.handle('crm:rebuild', (_, dryRun) => {
    try { return { success: true, data: crm.rebuildBalances(db, { dryRun: !!dryRun }) }; }
    catch (e) { return { success: false, error: e.message }; }
  });
}

module.exports = { 
  getDb, 
  setupIpcHandlers, 
  generateInvoiceNumber, 
  addTreasuryEntry, 
  getTreasuryBalance, 
  createBackup, 
  startDailyBackup,
  runDailyBackupIfDue,
  inspectBackupFile,
  copyBackupToExternal, 
  getExternalBackupPath, 
  selectiveReset,
  getWhatsAppConversations,
  getWhatsAppMessages,
  saveWhatsAppMessage,
  markWhatsAppConversationAsRead,
  getWhatsAppUnreadTotal,
  deleteWhatsAppConversation,
  deleteWhatsAppMessage
};
