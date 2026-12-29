// اسأل نظامك جوّه البرنامج نفسه: الدخول، الصلاحية، والقراءة من نفس الداتابيز اللي
// المحل شغال عليها. من غير Electron: نفس الـ handlers بتشتغل على داتابيز حقيقية
// عملها database/db.js بمigrations بتاعته.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const load = require('./harness.js');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'elt-ask-shop-'));
// من غير دخول عن قصد: الاختبار ده بيتأكد إن السؤال محتاج جلسة
const h = load(path.join(__dirname, '..'), dir, { login: false });
const db = h.db;

// ─── من غير تسجيل دخول مفيش أسئلة ───────────────────────────────────────────
const anon = h.call('ask:question', 'كام مبيعات النهاردة؟');
assert.strictEqual(anon.success, false, 'asked without a login');
assert.ok(/ACCESS_DENIED|تسجل/.test(anon.error || ''), 'wrong refusal: ' + anon.error);

const login = h.call('auth:login', 'admin', '1234');
assert.ok(login.success, 'admin login failed: ' + JSON.stringify(login));

// ─── بيانات حقيقية بنفس أعمدة البرنامج ──────────────────────────────────────
const today = (function () { const d = new Date(); const p = n => (n < 10 ? '0' : '') + n; return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()); })();
const cust = db.prepare("INSERT INTO customers (name, phone) VALUES ('عميل السؤال','01011112222')").run().lastInsertRowid;
const tailor = db.prepare("INSERT INTO employees (name, job_title, employee_type, is_active) VALUES ('خياط السؤال','خياط','خياط',1)").run().lastInsertRowid;
const inv = db.prepare(`INSERT INTO invoices (invoice_number, customer_id, tailor_id, invoice_date, net_total, amount_paid, remaining, status, is_returned, is_held)
  VALUES ('ASK-1', ?, ?, ?, 1250, 500, 750, 'تحت الشغل', 0, 0)`).run(cust, tailor, today).lastInsertRowid;
db.prepare("INSERT INTO invoice_items (invoice_id, service_name, sell_price, quantity, total) VALUES (?, 'بدلة', 1250, 1, 1250)").run(inv);
db.prepare("INSERT INTO expenses (type_name, amount, date) VALUES ('خيوط', 250, ?)").run(today);

// ─── السؤال بيرجع إجابة + الاستعلام ─────────────────────────────────────────
const sales = h.call('ask:question', 'كام مبيعات النهاردة؟');
assert.ok(sales.success, 'ask failed: ' + sales.error);
assert.strictEqual(sales.data.value, '1,250', 'sales value: ' + sales.data.value);
assert.ok(/SELECT/.test(sales.data.sql), 'no sql shown');
assert.ok(sales.data.understood.indexOf('مبيعات') >= 0, 'understood: ' + sales.data.understood);

const rec = h.call('ask:question', 'مين عنده فلوس عندنا؟');
assert.strictEqual(rec.data.value, '750', 'receivables: ' + rec.data.value);

const exp = h.call('ask:question', 'كام مصاريف النهاردة؟');
assert.strictEqual(exp.data.value, '250', 'expenses: ' + exp.data.value);

const sug = h.call('ask:suggest');
assert.ok(sug.success && sug.data.questions.length >= 4, 'suggest broken');

// ─── الاستعلام اللي بيتعرض هو اللي اتشغل: نجربه لوحده ─────────────────────
const shown = sales.data.sql;
const rerun = db.prepare(shown).all();
assert.strictEqual(String(rerun[0].total), '1250', 'the shown SQL does not return the answer');

// ─── ولا صف اتغير من الأسئلة ────────────────────────────────────────────────
const before = db.prepare('SELECT total_changes() AS c').get().c;
h.call('ask:question', 'صافي النهاردة كام؟');
h.call('ask:question', 'مين أحسن خياط الشهر ده؟');
h.call('ask:question', 'فيه أوردرات متأخرة؟');
assert.strictEqual(db.prepare('SELECT total_changes() AS c').get().c, before, 'ask wrote to the database');

// ─── الأدوار: المدير بيسأل، والكاشير والخياط ممنوعين ────────────────────────
const roles = require(path.join(__dirname, '..', 'database/roles.js'));
const bcrypt = require('bcryptjs');
assert.strictEqual(roles.capsFor('cashier').indexOf('reports.view'), -1, 'cashier must not have reports.view');
assert.ok(roles.capsFor('manager').indexOf('reports.view') >= 0, 'manager lost reports.view');
assert.strictEqual(roles.capsFor('manager').indexOf('finance.salaries'), -1, 'manager must not have salaries');
assert.ok(roles.capsFor('owner')[0] === '*', 'owner lost full access');

const mkUser = (username, role) => db.prepare(
  'INSERT INTO users (employee_id, username, password_hash, role, is_active) VALUES (NULL, ?, ?, ?, 1)'
).run(username, bcrypt.hashSync('1234', 10), role).lastInsertRowid;
mkUser('manager1', 'manager');
mkUser('cashier1', 'cashier');
mkUser('craftsman1', 'craftsman');

function loginAs(username) {
  h.call('auth:logout');
  const r = h.call('auth:login', username, '1234');
  assert.ok(r.success, username + ' login failed: ' + JSON.stringify(r));
}

// المدير: بيسأل عن المبيعات والحسابات، وممنوع من المرتبات والخصومات
loginAs('manager1');
const mSales = h.call('ask:question', 'كام مبيعات النهاردة؟');
assert.ok(mSales.success, 'manager sales failed: ' + mSales.error);
assert.notStrictEqual(mSales.data.kind, 'denied', 'manager refused a report he can open');
assert.strictEqual(mSales.data.value, '1,250', 'manager sales value: ' + mSales.data.value);

for (const q of ['حسابات الرواتب الشهر ده', 'المرتبات الشهر ده كام؟', 'الخصومات الشهر ده', 'الحوافز الشهر ده']) {
  const r = h.call('ask:question', q);
  assert.ok(r.success, 'manager ask failed: ' + r.error);
  assert.strictEqual(r.data.kind, 'denied', 'manager got an answer for ' + q + ': ' + r.data.kind);
  assert.strictEqual(r.data.sql, '', 'SQL built for a refused question: ' + q);
}
const mSug = h.call('ask:suggest');
assert.ok(mSug.success, 'manager suggest failed');
const mQs = (mSug.data.catalog || []).reduce((all, g) => all.concat(g.questions), []);
assert.ok(mQs.length > 20, 'manager catalogue too small');
for (const q of ['حسابات الرواتب الشهر ده', 'الخصومات الشهر ده', 'الحوافز الشهر ده']) {
  assert.strictEqual(mQs.indexOf(q), -1, 'refused question in manager catalogue: ' + q);
  assert.strictEqual((mSug.data.questions || []).indexOf(q), -1, 'refused question in manager chips: ' + q);
}

// الكاشير والخياط: الصفحة نفسها ممنوعة (زي التقارير)، والاستدعاء المباشر بيترفض
for (const who of ['cashier1', 'craftsman1']) {
  loginAs(who);
  const r = h.call('ask:question', 'كام مبيعات النهاردة؟');
  assert.strictEqual(r.success, false, who + ' was answered');
  assert.ok(/ACCESS_DENIED|تسجل/.test(r.error || ''), who + ' refusal message: ' + r.error);
  const s2 = h.call('ask:suggest');
  assert.strictEqual(s2.success, false, who + ' got suggestions');
}

// المالك: كل حاجة
loginAs('admin');
const oSal = h.call('ask:question', 'حسابات الرواتب الشهر ده');
assert.ok(oSal.success && oSal.data.kind !== 'denied', 'owner refused salaries');
assert.ok(oSal.data.sql, 'owner got no SQL for salaries');

console.log('ALL OK ask-shop');
