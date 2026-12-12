// His ladder (Dec 12): 1,000 EGP = 10%, 2,000 = 20%, 3,000 = 30% - 100/200/300
// points at 10 EGP per point. A cap on
// the discount, silver and gold levels, and points that expire after a year.
const assert = require('assert'); const fs = require('fs'); const os = require('os'); const path = require('path');
const load = require('./harness.js');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'elt-loyalty-'));
const h = load(path.join(__dirname, '..'), dir); const db = h.db;
const v14 = require('../database/redesign-v14');
const runSafe = s => { try { db.exec(s); } catch (e) {} };
v14.migrate(db, runSafe);

const tiers = db.prepare('SELECT points_required, discount_percent FROM loyalty_tiers ORDER BY points_required').all();
assert.deepStrictEqual(tiers.map(t => t.points_required + ':' + t.discount_percent), ['100:10', '200:20', '300:30'], 'tiers: ' + JSON.stringify(tiers));

const st = v14.getLoyaltySettings(db);
assert.strictEqual(st.expiry_months, 12, 'expiry default');
assert.strictEqual(st.max_discount_percent, 30, 'cap default');

assert.strictEqual(v14.levelFor(db, 0), null);
assert.strictEqual(v14.levelFor(db, 499), null);
assert.strictEqual(v14.levelFor(db, 500), 'عميل مميز');
assert.strictEqual(v14.levelFor(db, 1000), 'عميل ذهبي');

db.prepare('UPDATE loyalty_tiers SET discount_percent = 60 WHERE points_required = 300').run();
assert.strictEqual(v14.allowedDiscount(db, 300).discount_percent, 30, 'cap not applied');
db.prepare('UPDATE loyalty_tiers SET discount_percent = 30 WHERE points_required = 300').run();

const cust = db.prepare("INSERT INTO customers (name, phone) VALUES ('عميل نقاط','01000000000')").run().lastInsertRowid;
v14.addLedger(db, cust, null, 'earn', 300, 'قديمة');
db.prepare("UPDATE loyalty_ledger SET created_at = datetime('now','-13 months') WHERE customer_id = ? AND note = 'قديمة'").run(cust);
v14.addLedger(db, cust, null, 'earn', 100, 'جديدة');
assert.strictEqual(db.prepare('SELECT points_balance b FROM customers WHERE id=?').get(cust).b, 400);
const expired = v14.expirePoints(db, cust);
assert.strictEqual(expired, 300, 'expired ' + expired);
assert.strictEqual(db.prepare('SELECT points_balance b FROM customers WHERE id=?').get(cust).b, 100, 'balance after expiry');
assert.strictEqual(v14.expirePoints(db, cust), 0, 'second sweep wrote again');

console.log('ALL OK loyalty extras');
