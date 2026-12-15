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
assert.ok(/INSERT INTO expenses \(type_id,type_name,amount,description,payment_source,date,time,shift_id\)/.test(js),
  'the quick expense does not write the same expenses row الحسابات writes');
assert.ok(/addTreasuryEntry\('مصروف'/.test(js), 'the quick expense does not reach the drawer');
assert.ok(/INSERT INTO advances \(employee_id, amount, notes\)/.test(js), 'the advance form no longer writes advances');
assert.ok(/\.quick\{display:grid;grid-template-columns:repeat\(4,1fr\)/.test(html), 'the quick row cannot hold eight buttons');

console.log('main-screen quick actions ok: سلفة and مصروف are one tap from the main screen and land in the same tables');
