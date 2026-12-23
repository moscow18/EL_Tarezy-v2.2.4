// مصروف أو سلفة: الصف وحركة الخزينة في نداء واحد جوه transaction واحدة.
// الاختبار بيشتغل على قاعدة مؤقتة في مجلد مؤقت (مش قاعدة المحل)، وبيخلّي الكتابة
// التانية تفشل بترigger على الخزينة، ويتأكد إن مفيش صف مصروف ولا سلفة اتساب ورا.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const load = require('./harness.js');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'elt-exp-adv-'));
const h = load(path.join(__dirname, '..'), dir);
const db = h.db;

const owner = Number(db.prepare("INSERT INTO employees (name, job_title, employee_type, is_active) VALUES ('صاحب المحل','مالك','مالك',1)").run().lastInsertRowid);
const emp = Number(db.prepare("INSERT INTO employees (name, job_title, employee_type, is_active) VALUES ('سيد','بائع','موظف',1)").run().lastInsertRowid);
const bcrypt = require('bcryptjs');
db.prepare("INSERT INTO users (employee_id, username, password_hash, role, is_active) VALUES (?,?,?,?,1)")
  .run(owner, 'owner1', bcrypt.hashSync('1234', 4), 'owner');
h.call('auth:login', 'owner1', '1234');
h.call('shift:start', 1000);

const count = (t) => db.prepare(`SELECT COUNT(*) c FROM ${t}`).get().c;
const balance = (t) => Number(db.prepare("SELECT COALESCE(SUM(CASE WHEN type='إيراد' THEN amount ELSE -amount END),0) v FROM treasury WHERE treasury_type=?").get(t).v) || 0;

// ─── الحالة السليمة: الصف وحركة الخزينة الاتنين ──────────────────────────
const ok = h.call('expenses:add', { type_name: 'كهرباء', amount: 200, description: 'فاتورة', payment_source: 'الخزينة' });
assert.ok(ok.success, 'المصروف السليم فشل: ' + ok.error);
assert.strictEqual(count('expenses'), 1, 'صف المصروف مش مكتوب');
assert.strictEqual(balance('الخزينة'), -200, 'حركة الخزينة مش مكتوبة');

const okAdv = h.call('advances:add', { employee_id: emp, amount: 150, notes: 'سلفة', treasury_type: 'الخزينة' });
assert.ok(okAdv.success, 'السلفة السليمة فشلت: ' + okAdv.error);
assert.strictEqual(count('advances'), 1, 'صف السلفة مش مكتوب');
assert.strictEqual(balance('الخزينة'), -350, 'حركة سلفة الخزينة مش مكتوبة');

// ─── الكتابة التانية تفشل: مفيش صف يتساب ─────────────────────────────────
// أي حركة خزينة جديدة بتترفض، وده اللي كان بيحصل لما النداء التاني يفشل
db.exec(`CREATE TRIGGER block_treasury BEFORE INSERT ON treasury
         WHEN NEW.description LIKE '%مرفوض%'
         BEGIN SELECT RAISE(ABORT, 'treasury refused'); END`);

const beforeExp = count('expenses'), beforeAdv = count('advances'), beforeBal = balance('الخزينة');
const badExp = h.call('expenses:add', { type_name: 'مرفوض', amount: 500, description: 'مرفوض', payment_source: 'الخزينة' });
assert.strictEqual(badExp.success, false, 'مصروف اتحفظ رغم إن حركة الخزينة فشلت');
assert.ok(/treasury refused/.test(badExp.error || ''), 'الخطأ مش واضح: ' + badExp.error);
assert.strictEqual(count('expenses'), beforeExp, 'صف المصروف اتساب بعد فشل حركة الخزينة');
assert.strictEqual(balance('الخزينة'), beforeBal, 'رصيد الخزينة اتغير رغم الفشل');

const badAdv = h.call('advances:add', { employee_id: emp, amount: 300, notes: 'مرفوض', treasury_type: 'الخزينة' });
assert.strictEqual(badAdv.success, false, 'سلفة اتحفظت رغم إن حركة الخزينة فشلت');
assert.strictEqual(count('advances'), beforeAdv, 'صف السلفة اتساب بعد فشل حركة الخزينة');
assert.strictEqual(balance('الخزينة'), beforeBal, 'رصيد الخزينة اتغير بعد فشل السلفة');

// ─── الطريقة القديمة (نداءين من الشاشة) كانت بتسيب صف يتيم ─────────────────
// ده اللي اتصلح: نفس الفشل، بس بالطريقة القديمة، بيسيب مصروف بلا فلوس
const oldRow = h.call('db:run', 'INSERT INTO expenses (type_name, amount, description, payment_source, date, time) VALUES (?,?,?,?,?,?)',
  ['مرفوض', 400, 'مرفوض', 'الخزينة', new Date().toISOString().slice(0, 10), '10:00']);
assert.ok(oldRow.success, 'الطريقة القديمة: صف المصروف مش مكتوب');
const oldTreasury = h.call('db:addTreasuryEntry', 'مصروف', 'مرفوض: مرفوض', 400, 'الخزينة');
assert.strictEqual(oldTreasury.success, false, 'الطريقة القديمة: حركة الخزينة عدّت');
const orphansOld = db.prepare(`SELECT COUNT(*) c FROM expenses WHERE type_name='مرفوض' AND description='مرفوض'`).get().c;
assert.ok(Number(orphansOld) >= 1, 'المفروض الطريقة القديمة تسيب صف يتيم، وده اللي بنصلحه');
db.prepare("DELETE FROM expenses WHERE type_name='مرفوض' AND description='مرفوض'").run();

// ─── وبعد ما الفشل يتشال، الشغل بيرجع عادي ────────────────────────────────
db.exec('DROP TRIGGER block_treasury');
const again = h.call('expenses:add', { type_name: 'بوفيه', amount: 75, description: '', payment_source: 'الخزينة' });
assert.ok(again.success, 'المصروف مش رجع يشتغل بعد الفشل: ' + again.error);
assert.strictEqual(count('expenses'), beforeExp + 1, 'المصروف الجديد مش مكتوب');
assert.strictEqual(balance('الخزينة'), beforeBal - 75, 'رصيد الخزينة مش متحرك بالمصروف الجديد');

// ─── ولا صف بلا حركة في الداتابيز كلها ────────────────────────────────────
const orphanExpenses = db.prepare(`SELECT COUNT(*) c FROM expenses e WHERE e.date = date('now','localtime')
  AND NOT EXISTS (SELECT 1 FROM treasury t WHERE t.description LIKE e.type_name || '%' AND t.amount = e.amount)`).get().c;
assert.strictEqual(Number(orphanExpenses), 0, 'فيه مصروف بلا حركة خزينة');

console.log('expense-advance-atomic: all checks passed');
