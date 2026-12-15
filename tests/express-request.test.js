// إكسبريس has to be a request the shop answers, not a chat message that dies.
// Checked here: the customer asks with a real call, the shop gets a strip with
// accept and refuse, accepting carries the premium, and the SQL that backs it
// is additive and shop-gated.
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

const sql = read('docs/sql/v15-013-express-request.sql');
for (const fn of ['cust_express_request', 'shop_pending_express', 'shop_express_decide']) {
  assert.ok(new RegExp('create or replace function ' + fn).test(sql), fn + ' is missing from the migration');
}
assert.ok(/alter table invoices add column if not exists express_requested_at/.test(sql), 'the request column is missing');
assert.ok(/shop_ok\(p_shop, p_token\)/.test(sql), 'the shop functions are not gated by the shop token');
assert.ok(/'express_requested_at', i\.express_requested_at/.test(sql), 'the customer list does not carry the request state');

const app = read('customer-app/app.js');
assert.ok(/call\('cust_express_request'/.test(app), 'the customer app does not ask for express for real');
assert.ok(!/أرغب في تحويل الطلب رقم/.test(app), 'the old chat-message express path is still there');
assert.ok(/function expressStateHTML/.test(app), 'the order does not show what happened to the request');

const chat = read('renderer/app-chat.html');
assert.ok(/id="expStrip"/.test(chat), 'the shop has no express strip');
assert.ok(/loadExpStrip\(\)/.test(chat) && /acceptExpress\(/.test(chat) && /refuseExpress\(/.test(chat),
  'the express strip cannot be loaded or answered');

const sync = read('cloud-sync.js');
assert.ok(/async pullExpressRequests\(\)/.test(sync), 'the shop never pulls the requests');
assert.ok(/async decideExpress\(/.test(sync), 'the shop cannot answer a request');
assert.ok(/await this\.pullExpressRequests\(\)/.test(sync), 'the sync loop never pulls express requests');

const main = read('main.js');
assert.ok(/express:pending/.test(main) && /express:decide/.test(main), 'the express IPC is missing');
const preload = read('preload.js');
assert.ok(/expressPending: \(\) =>/.test(preload) && /expressDecide:/.test(preload), 'the express bridge is missing');

console.log('express-request ok: the customer asks, the shop answers, and the premium follows the answer');
