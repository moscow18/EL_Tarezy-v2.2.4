'use strict';

// ─── Roles and what each one is allowed to do ────────────────────────────────
// One table, read by the main process before every sensitive action and by the
// window when it decides what to draw. The window's copy is a convenience: the
// main process is what actually refuses, so hiding a button and blocking the
// call are the same list, not two lists that drift apart.

const ROLE_LABELS = {
  owner: 'مالك المحل',
  manager: 'مدير',
  cashier: 'كاشير',
  craftsman: 'خياط'
};

// capability → what the refusal message calls it
const CAP_LABELS = {
  'pos.use': 'نقطة البيع',
  'invoice.create': 'إنشاء فاتورة',
  'invoice.edit': 'تعديل فاتورة',
  'invoice.delete': 'حذف فاتورة',
  'invoice.discount': 'عمل خصم',
  'invoice.return': 'عمل مرتجع أو إرجاع دفعة',
  'invoice.tailor': 'تغيير خياط الفاتورة',
  'invoice.reprint': 'إعادة طباعة',
  'drawer.open': 'فتح الدرج',
  'drawer.close': 'قفل الشيفت',
  'treasury.entry': 'حركة خزينة',
  'customers.view': 'العملاء',
  'customers.edit': 'تعديل العملاء',
  'services.view': 'الخدمات',
  'services.edit': 'تعديل الأسعار والخدمات',
  'reports.view': 'التقارير',
  'reports.profit': 'الأرباح',
  'finance.view': 'الحسابات',
  'finance.salaries': 'المرتبات',
  'hr.view': 'شئون الموظفين',
  'hr.edit': 'تعديل بيانات الموظفين',
  'users.manage': 'إدارة المستخدمين والصلاحيات',
  'settings.view': 'الإعدادات',
  'settings.edit': 'تغيير الإعدادات',
  'backup.run': 'أخذ نسخة احتياطية',
  'backup.restore': 'استرجاع نسخة احتياطية',
  'chat.view': 'المحادثات',
  'appchat.view': 'شات العملاء',
  'loyalty.manage': 'إعدادات النقاط',
  'craftsman.manage': 'صلاحيات الصنايعية',
  'audit.view': 'سجل العمليات',
  'mywork.view': 'شغلي',
  'import.run': 'استيراد من ملف',
  'reset.factory': 'تصفير بيانات المحل'
};

const MANAGER_CAPS = [
  'pos.use', 'invoice.create', 'invoice.edit', 'invoice.discount', 'invoice.return',
  'invoice.tailor', 'invoice.reprint', 'drawer.open', 'drawer.close', 'treasury.entry',
  'customers.view', 'customers.edit', 'services.view', 'services.edit',
  'reports.view', 'reports.profit', 'finance.view', 'hr.view', 'hr.edit',
  'chat.view', 'appchat.view', 'loyalty.manage', 'craftsman.manage', 'audit.view',
  'backup.run', 'import.run'
];

const CASHIER_CAPS = [
  'pos.use', 'invoice.create', 'invoice.reprint', 'drawer.open', 'drawer.close',
  'customers.view', 'customers.edit', 'services.view', 'chat.view', 'appchat.view',
  'loyalty.manage'
];

const CRAFTSMAN_CAPS = ['mywork.view', 'invoice.reprint'];

const ROLE_CAPS = {
  owner: ['*'],
  manager: MANAGER_CAPS,
  cashier: CASHIER_CAPS,
  craftsman: CRAFTSMAN_CAPS
};

// The shop's own switches for the cashier still apply: they can only tighten
// what the role allows, never widen it. 'admin' is the name older databases
// gave the owner, and it keeps working.
const LEGACY_ROLE = { admin: 'owner' };

function normalizeRole(role) {
  const r = String(role || '').trim();
  if (LEGACY_ROLE[r]) return LEGACY_ROLE[r];
  return ROLE_CAPS[r] ? r : 'cashier';
}

function roleLabel(role) {
  return ROLE_LABELS[normalizeRole(role)] || ROLE_LABELS.cashier;
}

function capLabel(cap) {
  return CAP_LABELS[cap] || cap;
}

/**
 * The capabilities a role holds, after the shop's own cashier switches.
 * @param {string} role
 * @param {object} settings company_settings row (may be missing)
 * @returns {string[]}
 */
function capsFor(role, settings) {
  const r = normalizeRole(role);
  const base = ROLE_CAPS[r] || [];
  if (base[0] === '*') return ['*'];
  const caps = base.slice();
  const s = settings || {};
  const on = (v) => Number(v || 0) === 1;

  if (r === 'cashier') {
    // A cashier may take money off a bill and take returns unless the shop
    // turned that off; nothing else is added. Settings, reports, profits,
    // salaries and prices are never his, whatever the old switches say: the
    // role decides that now.
    if (on(s.cashier_prevent_discount)) remove(caps, 'invoice.discount');
    else caps.push('invoice.discount');
    if (on(s.cashier_prevent_returns)) remove(caps, 'invoice.return');
    else caps.push('invoice.return');
  }
  return caps;
}

function remove(arr, v) {
  const i = arr.indexOf(v);
  if (i >= 0) arr.splice(i, 1);
}

function hasCap(role, settings, cap) {
  const caps = capsFor(role, settings);
  return caps[0] === '*' || caps.indexOf(cap) >= 0;
}

// ─── Schema: the audit log must be append-only, for everyone ────────────────
// SQLite enforces it, not the window: an UPDATE or a DELETE is refused by the
// database itself. The one exception is the owner's deliberate full reset,
// which sets audit_guard.allow_delete first and puts it back afterwards.
function migrate(db, runSafe) {
  runSafe("CREATE TABLE IF NOT EXISTS audit_guard (id INTEGER PRIMARY KEY CHECK (id = 1), allow_delete INTEGER DEFAULT 0)");
  runSafe("INSERT OR IGNORE INTO audit_guard (id, allow_delete) VALUES (1, 0)");
  runSafe(`CREATE TRIGGER IF NOT EXISTS audit_log_no_update
    BEFORE UPDATE ON audit_log
    BEGIN SELECT RAISE(ABORT, 'audit_log_append_only'); END`);
  runSafe(`CREATE TRIGGER IF NOT EXISTS audit_log_no_delete
    BEFORE DELETE ON audit_log
    WHEN (SELECT COALESCE(allow_delete, 0) FROM audit_guard WHERE id = 1) = 0
    BEGIN SELECT RAISE(ABORT, 'audit_log_append_only'); END`);
}

module.exports = {
  ROLE_LABELS, ROLE_CAPS, CAP_LABELS, normalizeRole, roleLabel, capLabel,
  capsFor, hasCap, migrate
};
