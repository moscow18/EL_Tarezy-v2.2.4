// The hole: with the code gate gone, whoever registers a number first owns it,
// stranger or not. This checks the hardening is on the branch and correctly
// shaped: rate limits, a session that records who and where, and the receipt
// link behind a switch that is OFF until the shop says yes.
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const sql = fs.readFileSync(path.join(ROOT, 'docs', 'sql', 'v15-015-signup-hardening.sql'), 'utf8');
const app = fs.readFileSync(path.join(ROOT, 'customer-app', 'app.js'), 'utf8');
const html = fs.readFileSync(path.join(ROOT, 'customer-app', 'index.html'), 'utf8');

// the switch exists and is off by default
assert.ok(/add column if not exists link_requires_receipt boolean not null default false/.test(sql),
  'the link switch does not default to off');

// rate limiting
assert.ok(/create table if not exists signup_attempts/.test(sql), 'no signup attempt table');
assert.ok(/function signup_allowed/.test(sql), 'no rate limit check');
assert.ok(/by_phone < 5 and by_ip < 20/.test(sql), 'the limits are not 5 per number and 20 per address');
assert.ok(!/where ip = ip/.test(sql), 'the address limit compares the column with itself');

// the session records who and where
assert.ok(/alter table customer_sessions add column if not exists ip text/.test(sql), 'sessions record no ip');
assert.ok(/alter table customer_sessions add column if not exists device text/.test(sql), 'sessions record no device');
assert.ok(/req_ip\(\)/.test(sql) && /req_device\(\)/.test(sql), 'ip and device are never read from the request');

// the switch changes only what an account gets, never the sign-in steps
assert.ok(/if existing is not null and not coalesce\(link, false\) then/.test(sql), 'the old behaviour is not kept when the switch is off');
assert.ok(/pending_link_phone/.test(sql), 'an empty account does not remember what it must prove');
assert.ok(/create or replace function cust_link_receipt/.test(sql), 'there is no link action');
assert.ok(/i\.qr_token = btrim\(coalesce\(p_code/.test(sql), 'the link does not accept the receipt QR');
assert.ok(/upper\(i\.invoice_number\)/.test(sql), 'the link does not accept the typed invoice number');
assert.ok(/norm_phone_eg\(c\.phone\) = want/.test(sql), 'the link does not check the receipt belongs to that number');
assert.ok(/'pending_link', coalesce\(pend, false\)/.test(sql), 'cust_me does not tell the app it is waiting');

// the app shows one card, and nothing else, while it waits
assert.ok(/id="link-panel"/.test(html), 'the link card is missing');
assert.ok(/امسح كود الفاتورة/.test(html), 'the card does not say what to do');
assert.ok(/me && me\.pending_link/.test(app), 'the app never reads pending_link');
assert.ok(/cust_link_receipt/.test(app), 'the app never calls the link');
assert.ok(/rows\.length > 0 \|\| waitingLink/.test(app), 'a waiting account is told it has no orders');

console.log('signup hardening ok: rate limits, session ip/device, and the receipt link behind a switch that is off');
