// بحث/تصفّح العملاء من السيرفر: أول صفحة، ترقيم، تطبيع الاسم والتليفون، إحصائيات.
// قاعدة مؤقتة في الذاكرة فقط.
const Database = require('better-sqlite3');
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const crm = require('../database/crm');

let pass = 0;
const ok = (label, fn) => { fn(); pass += 1; console.log('PASS  ' + label); };

const db = new Database(':memory:');
db.exec(fs.readFileSync(path.join(__dirname, '..', 'database', 'schema.sql'), 'utf8'));
const runSafe = (s) => { try { db.exec(s); } catch (e) {} };
db.exec("CREATE TABLE IF NOT EXISTS loyalty_ledger (id INTEGER PRIMARY KEY AUTOINCREMENT, customer_id INTEGER NOT NULL, invoice_id INTEGER, kind TEXT NOT NULL, points INTEGER NOT NULL, note TEXT, created_at TEXT DEFAULT (datetime('now')))");
crm.migrate(db, runSafe);
crm.migrate(db, runSafe); // لازم تبقى آمنة لو اتنفذت مرتين

const ins = db.prepare('INSERT INTO customers (name, phone, address, opening_balance, current_balance) VALUES (?,?,?,?,?)');
const seed = db.transaction(() => {
  for (let i = 0; i < 3000; i++) {
    ins.run('عميل رقم ' + i, '010' + String(10000000 + i), 'القاهرة', 0, i % 7 === 0 ? 50 : 0);
  }
  ins.run('أحمد فتحي', '01000000001', 'شبرا', 100, 525);
  ins.run('إبراهيم محمد', '01000000002', 'الجيزة', 0, -30);
});
seed();

ok('الفتح: أول 100 بس (مش 3002)', () => {
  const r = crm.searchCustomers(db, { limit: 100, offset: 0 });
  assert.strictEqual(r.rows.length, 100);
  assert.strictEqual(r.total, 3002);
});

ok('الترقيم: الصفحة التانية مختلفة ومفيش تكرار', () => {
  const a = crm.searchCustomers(db, { limit: 100, offset: 0 }).rows.map((x) => x.id);
  const b = crm.searchCustomers(db, { limit: 100, offset: 100 }).rows.map((x) => x.id);
  assert.strictEqual(b.length, 100);
  assert.strictEqual(a.filter((id) => b.includes(id)).length, 0);
});

ok('البحث بالاسم بيتجاهل الهمزات (أحمد = احمد)', () => {
  const r1 = crm.searchCustomers(db, { q: 'أحمد' }).rows.map((x) => x.name);
  const r2 = crm.searchCustomers(db, { q: 'احمد' }).rows.map((x) => x.name);
  assert.deepStrictEqual(r1, ['أحمد فتحي']);
  assert.deepStrictEqual(r2, ['أحمد فتحي']);
});

ok('البحث بالاسم الجزئي: «عميل رقم 29» بيرجع كل اللي فيه 29', () => {
  const r = crm.searchCustomers(db, { q: 'عميل رقم 29' });
  assert.ok(r.total >= 21); // 29 و 290-299 و 1290-1299 و 2290-2299 على الأقل
  assert.ok(r.rows.length <= 100);
  const names = crm.searchCustomers(db, { q: 'عميل رقم 29', limit: 500 }).rows.map((x) => x.name);
  assert.ok(names.includes('عميل رقم 29') && names.includes('عميل رقم 299'));
});

ok('البحث بالتليفون بأرقام عربية أو بأي شكل', () => {
  assert.deepStrictEqual(crm.searchCustomers(db, { q: '01000000001' }).rows.map((x) => x.name), ['أحمد فتحي']);
  assert.deepStrictEqual(crm.searchCustomers(db, { q: '٠١٠٠٠٠٠٠٠٠٢' }).rows.map((x) => x.name), ['إبراهيم محمد']);
  assert.deepStrictEqual(crm.searchCustomers(db, { q: '010 0000 0002' }).rows.map((x) => x.name), ['إبراهيم محمد']);
  assert.deepStrictEqual(crm.searchCustomers(db, { q: '1000000002' }).rows.map((x) => x.name), ['إبراهيم محمد']);
});

ok('الإحصائيات: عدد العملاء والمديونيات والأرصدة الدائنة', () => {
  const s = crm.searchCustomers(db, {}).stats;
  assert.strictEqual(s.customers, 3002);
  assert.ok(s.debts > 0 && s.credits >= 30);
});

ok('الاستعلام بيرجع أعمدة الشاشة بس (مفيش created_at ولا notes)', () => {
  const row = crm.searchCustomers(db, { limit: 1 }).rows[0];
  assert.deepStrictEqual(Object.keys(row).sort(), ['address', 'code', 'current_balance', 'id', 'invoices_after_cutoff', 'invoices_count', 'last_invoice_date', 'lifetime_spend', 'name', 'oldest_debt_date', 'opening_balance', 'phone', 'points', 'spend_after_cutoff', 'tier']);
});

ok('بحث مفيش نتيجته: صفر ورسالة واضحة', () => {
  const r = crm.searchCustomers(db, { q: 'zzz لا يوجد' });
  assert.strictEqual(r.total, 0);
  assert.strictEqual(r.rows.length, 0);
});

console.log('\n' + pass + ' / 8 passed');
process.exit(pass === 8 ? 0 : 1);
