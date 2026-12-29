// مزامنة تطبيق صاحب المحل: الحقول الجديدة اللي بتروح للسحابة، وجدول
// الصنايعية الخفيف. القاعدة في الذاكرة، ومفيش أي اتصال بالشبكة.
const assert = require('assert');
const fs = require('fs');
const Database = require('better-sqlite3');
const v14 = require('../database/redesign-v14');
const syncCloud = require('../database/sync-cloud');
const { CloudSync } = require('../cloud-sync');

const db = new Database(':memory:');
db.pragma('foreign_keys = ON');
db.exec(fs.readFileSync(__dirname + '/../database/schema.sql', 'utf8'));
const runSafe = (s) => { try { db.exec(s); } catch (e) {} };
v14.migrate(db, runSafe);
syncCloud.migrate(db, runSafe);

const cs = new CloudSync(db, {});
cs.setConfig({ cloud_url: 'https://example.invalid', anon_key: 'x', shop_id: '11111111-1111-1111-1111-111111111111', sync_token: 'y', enabled: '1' });

const tailor = Number(db.prepare("INSERT INTO employees (name, job_title, app_access, phone, monthly_salary) VALUES ('محمود','ترزي',1,'01000000001',7000)").run().lastInsertRowid);
const cust = Number(db.prepare("INSERT INTO customers (name, phone, current_balance) VALUES ('أحمد','01000000002',250)").run().lastInsertRowid);
const inv = Number(db.prepare(`INSERT INTO invoices (invoice_number, customer_id, tailor_id, invoice_date, status, net_total, amount_paid, remaining, pickup_at, express_percent, is_returned, created_at)
  VALUES ('INV-9', ?, ?, '2026-12-28', 'تحت الشغل', 800, 300, 500, '2026-12-26T14:30', 50, 0, '2026-12-28 09:15:00')`).run(cust, tailor).lastInsertRowid);

let pass = 0;
const pending = [];
const ok = (label, fn) => {
  const r = fn();
  const done = () => { pass += 1; console.log('PASS  ' + label); };
  if (r && typeof r.then === 'function') { pending.push(r.then(done)); return; }
  done();
};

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
  const line = src.slice(src.indexOf('const TABLE_ORDER'), src.indexOf('];', src.indexOf('const TABLE_ORDER')));
  assert.ok(line.includes("'shop_tailors'"), 'shop_tailors مش في TABLE_ORDER');
  assert.ok(line.includes("'treasury'"), 'جداول الفلوس مش في TABLE_ORDER');
});

ok('الموظف له معرّف سحابي وطابور باسم shop_tailors', () => {
  const cols = db.prepare('PRAGMA table_info(employees)').all().map((c) => c.name);
  assert.ok(cols.includes('cloud_id'), 'employees ملهاش cloud_id');
  const trig = db.prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND name LIKE 'sync_q_shop_tailors%'").all();
  assert.ok(trig.length >= 1, 'مفيش trigger للصنايعية');
});

ok('رصيد العميل بيتزامن (الآجل) من غير أي فلوس تانية', () => {
  const c = cs.payload('customers', cust);
  assert.strictEqual(c.points_balance, 0);
  assert.strictEqual(c.balance, 250);
  assert.ok(!Object.keys(c).some((k) => /expense|advance|salary|treasury/i.test(k)));
  assert.ok(!('current_balance' in c), 'الاسم المحلي للعمود مش بيطلع للسحابة');
});

// الفحوصات اللي بتحتاج await بتتنفذ هنا، وبعدها بنعلن النتيجة.
Promise.all(pending).then(() => {
  console.log('\nALL OK (' + pass + ' checks)');
}).catch((e) => {
  console.error('FAIL', e && e.message);
  process.exit(1);
});

// ── الفلوس: بتترفع لصاحب المحل بس، كصفوف في shop_money و shop_shifts ──
const tId = Number(db.prepare("INSERT INTO treasury (type, description, amount, balance_after, date, time, treasury_type) VALUES ('إيراد','فاتورة 12',500,1500,'2026-12-29','10:30','الخزينة')").run().lastInsertRowid);
const eId = Number(db.prepare("INSERT INTO expenses (type_name, amount, description, employee_id, payment_source, date, time) VALUES ('خيوط',80,'فاتورة مورد',?, 'الخزينة','2026-12-29','11:00')").run(tailor).lastInsertRowid);
const aId = Number(db.prepare("INSERT INTO advances (employee_id, amount, date, notes) VALUES (?,150,'2026-12-29','سلفة')").run(tailor).lastInsertRowid);
const sId = Number(db.prepare("INSERT INTO salary_payments (employee_id, month, net_salary, paid_date) VALUES (?, '2026-12', 7000, '2026-12-29')").run(tailor).lastInsertRowid);
const rId = Number(db.prepare("INSERT INTO returns (original_invoice_id, employee_id, return_date, total_returned, notes) VALUES (?,?, '2026-12-29', 200, 'مقاس غلط')").run(inv, tailor).lastInsertRowid);
const shId = Number(db.prepare("INSERT INTO shifts (employee_id, start_time, opening_cash, total_sales, total_expenses, invoice_count, status) VALUES (?, '2026-12-29 09:00:00', 400, 1200, 80, 3, 'مفتوح')").run(tailor).lastInsertRowid);

ok('الخزينة بتطلع كـ shop_money بنوع treasury', () => {
  const p = cs.payload('treasury', tId);
  assert.strictEqual(p.kind, 'treasury');
  assert.strictEqual(p.amount, 500);
  assert.strictEqual(p.direction, 'إيراد');
  assert.strictEqual(p.treasury_type, 'الخزينة');
  assert.strictEqual(p.balance_after, 1500);
  assert.strictEqual(p.local_id, tId);
});

ok('المصروف بيتطلع باسم النوع والموظف', () => {
  const p = cs.payload('expenses', eId);
  assert.strictEqual(p.kind, 'expense');
  assert.strictEqual(p.label, 'خيوط');
  assert.strictEqual(p.employee, 'محمود');
  assert.strictEqual(p.amount, 80);
  assert.strictEqual(p.direction, 'مصروف');
});

ok('السلفة والمرتب والمرتجع', () => {
  const a = cs.payload('advances', aId);
  assert.strictEqual(a.kind, 'advance'); assert.strictEqual(a.amount, 150); assert.strictEqual(a.employee, 'محمود');
  const s = cs.payload('salary_payments', sId);
  assert.strictEqual(s.kind, 'salary'); assert.strictEqual(s.amount, 7000); assert.strictEqual(s.label, '2026-12');
  const r = cs.payload('returns', rId);
  assert.strictEqual(r.kind, 'return'); assert.strictEqual(r.amount, 200); assert.strictEqual(r.label, 'INV-9');
});

ok('الوردية بتطلع كـ shop_shifts', () => {
  const p = cs.payload('shifts', shId);
  assert.strictEqual(p.employee, 'محمود');
  assert.strictEqual(p.opening_cash, 400);
  assert.strictEqual(p.total_sales, 1200);
  assert.strictEqual(p.invoice_count, 3);
  assert.strictEqual(p.status, 'مفتوح');
  // وقت البداية محلي في المحل، فلازم يطلع بفرق توقيت المحل عشان التطبيق
  // يعرضه صح (من غير الفرق كان بيتعرض متأخر بساعتين).
  assert.ok(/^2026-12-29T09:00:00[+-]\d\d:\d\d$/.test(p.started_at), 'وقت بداية الوردية لازم يكون لحظة بفرق توقيت المحل: ' + p.started_at);
});

ok('كل جداول الفلوس ليها معرّف سحابي وطابور', () => {
  for (const t of ['treasury', 'expenses', 'advances', 'salary_payments', 'returns', 'shifts']) {
    const cols = db.prepare('PRAGMA table_info(' + t + ')').all().map((c) => c.name);
    assert.ok(cols.includes('cloud_id'), t + ' ملهاش cloud_id');
    const trig = db.prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND name LIKE 'sync_q_" + t + "%'").all();
    assert.ok(trig.length >= 1, 'مفيش trigger لـ ' + t);
  }
});

ok('الفلوس بتروح لجدولها السحابي الصح في الدفعة', () => {
  const src = fs.readFileSync(__dirname + '/../cloud-sync.js', 'utf8');
  assert.ok(/treasury: 'shop_money'/.test(src), 'treasury مش متحوّل لـ shop_money');
  assert.ok(/shifts: 'shop_shifts'/.test(src), 'shifts مش متحوّل لـ shop_shifts');
});

// ── المسح من المحل بيوصل للسحابة ──
ok('العميل الممسوح بيتحفظ معرّفه السحابي للرفع', () => {
  const id = Number(db.prepare("INSERT INTO customers (name, phone) VALUES ('مستخدم 7','01090001777')").run().lastInsertRowid);
  db.prepare('UPDATE customers SET cloud_id = ? WHERE id = ?').run('22222222-2222-2222-2222-222222222222', id);
  db.prepare('DELETE FROM customers WHERE id = ?').run(id);
  const row = db.prepare("SELECT table_name, cloud_id FROM sync_deleted WHERE local_id = ?").get(id);
  assert.ok(row, 'مفيش صف في sync_deleted');
  assert.strictEqual(row.table_name, 'customers');
  assert.strictEqual(row.cloud_id, '22222222-2222-2222-2222-222222222222');
});

ok('الرفع بيبعت المسح لدالة السحابة وبيفضي الطابور', async () => {
  const sent = [];
  cs.call = async (fn, body) => { sent.push({ fn, body }); return { ok: true, applied: (body.p_items || []).length }; };
  const before = db.prepare('SELECT COUNT(*) AS n FROM sync_deleted').get().n;
  await cs.pushDeletes();
  const del = sent.find((x) => x.fn === 'shop_delete_rows');
  assert.ok(del, 'مفيش نداء shop_delete_rows');
  assert.strictEqual(del.body.p_items[0].table, 'customers');
  assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM sync_deleted').get().n, 0, 'الطابور مافضاش');
  assert.ok(before >= 1);
});

// ── أول تشغيل للنسخة الجديدة: فلوس آخر أسبوع بتترفع مرة واحدة ──
ok('ترحيل الفلوس مرة واحدة: آخر ٧ أيام بس، ومش بيتكرر', () => {
  const d2 = new Database(':memory:');
  d2.pragma('foreign_keys = ON');
  d2.exec(fs.readFileSync(__dirname + '/../database/schema.sql', 'utf8'));
  const safe2 = (s) => { try { d2.exec(s); } catch (e) {} };
  v14.migrate(d2, safe2);
  const emp2 = Number(d2.prepare("INSERT INTO employees (name, job_title) VALUES ('محمد','ترزي')").run().lastInsertRowid);
  d2.prepare("INSERT INTO treasury (type,description,amount,balance_after,date,time,treasury_type) VALUES ('إيراد','امبارح',300,1300,date('now','localtime','-1 day'),'09:00','الخزينة')").run();
  d2.prepare("INSERT INTO treasury (type,description,amount,balance_after,date,time,treasury_type) VALUES ('إيراد','قديمة',100,100,date('now','localtime','-40 days'),'09:00','الخزينة')").run();
  d2.prepare("INSERT INTO expenses (type_name,amount,description,date) VALUES ('خيوط',80,'مورد',date('now','localtime','-2 days'))").run();
  d2.prepare("INSERT INTO shifts (employee_id,start_time,status) VALUES (?,datetime('now'),'مفتوح')").run(emp2);
  syncCloud.migrate(d2, safe2);
  const queued = d2.prepare('SELECT table_name, COUNT(*) n FROM sync_queue GROUP BY table_name').all();
  const by = Object.fromEntries(queued.map((r) => [r.table_name, r.n]));
  assert.strictEqual(by.treasury, 1, 'المفروض حركة امبارح بس تترفع');
  assert.strictEqual(by.expenses, 1);
  assert.strictEqual(by.shifts, 1);
  syncCloud.migrate(d2, safe2);
  const again = d2.prepare("SELECT COUNT(*) n FROM sync_queue WHERE table_name='treasury'").get().n;
  assert.strictEqual(again, 1, 'الترحيل اتكرر');
});
