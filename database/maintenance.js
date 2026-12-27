'use strict';

// ─── صيانة بيانات العملاء ────────────────────────────────────────────────────
// تنظيف العملاء الوهميين (اللي اتعملوا للتجربة): بياخد نسخة احتياطية الأول،
// وبيعرض قائمة dry-run، ومبيمسحش غير عميل اسمه على نمط التجربة وملوش أي حركة
// في أي جدول (فواتير، نقاط، حساب تطبيق، إشعارات، شات، جلسات).

const fs = require('fs');
const path = require('path');

// أنماط أسماء التجربة: «عميل رقم 1599» / «مستخدم 12» / «مستخدم اختبار 5» / «اختبار ...» / «تجربة ...» / «TEST-UI»
const TEST_PATTERNS = [
  /^\s*عميل\s*(رقم)?\s*\d+\s*$/,
  /^\s*عميلة\s*(رقم)?\s*\d+\s*$/,
  /^\s*مستخدم\s*(اختبار|تجربة|رقم)?\s*\d+\s*$/,
  /^\s*عميل\s+(الشات|المحل|تجريبي|تجربة|اختبار)\s*$/,
  /^\s*(اختبار|تجربة|تجربه)(\s+.+)?\s*$/,
  /^\s*(test|testing|demo|dummy|fake)(\s*[-_ ]?[a-z0-9]+)?\s*$/i,
  /^\s*(customer|client|user)\s*[-_ ]?\d+\s*$/i
];

function looksLikeTestName(name) {
  const n = String(name == null ? '' : name).trim();
  if (!n) return false;
  return TEST_PATTERNS.some((re) => re.test(n));
}

// كل جدول فيه عمود customer_id — بنكتشفه من الداتابيز نفسها مش بقائمة ثابتة
function tablesWithCustomer(db) {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all();
  const out = [];
  for (const t of tables) {
    try {
      const cols = db.prepare(`PRAGMA table_info("${String(t.name).replace(/"/g, '""')}")`).all();
      if (cols.some((c) => c.name === 'customer_id')) out.push(t.name);
    } catch (e) { /* جدول مش مقروء — نتخطاه */ }
  }
  return out;
}

function activityCheckers(db) {
  return tablesWithCustomer(db).map((table) => {
    const stmt = db.prepare(`SELECT 1 AS x FROM "${String(table).replace(/"/g, '""')}" WHERE customer_id = ? LIMIT 1`);
    return { table, has: (id) => !!stmt.get(id) };
  });
}

// فحص من غير أي مسح: بيرجع اللي هيتشال واللي هيتسيب وليه
function scanFakeCustomers(db) {
  const checkers = activityCheckers(db);
  // عمود الكود مش موجود في قاعدة قديمة؟ بنكمّل من غيره
  let hasCode = true;
  try { db.prepare('SELECT code FROM customers LIMIT 1').get(); } catch (e) { hasCode = false; }
  const rows = db.prepare(`SELECT id, ${hasCode ? 'code' : 'NULL AS code'}, name, phone, created_at FROM customers ORDER BY id`).all();
  const willDelete = [];
  const kept = [];
  let matchedNames = 0;
  for (const c of rows) {
    if (!looksLikeTestName(c.name)) continue;
    matchedNames += 1;
    const busy = [];
    for (const chk of checkers) { if (chk.has(c.id)) busy.push(chk.table); }
    if (busy.length) kept.push({ id: c.id, code: c.code, name: c.name, phone: c.phone, reason: 'ليه حركة في: ' + busy.join('، ') });
    else willDelete.push({ id: c.id, code: c.code, name: c.name, phone: c.phone });
  }
  return { scanned: rows.length, matchedNames, willDelete, kept };
}

// نسخة احتياطية كاملة من الداتابيز قبل أي مسح (ملف مستقل جنب الداتابيز)
function backupDatabase(db, dbPath, suffix, prefix) {
  const dir = dbPath ? path.dirname(dbPath) : process.cwd();
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const dest = path.join(dir, `${prefix || 'backup-before-cleanup'}-${suffix || stamp}.db`);
  try {
    if (fs.existsSync(dest)) fs.unlinkSync(dest);
    db.prepare('VACUUM INTO ?').run(dest);
    const size = fs.existsSync(dest) ? fs.statSync(dest).size : 0;
    return { path: dest, bytes: size };
  } catch (e) {
    throw new Error('تعذر أخذ النسخة الاحتياطية: ' + e.message);
  }
}

// المسح الفعلي: بيعيد الفحص تاني جوه transaction، ويمسح اللي لسه ملوش حركة بس
function deleteFakeCustomers(db, ids) {
  const wanted = new Set((ids || []).map((x) => Number(x)).filter((n) => n > 0));
  if (!wanted.size) return { deleted: 0, skipped: [] };
  const checkers = activityCheckers(db);
  const skipped = [];
  let deleted = 0;
  const del = db.prepare('DELETE FROM customers WHERE id = ?');
  const tx = db.transaction(() => {
    for (const id of wanted) {
      const row = db.prepare('SELECT id, name FROM customers WHERE id = ?').get(id);
      if (!row) continue;
      const busy = checkers.filter((chk) => chk.has(id)).map((chk) => chk.table);
      if (busy.length) { skipped.push({ id, name: row.name, reason: busy.join('، ') }); continue; }
      del.run(id);
      deleted += 1;
    }
  });
  tx();
  return { deleted, skipped };
}

module.exports = { looksLikeTestName, scanFakeCustomers, deleteFakeCustomers, backupDatabase, tablesWithCustomer };
