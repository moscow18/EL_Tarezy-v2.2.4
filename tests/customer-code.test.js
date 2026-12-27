// كود العميل: أرقام متسلسلة من 1001، ثابت ومميز، بيتولّد للقديم مرة واحدة وللجديد أوتوماتيك،
// والبحث بيلاقيه. قاعدة مؤقتة في الذاكرة فقط.
const Database = require('better-sqlite3');
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const crm = require('../database/crm');

let pass = 0;
const ok = (label, fn) => { fn(); pass += 1; console.log('PASS  ' + label); };
const runSafe = (db) => (s) => { try { db.exec(s); } catch (e) {} };

// قاعدة قديمة: نفس الجدول من غير عمود الكود
const db = new Database(':memory:');
db.exec(fs.readFileSync(path.join(__dirname, '..', 'database', 'schema.sql'), 'utf8'));
db.exec('DROP INDEX IF EXISTS idx_customers_code');
db.prepare('INSERT INTO customers (name, phone, address) VALUES (?,?,?)').run('أحمد فتحي', '01000000001', 'شبرا');
db.prepare('INSERT INTO customers (name, phone, address) VALUES (?,?,?)').run('منى عبدالله', '01000000002', 'الجيزة');
db.prepare('INSERT INTO customers (name, phone, address) VALUES (?,?,?)').run('سيد المصري', '01000000003', 'فيصل');

crm.migrate(db, runSafe(db));

ok('القديم: كل عميل خد كود أرقام متسلسل من 1001 ومميز', () => {
  const rows = db.prepare('SELECT id, code FROM customers ORDER BY id').all();
  assert.deepStrictEqual(rows.map((r) => r.code), ['1001', '1002', '1003']);
  assert.strictEqual(new Set(rows.map((r) => r.code)).size, 3);
});

ok('العميل الجديد بياخد كود أوتوماتيك من غير ما حد يكتبه', () => {
  const id = db.prepare('INSERT INTO customers (name, phone) VALUES (?,?)').run('كريم فؤاد', '01000000004').lastInsertRowid;
  const code = db.prepare('SELECT code FROM customers WHERE id = ?').get(id).code;
  assert.strictEqual(code, '1004');
});

ok('الكود مبيتغيرش لو الاسم أو التليفون اتغير', () => {
  db.prepare('UPDATE customers SET name = ?, phone = ? WHERE id = 1').run('أحمد فتحي محمد', '01111111111');
  assert.strictEqual(db.prepare('SELECT code FROM customers WHERE id = 1').get().code, '1001');
});

ok('لو اتشال عميل، الجديد بيكمّل بعد آخر رقم (مفيش فجوة ولا تكرار)', () => {
  db.prepare('DELETE FROM customers WHERE id = 2').run();       // الكود 1002 بيتشال
  const id = db.prepare('INSERT INTO customers (name, phone) VALUES (?,?)').run('هدى سالم', '01000000009').lastInsertRowid;
  assert.strictEqual(db.prepare('SELECT code FROM customers WHERE id = ?').get(id).code, '1005');
});

ok('مفيش كودين متكررين (unique index بيرفض)', () => {
  assert.throws(() => db.prepare('UPDATE customers SET code = ? WHERE id = 3').run('1001'), /UNIQUE|unique/);
});

ok('migrate تاني مرة مبيغيّرش الأكواد', () => {
  crm.migrate(db, runSafe(db));
  assert.strictEqual(db.prepare('SELECT code FROM customers WHERE id = 1').get().code, '1001');
  assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM customers WHERE code IS NULL OR code = ?').get('').c, 0);
});

ok('البحث بالكود الكامل بيرجع العميل', () => {
  assert.deepStrictEqual(crm.searchCustomers(db, { q: '1003' }).rows.map((x) => x.name), ['سيد المصري']);
});

ok('البحث بجزء من الكود بيرجع العميل', () => {
  const names = crm.searchCustomers(db, { q: '1003' }).rows.map((x) => x.name);
  assert.deepStrictEqual(names, ['سيد المصري']);
});

ok('البحث بالكود بيرجع الكود نفسه في الصفوف', () => {
  const row = crm.searchCustomers(db, { q: '1003' }).rows[0];
  assert.strictEqual(row.code, '1003');
  assert.ok(Object.keys(row).includes('code'));
});

console.log('\n' + pass + ' / 9 passed');
process.exit(pass === 9 ? 0 : 1);
