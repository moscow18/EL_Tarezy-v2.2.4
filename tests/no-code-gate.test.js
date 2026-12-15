// No code gate: the app source has no code screen and no claim banner, and the
// release action is wired from the screen through to the shop's cloud call.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const app = fs.readFileSync(path.join(ROOT, 'customer-app', 'app.js'), 'utf8');
const html = fs.readFileSync(path.join(ROOT, 'customer-app', 'index.html'), 'utf8');

assert.ok(!/claim-banner/.test(html), 'the claim banner is still in the markup');
assert.ok(!/ابعتلي كود على واتساب/.test(html), 'the send-me-a-code button is still there');
assert.ok(!/claim-verify/.test(html), 'the code confirmation screen is still there');
assert.ok(!/res\.pending/.test(app), 'signup still has a pending-code branch');
assert.ok(!/claim-step1/.test(app), 'the app still drives the code steps');

// The release path exists end to end.
const cloud = fs.readFileSync(path.join(ROOT, 'cloud-sync.js'), 'utf8');
const main = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
const preload = fs.readFileSync(path.join(ROOT, 'preload.js'), 'utf8');
const cust = fs.readFileSync(path.join(ROOT, 'renderer', 'customers.html'), 'utf8');
assert.ok(cloud.includes('shop_release_phone'), 'no cloud call to release a number');
assert.ok(main.includes("customers:releasePhone"), 'no IPC to release a number');
assert.ok(preload.includes('releasePhone'), 'the release call is not exposed to the screen');
assert.ok(cust.includes('releasePhone('), 'the customer row has no release action');
assert.ok(cust.includes('Swal.fire'), 'releasing a number must be confirmed first');

// And the SQL that does it is in the repo, not only applied by hand.
const sqlFile = fs.readFileSync(path.join(ROOT, 'docs', 'sql', 'v15-010-no-code-gate.sql'), 'utf8');
assert.ok(/create or replace function shop_release_phone/.test(sqlFile), 'the release function is not in the migration');
assert.ok(/claim_unverified = false/.test(sqlFile), 'the migration does not clear the old gate');

console.log('no-code-gate ok: no code screen, release wired from the row to the cloud, migration in the repo');
