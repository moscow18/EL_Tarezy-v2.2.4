// اسأل نظامك جوّه البرنامج نفسه: الدخول، الصلاحية، والقراءة من نفس الداتابيز اللي
// المحل شغال عليها. من غير Electron: نفس الـ handlers بتشتغل على داتابيز حقيقية
// عملها database/db.js بمigrations بتاعته.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const load = require('./harness.js');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'elt-ask-shop-'));
const h = load(path.join(__dirname, '..'), dir);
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

// ─── الكاشير ممنوع زي ما هو ممنوع من التقارير ──────────────────────────────
h.call('auth:logout');
db.prepare("INSERT INTO users (employee_id, username, password_hash, role, is_active) VALUES (NULL, 'cashier1', 'x', 'cashier', 1)").run();
const roles = require(path.join(__dirname, '..', 'database/roles.js'));
assert.strictEqual(roles.capsFor('cashier').indexOf('reports.view'), -1, 'cashier must not have reports.view');
assert.ok(roles.capsFor('manager').indexOf('reports.view') >= 0, 'manager lost reports.view');
assert.ok(roles.capsFor('owner')[0] === '*', 'owner lost full access');

console.log('ALL OK ask-shop');
