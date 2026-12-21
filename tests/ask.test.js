// اسأل نظامك: كل إجابة لازم تطلع من داتابيز المحل نفسها، والأرقام تطابق اللي
// محسوب بالإيد على بيانات ثابتة. وكمان: مفيش أي كتابة في الداتابيز.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');

const root = path.join(__dirname, '..');
const ask = require(path.join(root, 'database/ask.js'));
const { ensureColumns } = require(path.join(root, 'database/ensure-columns.js'));

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'elt-ask-'));
const db = new Database(path.join(dir, 'el-tarzy.db'));
db.pragma('foreign_keys = ON');
db.exec(fs.readFileSync(path.join(root, 'database/schema.sql'), 'utf8'));
ensureColumns(db, () => {});

const TODAY = '2026-12-21';
const YEST = '2026-12-20';
const D2 = '2026-12-19';
const D3 = '2026-12-18';
const day = (d) => d;

const cust = (name) => db.prepare('INSERT INTO customers (name, phone, created_at) VALUES (?,?,?)')
  .run(name, '01000000000', '2026-12-01 10:00:00').lastInsertRowid;
const A = cust('أحمد سامي'), B = cust('محمود عبد العال'), C = cust('مصطفى كامل');

const emp = (name, type) => db.prepare('INSERT INTO employees (name, job_title, employee_type, is_active) VALUES (?,?,?,1)')
  .run(name, 'خياط', type || 'خياط').lastInsertRowid;
const T1 = emp('عم صابر'), T2 = emp('محمد عبد الرحمن');

function invoice(o) {
  const id = db.prepare(`INSERT INTO invoices
    (invoice_number, customer_id, tailor_id, invoice_date, net_total, amount_paid, remaining,
     status, is_returned, is_held, needs_pricing, ready_at, delivered_at, pickup_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    o.num, o.customer_id, o.tailor_id || null, o.date, o.net_total, o.paid, o.remaining,
    o.status, o.returned || 0, o.held || 0, o.pricing || 0,
    o.ready_at || null, o.delivered_at || null, o.pickup_at || null).lastInsertRowid;
  db.prepare('INSERT INTO invoice_items (invoice_id, service_name, sell_price, quantity, total) VALUES (?,?,?,1,?)')
    .run(id, o.item || 'بدلة', o.net_total, o.net_total);
  return id;
}

// النهاردة: فاتورة متسلمة بالكامل + فاتورة تحت الشغل عليها باقي + معلقة من الصنايعي + مرتجعة
invoice({ num: 'INV-1', customer_id: A, tailor_id: T1, date: TODAY, net_total: 1000, paid: 1000, remaining: 0, status: 'تم التسليم', delivered_at: TODAY + ' 12:00:00', item: 'بدلة كاملة' });
invoice({ num: 'INV-2', customer_id: B, tailor_id: T2, date: TODAY, net_total: 500, paid: 200, remaining: 300, status: 'تحت الشغل' });
invoice({ num: 'INV-3', customer_id: C, date: TODAY, net_total: 0, paid: 0, remaining: 0, status: 'تحت الشغل', held: 1, pricing: 1, item: 'قميص' });
invoice({ num: 'INV-4', customer_id: C, date: TODAY, net_total: 900, paid: 900, remaining: 0, status: 'تم التسليم', returned: 1 });
// امبارح: جاهز للاستلام (ميعاده عدى بس الشغل خلص - مش متأخر)
invoice({ num: 'INV-5', customer_id: A, tailor_id: T1, date: YEST, net_total: 800, paid: 800, remaining: 0, status: 'في انتظار الاستلام', ready_at: YEST + ' 09:00:00', pickup_at: YEST + ' 10:00:00' });
// من 3 أيام: تحت الشغل وميعاد استلامه عدى من يومين
invoice({ num: 'INV-6', customer_id: B, tailor_id: T2, date: D3, net_total: 700, paid: 0, remaining: 700, status: 'تحت الشغل', pickup_at: D2 + ' 17:00:00' });

const exp = (type, amount, date) => db.prepare('INSERT INTO expenses (type_name, amount, date, description) VALUES (?,?,?,?)')
  .run(type, amount, date, type);
exp('قماش', 300, TODAY);
exp('بوفيه', 100, TODAY);
exp('كهرباء', 250, YEST);

db.prepare("INSERT INTO advances (employee_id, amount, date, notes) VALUES (?,?,?,?)").run(T1, 500, TODAY, 'سلفة');
db.prepare("INSERT INTO advances (employee_id, amount, date, notes) VALUES (?,?,?,?)").run(T2, 300, '2026-11-10', 'سلفة قديمة');

const before = db.prepare('SELECT total_changes() AS c').get().c;
const snap = (function () {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all();
  const out = {};
  for (const t of tables) out[t.name] = db.prepare('SELECT COUNT(*) AS c FROM "' + t.name + '"').get().c;
  return out;
})();

function a(question, today) {
  return ask.ask(db, question, { today: today || TODAY });
}
function rowsOf(ans) { return ans.rows.map(r => [r.label, r.value]); }
function row(ans, label) { const r = ans.rows.find(x => x.label === label); return r ? r.value : undefined; }

// ─── مبيعات النهاردة ────────────────────────────────────────────────────────
let s = a('كام مبيعات النهاردة؟');
assert.strictEqual(s.value, '1,500', 'sales today value: ' + s.value);
assert.strictEqual(row(s, 'عدد الأوردرات'), '3 أوردر', 'order count: ' + row(s, 'عدد الأوردرات'));
assert.strictEqual(row(s, 'متوسط الأوردر'), '500 ج', 'average: ' + row(s, 'متوسط الأوردر'));
assert.strictEqual(row(s, 'أكبر أوردر'), '1,000 ج');
assert.strictEqual(row(s, 'لسه متبقي منها'), '300 ج');
assert.strictEqual(s.understood, 'مبيعات النهاردة');
assert.ok(/^SELECT/i.test(s.sql), 'sql shown is not a SELECT');

// ─── فلوس العملاء ───────────────────────────────────────────────────────────
let r = a('مين عنده فلوس عندنا؟');
assert.strictEqual(r.value, '1,000', 'receivables: ' + r.value);
assert.strictEqual(r.caption, 'عند عميل واحد', 'receivables caption: ' + r.caption);
assert.deepStrictEqual(rowsOf(r), [['محمود عبد العال', '1,000 ج']], 'receivables rows: ' + JSON.stringify(rowsOf(r)));
assert.strictEqual(r.rows[0].sub, 'فاتورتين', 'receivables sub: ' + r.rows[0].sub);

// ─── متأخرات ────────────────────────────────────────────────────────────────
let l = a('فيه أوردرات متأخرة؟');
assert.strictEqual(l.value, '1', 'late count: ' + l.value);
assert.strictEqual(l.rows[0].value, 'متأخر يومين', 'late days: ' + l.rows[0].value);

// ─── جاهز للاستلام ──────────────────────────────────────────────────────────
let rd = a('كام أوردر جاهز للاستلام؟');
assert.strictEqual(rd.value, '1', 'ready count: ' + rd.value);
assert.strictEqual(rd.rows[0].label, 'أحمد سامي');

// ─── تحت الشغل ──────────────────────────────────────────────────────────────
let pr = a('كام أوردر تحت الشغل؟');
// المعلقة (INV-3) مش «تحت الشغل» — مستنية تسعير الأول
assert.strictEqual(pr.value, '2', 'in progress (INV-2, INV-6): ' + pr.value);

// ─── مصاريف ─────────────────────────────────────────────────────────────────
let e = a('كام مصاريف النهاردة؟');
assert.strictEqual(e.value, '400', 'expenses today: ' + e.value);
assert.strictEqual(e.caption, '2 حركة مصروف');
let eY = a('مصاريف امبارح');
assert.strictEqual(eY.value, '250', 'expenses yesterday: ' + eY.value);

// ─── صافي ───────────────────────────────────────────────────────────────────
let n = a('صافي النهاردة كام؟');
// المدفوع من فواتير النهاردة (1,000 + 200 + 0) − مصاريف (400) − سلفة اليوم (500) = 300
assert.strictEqual(n.value, '300', 'net today: ' + n.value);
assert.strictEqual(row(n, 'السلف والمرتبات'), '500 ج');
assert.strictEqual(row(n, 'الدخل (المدفوع + إيرادات)'), '1,200 ج');

// ─── سلف ────────────────────────────────────────────────────────────────────
let adv = a('السلف الشهر ده كام؟');
assert.strictEqual(adv.value, '500', 'advances this month: ' + adv.value);
assert.strictEqual(adv.rows[0].label, 'عم صابر');
assert.strictEqual(adv.caption, 'سلفة واحدة في الشهر ده', 'advances caption: ' + adv.caption);

// ─── عملاء ──────────────────────────────────────────────────────────────────
let c = a('كام عميل عندنا؟');
assert.strictEqual(c.value, '3');
assert.strictEqual(row(c, 'اتعاملوا معانا آخر 30 يوم'), '3 عملاء');

// ─── أحسن عميل ──────────────────────────────────────────────────────────────
let tc = a('مين أحسن عميل الشهر ده؟');
assert.strictEqual(tc.value, 'أحمد سامي', 'top customer: ' + tc.value);
assert.strictEqual(row(tc, 'إجمالي اللي اتحسب'), '1,800 ج');

// ─── أحسن خياط ──────────────────────────────────────────────────────────────
let t = a('مين أحسن خياط الشهر ده؟');
assert.strictEqual(t.value, 'عم صابر', 'best tailor: ' + t.value);
assert.strictEqual(row(t, 'أوردرات خلصها'), '1 أوردر');
assert.strictEqual(t.caption, '1 أوردر متسلم من خياط واحد', 'tailor caption: ' + t.caption);

// ─── اتسلم ──────────────────────────────────────────────────────────────────
let d = a('كام أوردر اتسلم النهاردة؟');
assert.strictEqual(d.value, '1', 'delivered today: ' + d.value);
assert.strictEqual(d.caption, 'بقيمة 1,000 ج');

// ─── أوردرات النهاردة بالحالات ──────────────────────────────────────────────
let o = a('كام أوردر النهاردة؟');
assert.strictEqual(o.value, '4', 'orders today (all statuses): ' + o.value);
assert.deepStrictEqual(rowsOf(o).slice().sort(), [['تحت الشغل', '2 أوردر'], ['تم التسليم', '2 أوردر']].sort(), 'status split: ' + JSON.stringify(rowsOf(o)));

// ─── معلقة ──────────────────────────────────────────────────────────────────
let h = a('فيه فواتير معلقة؟');
assert.strictEqual(h.value, '1', 'held count: ' + h.value);
assert.strictEqual(h.rows[0].label, 'مصطفى كامل');

// ─── مش فاهم ────────────────────────────────────────────────────────────────
let u = a('الجو النهاردة عامل ايه');
assert.strictEqual(u.kind, 'help');
assert.strictEqual(u.sql, '');
assert.ok(u.followups.length >= 3);

// ─── كل استعلام معروض لازم يكون قراءة ──────────────────────────────────────
const questions = ask.SUGGEST.concat(['صافي الشهر ده', 'مين أحسن خياط الأسبوع ده', 'فيه فواتير معلقة؟', 'كام عميل', 'أوردرات امبارح']);
for (const qq of questions) {
  const ans = a(qq);
  if (ans.sql) assert.ok(/^\s*(SELECT|WITH)\b/i.test(ans.sql), 'not read-only: ' + qq + ' → ' + ans.sql.slice(0, 40));
  assert.ok(ans.understood && ans.title, 'missing understood/title for ' + qq);
}

// ─── مفيش أي كتابة في داتابيز المحل ─────────────────────────────────────────
const after = db.prepare('SELECT total_changes() AS c').get().c;
assert.strictEqual(after, before, 'the ask engine wrote to the database');

// ─── ولا صف اتغير ولا اتزود ──────────────────────────────────────────────────
function snapshot() {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all();
  const out = {};
  for (const t of tables) out[t.name] = db.prepare('SELECT COUNT(*) AS c FROM "' + t.name + '"').get().c;
  return out;
}
const snapAfter = snapshot();
for (const t of Object.keys(snapAfter)) {
  assert.strictEqual(snapAfter[t], snap[t], 'rows changed in ' + t);
}

console.log('ALL OK ask');
