// شات «اسأل نظامك»: أسئلة العملاء بتوصل للـCRM الصحيح وترجّع أرقام من الليدجر،
// وقراءة بس. قاعدة في الذاكرة.
const Database = require('better-sqlite3');
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const ask = require('../database/ask');
const crm = require('../database/crm');

let pass = 0;
const ok = (label, fn) => { fn(); pass += 1; console.log('PASS  ' + label); };

const db = new Database(':memory:');
db.exec(fs.readFileSync(path.join(__dirname, '..', 'database', 'schema.sql'), 'utf8'));
db.exec("CREATE TABLE IF NOT EXISTS loyalty_ledger (id INTEGER PRIMARY KEY AUTOINCREMENT, customer_id INTEGER NOT NULL, invoice_id INTEGER, kind TEXT NOT NULL, points INTEGER NOT NULL, note TEXT, created_at TEXT DEFAULT (datetime('now')))");
crm.migrate(db, (s) => { try { db.exec(s); } catch (e) {} });
// نفس أعمدة الفواتير اللي البرنامج بيضيفها عند التشغيل
['is_held INTEGER DEFAULT 0', 'points_earned INTEGER DEFAULT 0', 'pickup_at TEXT'].forEach((col) => {
  try { db.exec('ALTER TABLE invoices ADD COLUMN ' + col); } catch (e) {}
});

const insC = db.prepare('INSERT INTO customers (name, phone, current_balance) VALUES (?,?,?)');
const insI = db.prepare("INSERT INTO invoices (invoice_number, customer_id, invoice_date, subtotal, net_total, amount_paid, remaining) VALUES (?,?,?,?,?,?,?)");
const insP = db.prepare("INSERT INTO loyalty_ledger (customer_id, kind, points) VALUES (?, 'earn', ?)");
const ago = (d) => new Date(Date.now() - d * 86400000).toISOString().slice(0, 10);
const a = Number(insC.run('أحمد فتحي', '01000000001', 0).lastInsertRowid);
const b = Number(insC.run('سيد المصري', '01000000003', 0).lastInsertRowid);
for (let i = 1; i <= 3; i++) insI.run('INV-A-' + i, a, ago(10 * i), 200, 200, 200, 0);
insP.run(a, 700);
insI.run('INV-B-1', b, ago(120), 500, 500, 0, 500);
db.prepare('UPDATE customers SET current_balance = (SELECT COALESCE(SUM(remaining),0) FROM invoices WHERE customer_id = customers.id)').run();

const can = () => true;
const answer = (q) => ask.ask(db, q, { can });

ok('«رصيد 1001» بيروح لرصيد العميل ويجيب أرقام الليدجر', () => {
  const r = answer('رصيد 1001');
  assert.strictEqual(r.intent, 'customer_balance');
  assert.ok(r.rows.some((x) => x.label === 'عدد الفواتير' && x.value === '3 فاتورة'));
});

ok('«رصيد 01000000001» بالتليفون بيوصل لنفس العميل', () => {
  const r = answer('رصيد 01000000001');
  assert.strictEqual(r.intent, 'customer_balance');
  assert.ok(/أحمد فتحي/.test(r.understood));
});

ok('«مين عليه فلوس» بيجيب القائمة والإجمالي', () => {
  const r = answer('مين عليه فلوس');
  assert.ok(['debtors', 'receivables'].includes(r.intent));
  assert.strictEqual(r.value, '500');
  assert.ok(r.rows.some((x) => /سيد المصري/.test(x.label)));
});

ok('«مين ليه فلوس» بيروح للدائنين', () => {
  const r = answer('مين ليه فلوس');
  assert.strictEqual(r.intent, 'creditors');
});

ok('«أعمار الديون» بيرجّع الشرائح الأربعة', () => {
  const r = answer('أعمار الديون');
  assert.strictEqual(r.intent, 'aging');
  const labels = r.rows.map((x) => x.label);
  ['٠–٣٠ يوم', '٣١–٦٠ يوم', '٦١–٩٠ يوم', 'أكتر من ٩٠ يوم'].forEach((l) => assert.ok(labels.includes(l), l));
});

ok('«عملاء بطلوا يجوا» بيلاقي اللي بقاله ٤ شهور', () => {
  const r = answer('عملاء بطلوا يجوا');
  assert.strictEqual(r.intent, 'lapsed');
  assert.ok(r.rows.some((x) => /سيد المصري/.test(x.label)));
});

ok('«تصنيف 1001» بيقول التصنيف والنقاط والإنفاق', () => {
  const r = answer('تصنيف 1001');
  assert.strictEqual(r.intent, 'customer_tier');
  assert.ok(/مميز|ذهبي|دائم/.test(r.value));
  assert.ok(r.rows.some((x) => x.label === 'النقاط'));
});

ok('«كشف حساب 1001» بيرجّع حركات من الليدجر', () => {
  const r = answer('كشف حساب 1001 من أول الشهر');
  assert.strictEqual(r.intent, 'customer_statement');
  assert.ok(Array.isArray(r.rows));
});

ok('الشات قراءة بس: مفيش أي كتابة على الداتابيز', () => {
  const before = db.prepare('SELECT COUNT(*) c FROM customers').get().c;
  const invBefore = db.prepare('SELECT COUNT(*) c FROM invoices').get().c;
  ['رصيد 1001', 'مين عليه فلوس', 'أعمار الديون', 'عملاء بطلوا يجوا', 'تصنيف 1001'].forEach(answer);
  assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM customers').get().c, before);
  assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM invoices').get().c, invBefore);
});

ok('سؤال عادي مش بيتأثر (مبيعات)', () => {
  const r = answer('كام مبيعات النهاردة؟');
  assert.notStrictEqual(r.intent, 'customer_balance');
});

console.log('\n' + pass + ' / 10 passed');
process.exit(pass === 10 ? 0 : 1);
