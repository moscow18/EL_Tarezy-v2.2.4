// مزامنة تطبيق صاحب المحل: الحقول الجديدة اللي بتروح للسحابة، وجدول
// الصنايعية الخفيف. القاعدة في الذاكرة، ومفيش أي اتصال بالشبكة.
const assert = require('assert');
const fs = require('fs');
const Database = require('better-sqlite3');
const v14 = require('../database/redesign-v14');
const syncCloud = require('../database/sync-cloud');
const ownerApp = require('../database/owner-app');
const { CloudSync } = require('../cloud-sync');

const db = new Database(':memory:');
db.pragma('foreign_keys = ON');
db.exec(fs.readFileSync(__dirname + '/../database/schema.sql', 'utf8'));
const runSafe = (s) => { try { db.exec(s); } catch (e) {} };
v14.migrate(db, runSafe);
ownerApp.migrate(db, runSafe);
syncCloud.migrate(db, runSafe);

const cs = new CloudSync(db, {});
cs.setConfig({ cloud_url: 'https://example.invalid', anon_key: 'x', shop_id: '11111111-1111-1111-1111-111111111111', sync_token: 'y', enabled: '1' });

const tailor = Number(db.prepare("INSERT INTO employees (name, job_title, app_access, phone, monthly_salary) VALUES ('محمود','ترزي',1,'01000000001',7000)").run().lastInsertRowid);
const cust = Number(db.prepare("INSERT INTO customers (name, phone, current_balance) VALUES ('أحمد','01000000002',250)").run().lastInsertRowid);
const inv = Number(db.prepare(`INSERT INTO invoices (invoice_number, customer_id, tailor_id, invoice_date, status, net_total, amount_paid, remaining, pickup_at, express_percent, is_returned, created_at)
  VALUES ('INV-9', ?, ?, '2026-12-28', 'تحت الشغل', 800, 300, 500, '2026-12-26T14:30', 50, 0, '2026-12-28 09:15:00')`).run(cust, tailor).lastInsertRowid);

let pass = 0;
const ok = (label, fn) => { fn(); pass += 1; console.log('PASS  ' + label); };

const invPayload = cs.payload('invoices', inv);
ok('الفاتورة بترفع ميعاد الاستلام والإنشاء والمرتجع ومعرّف الصانيعي', () => {
  assert.ok(invPayload.pickup_at, 'pickup_at ناقص');
  assert.ok(/T14:30[+-]\d\d:\d\d$/.test(invPayload.pickup_at), 'ميعاد الاستلام لازم يكون لحظة بفرق توقيت المحل: ' + invPayload.pickup_at);
  assert.strictEqual(invPayload.created_at, '2026-12-28T09:15:00');
  assert.strictEqual(invPayload.is_returned, false);
  assert.strictEqual(invPayload.tailor_local_id, tailor);
});

const tPayload = cs.payload('shop_tailors', tailor);
ok('الصانيعي بيطلع باسمه ونشاطه بس — مفيش تليفون ولا مرتب', () => {
  assert.strictEqual(tPayload.name, 'محمود');
  assert.strictEqual(tPayload.local_id, tailor);
  assert.strictEqual(tPayload.has_app, true);
  const text = JSON.stringify(tPayload);
  assert.ok(!text.includes('01000000001'), 'تليفون الصانيعي اتسرب');
  assert.ok(!text.includes('7000'), 'مرتب الصانيعي اتسرب');
});

ok('مفيش أي عمود فلوس جديد في الفاتورة المرفوعة', () => {
  const keys = Object.keys(invPayload);
  assert.ok(!keys.includes('balance'), 'رصيد العميل اتسرب');
  assert.ok(!keys.includes('expenses'), 'مصروفات اتسربت');
  // المدفوع/الباقي موجودين قبل كده وبيشوفهم العميل في تطبيقه
  assert.ok(keys.includes('remaining'));
});

ok('جدول الصنايعية في ترتيب الرفع بعد الفواتير', () => {
  assert.ok(cs.payload('shop_tailors', tailor));
  const src = fs.readFileSync(__dirname + '/../cloud-sync.js', 'utf8');
  assert.ok(/'shop_tailors'\]/.test(src), 'shop_tailors مش في TABLE_ORDER');
});

ok('الموظف له معرّف سحابي وطابور باسم shop_tailors', () => {
  const cols = db.prepare('PRAGMA table_info(employees)').all().map((c) => c.name);
  assert.ok(cols.includes('cloud_id'), 'employees ملهاش cloud_id');
  const trig = db.prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND name LIKE 'sync_q_shop_tailors%'").all();
  assert.ok(trig.length >= 1, 'مفيش trigger للصنايعية');
});

ok('رصيد العميل مش في المزامنة', () => {
  const c = cs.payload('customers', cust);
  assert.strictEqual(c.points_balance, 0);
  assert.ok(!('current_balance' in c), 'رصيد العميل اترفع للسحابة');
  assert.ok(!('balance' in c));
});

console.log('\nALL OK (' + pass + ' checks)');
