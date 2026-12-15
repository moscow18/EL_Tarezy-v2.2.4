// The express payment step, checked where it can be checked offline: the pieces
// exist and are wired to each other, and nothing hard-codes an address.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

const app = read('customer-app/app.js');
const css = read('customer-app/styles.css');
assert.ok(/function payCard\(/.test(app), 'the customer app has no payment card');
assert.ok(/cust_pay_claim/.test(app), 'the card never tells the cloud the customer paid');
assert.ok(/shop\.instapay_ipa/.test(app), 'the card does not read the address from the shop settings');
assert.ok(!/@instapay/.test(app), 'the customer app hard-codes an address');
assert.ok(/في انتظار تأكيد الدفع/.test(app), 'no waiting line for the customer');
assert.ok(/تم استلام الدفع/.test(app), 'no confirmed line for the customer');
assert.ok(/pay-card/.test(css), 'the card has no styling');

const chat = read('renderer/app-chat.html');
assert.ok(/loadPayStrip/.test(chat), 'the shop screen has no waiting-payments strip');
assert.ok(/payConfirm/.test(chat), 'the shop cannot confirm a payment');
assert.ok(/تم استلام الدفع/.test(chat), 'the confirm button is not there');

const cloud = read('cloud-sync.js');
assert.ok(/shop_set_pay_details/.test(cloud), 'the shop never publishes its address');
assert.ok(/shop_pending_payments/.test(cloud), 'the shop never pulls the waiting list');
assert.ok(/shop_confirm_pay/.test(cloud), 'the shop never confirms a payment');
assert.ok(/pullPendingPayments/.test(cloud), 'the waiting list is not pulled on a sync');

const preload = read('preload.js');
assert.ok(/payPending/.test(preload) && /payConfirm/.test(preload), 'the screen cannot reach the payment calls');

// The SQL that backs it is in the repo, not only applied by hand.
const sql = read('docs/sql/v15-011-express-pay.sql') + read('docs/sql/v15-012-express-pay-ui.sql');
assert.ok(/cust_pay_claim/.test(sql) && /shop_confirm_pay/.test(sql), 'the payment functions are not in a migration');
assert.ok(/pay_state/.test(sql), 'no payment state column in the migration');

console.log('express-pay ok: card, claim, shop confirm and the migrations all line up');
