// صلاحيات «اسأل نظامك»: كل سؤال بيتقفل بالصلاحية اللي بتحكم نفس البيانات في
// باقي البرنامج. الاختبار ده بيبني نفس الأدوار اللي في database/roles.js
// (مالك، مدير، كاشير، خياط) وبيتأكد من حاجتين: اللي بياخده كل دور، واللي
// بيتمنع منه — وكمان إن السؤال الممنوع مش ظاهر في الاقتراحات ولا في القايمة،
// وإن الممنوع مابيتبنيش ليه أي استعلام أصلاً.
const assert = require('assert');
const path = require('path');
const Database = require('better-sqlite3');

const root = path.join(__dirname, '..');
const ask = require(path.join(root, 'database/ask.js'));
const roles = require(path.join(root, 'database/roles.js'));
const fx = require(path.join(__dirname, 'fixtures/ask-shop.js'));

const { db } = fx.build(Database, root);
const TODAY = fx.TODAY;

function canFor(role, settings) {
  const caps = roles.capsFor(role, settings || {});
  return (cap) => caps[0] === '*' || caps.indexOf(cap) >= 0;
}
// داتابيز بتعد الضربات: بنتأكد إن السؤال الممنوع مابيعملش ولا SELECT
function countingDb(inner) {
  const calls = [];
  const wrapped = {
    prepare(sql) { calls.push(String(sql)); return inner.prepare(sql); },
    pragma(...a) { return inner.pragma(...a); }
  };
  return { db: wrapped, calls };
}

const askAs = (role, q, settings) => ask.ask(db, q, { today: TODAY, can: canFor(role, settings) });

// ─── الأدوار زي ما هي في البرنامج ───────────────────────────────────────────
const ownerCaps = roles.capsFor('owner');
const managerCaps = roles.capsFor('manager');
const cashierCaps = roles.capsFor('cashier');
const craftsmanCaps = roles.capsFor('craftsman');
assert.ok(ownerCaps[0] === '*', 'المالك لازم يكون عنده كل حاجة');
assert.strictEqual(managerCaps.indexOf('finance.salaries'), -1, 'المدير لازم يكون ممنوع من المرتبات');
assert.strictEqual(managerCaps.indexOf('reports.view'), 0 > 1 ? -1 : managerCaps.indexOf('reports.view'), 'sanity');
assert.ok(managerCaps.indexOf('reports.view') >= 0, 'المدير لازم يشوف التقارير');
assert.strictEqual(cashierCaps.indexOf('reports.view'), -1, 'الكاشير ممنوع من التقارير');
assert.strictEqual(craftsmanCaps.indexOf('reports.view'), -1, 'الخياط ممنوع من التقارير');

// ─── المالك: كل حاجة ────────────────────────────────────────────────────────
const everything = [
  'كام مبيعات النهاردة؟', 'المرتجعات الشهر ده', 'فاتورة رقم INV-2 فيها ايه؟',
  'مين عنده فلوس عندنا؟', 'مين أحسن عميل الشهر ده؟', 'كشف حساب أحمد سامي',
  'كام مصاريف النهاردة؟', 'أعلى أنواع المصروفات الشهر ده', 'رصيد الخزينة كام؟',
  'قايمة الدخل الشهر ده', 'حسابات الرواتب الشهر ده', 'الخصومات الشهر ده', 'الحوافز الشهر ده',
  'السلف الشهر ده كام؟', 'عدد الموظفين', 'مين حاضر النهاردة؟', 'الاجازات الشهر ده',
  'العهد اللي في إيد الموظفين', 'شغل كل خياط', 'مين أحسن خياط الشهر ده؟',
  'عدد الخدمات والأصناف', 'سعر تعديل بدلة', 'سجل العمليات', 'آخر نسخة احتياطية',
  'آخر شيفت كان فيه فرق كاش؟', 'فيه رسايل عملاء جديدة؟', 'فلوس الموردين', 'المشتريات الشهر ده',
  'عدد الموردين', 'نقاط العملاء', 'كام عميل عندنا؟', 'كام أوردر جاهز للاستلام؟'
];
for (const q of everything) {
  const ans = askAs('owner', q);
  assert.notStrictEqual(ans.kind, 'denied', 'المالك اتمنع من: ' + q);
  assert.ok(ans.sql, 'المالك أخد إجابة من غير استعلام: ' + q);
}

// ─── المدير: كل حاجة إلا المرتبات والخصومات والحوافز ────────────────────────
const managerAllowed = [
  'كام مبيعات النهاردة؟', 'كام أوردر النهاردة؟', 'فيه أوردرات متأخرة؟',
  'مين عنده فلوس عندنا؟', 'كشف حساب أحمد سامي', 'كام مصاريف النهاردة؟',
  'رصيد الخزينة كام؟', 'قايمة الدخل الشهر ده', 'المشتريات الشهر ده', 'فلوس الموردين',
  'عدد الموظفين', 'مين حاضر النهاردة؟', 'الاجازات الشهر ده', 'السلف الشهر ده كام؟',
  'سجل العمليات', 'آخر نسخة احتياطية', 'آخر شيفت كان فيه فرق كاش؟',
  'شغل كل خياط', 'فاتورة رقم INV-2 فيها ايه؟'
];
for (const q of managerAllowed) {
  const ans = askAs('manager', q);
  assert.notStrictEqual(ans.kind, 'denied', 'المدير اتمنع من سؤال مسموح: ' + q);
  assert.ok(ans.sql, 'المدير أخد إجابة من غير استعلام: ' + q);
}

const managerDenied = [
  ['حسابات الرواتب الشهر ده', 'salaries'],
  ['المرتبات الشهر ده كام؟', 'salaries'],
  ['مين قبض الشهر ده؟', 'salaries'],
  ['الخصومات الشهر ده', 'deductions'],
  ['خصم الموظف سيد إبراهيم', 'deductions'],
  ['الحوافز الشهر ده', 'incentives'],
  ['حافز عم صابر كام؟', 'incentives']
];
for (const [q, id] of managerDenied) {
  const ans = askAs('manager', q);
  assert.strictEqual(ans.kind, 'denied', 'المدير أخد إجابة على سؤال مرتبات/خصومات: ' + q + ' → ' + ans.kind);
  assert.strictEqual(ans.intent, id, 'السؤال اتمنع لنوع غلط: ' + q + ' → ' + ans.intent);
  assert.strictEqual(ans.sql, '', 'في استعلام اتبني لسؤال ممنوع: ' + q);
  assert.ok(ans.followups.length > 0, 'مفيش بديل مقترح بعد المنع: ' + q);
  // البدائل كلها مسموحة للمدير
  for (const f of ans.followups) {
    const alt = askAs('manager', f);
    assert.notStrictEqual(alt.kind, 'denied', 'اقتراح ممنوع على المدير: ' + f);
  }
}

// الممنوع مابيلمسش الداتابيز خالص
for (const q of ['حسابات الرواتب الشهر ده', 'الخصومات الشهر ده', 'الحوافز الشهر ده']) {
  const c = countingDb(db);
  const ans = ask.ask(c.db, q, { today: TODAY, can: canFor('manager') });
  assert.strictEqual(ans.kind, 'denied', 'مفيش منع: ' + q);
  assert.strictEqual(c.calls.length, 0, 'السؤال الممنوع عمل استعلام: ' + q + ' → ' + c.calls[0]);
}

// القايمة والاقتراحات بتتفلتر
const managerCatalog = ask.catalog(canFor('manager'));
const managerQuestions = managerCatalog.reduce((all, g) => all.concat(g.questions), []);
assert.ok(managerQuestions.length > 20, 'قايمة المدير صغيرة');
for (const banned of ['حسابات الرواتب الشهر ده', 'الخصومات الشهر ده', 'الحوافز الشهر ده']) {
  assert.strictEqual(managerQuestions.indexOf(banned), -1, 'سؤال مرتبات ظاهر في قايمة المدير: ' + banned);
}
const managerSuggest = ask.suggest(db, canFor('manager'));
assert.ok(managerSuggest.questions.length > 0, 'مفيش اقتراحات للمدير');
assert.strictEqual(managerSuggest.questions.indexOf('حسابات الرواتب الشهر ده'), -1);

// عدد الموظفين: المدير يشوف الأسماء والأدوار، من غير أي مرتب
const emp = askAs('manager', 'عدد الموظفين');
assert.ok(emp.rows.length > 0, 'مفيش موظفين');
assert.strictEqual(emp.sql.indexOf('monthly_salary'), -1, 'استعلام المدير بيجيب المرتبات');
for (const r of emp.rows) {
  assert.ok(!/ج$/.test(r.sub), 'مرتب ظاهر للمدير: ' + r.label + ' = ' + r.sub);
  assert.ok(/شغال|موقوف/.test(r.sub), 'حالة الموظف مش ظاهرة: ' + r.sub);
}
// والمالك يشوف المرتب
const empOwner = askAs('owner', 'عدد الموظفين');
assert.ok(empOwner.sql.indexOf('monthly_salary') >= 0, 'المالك مش شايف المرتبات');
assert.ok(/ج$/.test(empOwner.rows[0].sub), 'مرتب المالك مش ظاهر: ' + empOwner.rows[0].sub);

// ─── الكاشير: بيانات العملاء والأصناف بس ────────────────────────────────────
const cashierAllowed = [
  'كام عميل عندنا؟', 'مين عنده فلوس عندنا؟', 'كشف حساب أحمد سامي',
  'نقاط العملاء', 'سعر تعديل بدلة', 'عدد الخدمات والأصناف'
];
for (const q of cashierAllowed) {
  const ans = askAs('cashier', q);
  assert.notStrictEqual(ans.kind, 'denied', 'الكاشير اتمنع من سؤال مسموح: ' + q);
  assert.ok(ans.sql, 'الكاشير أخد إجابة من غير استعلام: ' + q);
}
const cashierDenied = [
  'كام مبيعات النهاردة؟', 'صافي النهاردة كام؟', 'كام مصاريف النهاردة؟',
  'رصيد الخزينة كام؟', 'قايمة الدخل الشهر ده', 'حسابات الرواتب الشهر ده',
  'الخصومات الشهر ده', 'عدد الموظفين', 'مين حاضر النهاردة؟', 'سجل العمليات',
  'آخر نسخة احتياطية', 'كام أوردر جاهز للاستلام؟', 'شغل كل خياط', 'المشتريات الشهر ده',
  'فاتورة رقم INV-2 فيها ايه؟'
];
for (const q of cashierDenied) {
  const ans = askAs('cashier', q);
  assert.strictEqual(ans.kind, 'denied', 'الكاشير أخد إجابة على سؤال ممنوع: ' + q + ' → ' + ans.kind);
  assert.strictEqual(ans.sql, '', 'في استعلام اتبني للكاشير: ' + q);
}
const cashierQuestions = ask.catalog(canFor('cashier')).reduce((all, g) => all.concat(g.questions), []);
assert.ok(cashierQuestions.length > 0, 'قايمة الكاشير فاضية');
for (const q of cashierDenied) {
  assert.strictEqual(cashierQuestions.indexOf(q), -1, 'سؤال ممنوع ظاهر في قايمة الكاشير: ' + q);
}
// كل سؤال في قايمة الكاشير فعلاً بيرد
for (const q of cashierQuestions) {
  const ans = askAs('cashier', q);
  assert.notStrictEqual(ans.kind, 'denied', 'قايمة الكاشير فيها سؤال مرفوض: ' + q);
  assert.ok(ans.sql, 'قايمة الكاشير فيها سؤال من غير استعلام: ' + q);
}

// ─── الخياط: مفيش أي سؤال ───────────────────────────────────────────────────
for (const q of ['كام مبيعات النهاردة؟', 'مين عنده فلوس عندنا؟', 'سعر تعديل بدلة', 'كام عميل عندنا؟']) {
  const ans = askAs('craftsman', q);
  assert.strictEqual(ans.kind, 'denied', 'الخياط أخد إجابة: ' + q);
  assert.strictEqual(ans.sql, '');
}
assert.strictEqual(ask.catalog(canFor('craftsman')).length, 0, 'الخياط عنده قايمة أسئلة');
assert.strictEqual(ask.suggest(db, canFor('craftsman')).questions.length, 0, 'الخياط عنده اقتراحات');

// ─── كل نوع سؤال ليه صلاحية معروفة، ومفيش نوع من غير صلاحية ────────────────
const known = new Set(['pos.use', 'customers.view', 'services.view', 'finance.view', 'reports.view',
  'reports.profit', 'hr.view', 'finance.salaries', 'audit.view', 'backup.run', 'appchat.view']);
for (const it of ask.INTENTS) {
  assert.ok(it.cap, 'نوع سؤال من غير صلاحية: ' + it.id);
  assert.ok(known.has(it.cap), 'صلاحية غير معروفة في البرنامج: ' + it.cap + ' (' + it.id + ')');
  assert.ok(Object.keys(roles.CAP_LABELS).indexOf(it.cap) >= 0, 'صلاحية مش موجودة في roles.js: ' + it.cap);
}

console.log('ALL OK ask-permissions');
