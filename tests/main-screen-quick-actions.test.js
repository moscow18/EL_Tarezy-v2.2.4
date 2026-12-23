// سلفة and مصروف have to be one tap from the main screen, not buried in شئون
// الموظفين and الحسابات. They must write to the same tables those screens read,
// so an advance still comes out of the pay and an expense still hits the drawer.
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(ROOT, 'renderer', 'main-dashboard.html'), 'utf8');
const js = fs.readFileSync(path.join(ROOT, 'renderer', 'js', 'main-dashboard.js'), 'utf8');

assert.ok(/onclick="showAdvanceModal\(\)"[^>]*>[^<]*<svg[\s\S]{0,200}?سلفة<\/button>/.test(html), 'no سلفة button in the quick row');
assert.ok(/onclick="showExpenseModal\(\)"/.test(html), 'no مصروف button in the quick row');
assert.ok(/id="expenseModal"/.test(html), 'the expense form is missing');
for (const id of ['expTypeId', 'expAmount', 'expSource', 'expNote']) {
  assert.ok(html.includes(`id="${id}"`), 'the expense form has no ' + id);
}
assert.ok(/async function showExpenseModal\(\)/.test(js), 'showExpenseModal is missing');
assert.ok(/async function saveQuickExpense\(\)/.test(js), 'saveQuickExpense is missing');
// الصف وحركة الخزينة بقوا في نداء واحد في الـ main process (expenses:add /
// advances:add) عشان مايتسابش صف بلا فلوس، فالاختبار بيتأكد إن الشاشة بتستخدمهم
// وإن الـ handlers نفسها بتكتب في نفس الجداول وتلمس الدرج.
const dbSrc = fs.readFileSync(path.join(ROOT, 'database', 'db.js'), 'utf8');
assert.ok(/window\.db\.addExpense\(/.test(js), 'the quick expense does not go through the one-call expense path');
assert.ok(/window\.db\.addAdvance\(/.test(js), 'the advance form does not go through the one-call advance path');
assert.ok(/INSERT INTO expenses \(type_id, type_name, amount, description, employee_id, payment_source, date, time, shift_id\)/.test(dbSrc),
  'the expense handler does not write the same expenses row الحسابات writes');
assert.ok(/ipcMain\.handle\('expenses:add'/.test(dbSrc) && /addTreasuryEntry\('مصروف'/.test(dbSrc), 'the expense handler does not reach the drawer');
assert.ok(/INSERT INTO advances \(employee_id, amount, notes\)/.test(dbSrc), 'the advance handler no longer writes advances');
// The row is eight tiles wide on the new home screen (it was two rows of four
// before the identity pass); either way all eight have to fit without wrapping.
assert.ok(/\.quick\{display:grid;grid-template-columns:repeat\((4|8),1fr\)/.test(html), 'the quick row cannot hold eight buttons');

console.log('main-screen quick actions ok: سلفة and مصروف are one tap from the main screen and land in the same tables');
