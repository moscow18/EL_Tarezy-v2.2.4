// The loyalty ladder has to reach the till. Two things broke it once: the
// handler behind the checkout asked for a module it never loaded, and the
// option the cashier picks carried the word "ladder" instead of the tier's
// points, so the main process never saw a redemption and nobody ever climbed
// past 10%. This test holds both ends down.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const load = require('./harness.js');

const root = path.join(__dirname, '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'elt-posloy-'));
const h = load(root, dir);
const db = h.db;
require(path.join(root, 'database/redesign-v14.js')).migrate(db, s => { try { db.exec(s); } catch (e) {} });

const cust = Number(db.prepare("INSERT INTO customers (name, phone, points_balance) VALUES ('عميلة','01000000077',150)").run().lastInsertRowid);

// 1) الشاشة بتسأل الـ main process، والـ main process بيرد (مش "v14 is not defined")
const lad = h.call('v14:loyaltyLadder', cust);
assert.ok(lad.success, 'ladder call failed: ' + lad.error);
assert.strictEqual(lad.data.discount_percent, 10, 'first rung is not 10%');
assert.strictEqual(lad.data.rung, 1, 'first rung number is wrong');
assert.strictEqual(lad.data.eligible, true, 'a customer with 150 points is not eligible');

// 2) الاختيار اللي الكاشير بياخده بيحمل نقاط الشريحة، عشان الخادم يمشي السلم
const pos = fs.readFileSync(path.join(root, 'renderer/js/pos-invoice.js'), 'utf8');
assert.ok(pos.indexOf('value="${lad.points_required}"') >= 0, 'the redeem option no longer carries the tier points');
assert.ok(pos.indexOf("sel.value = String(lad.points_required)") >= 0, 'the select is not set to the tier points');
assert.ok(/onRedeemChange\(\);\s*\n\s*\} else \{/.test(pos) || pos.indexOf('    onRedeemChange();\n  } else {') >= 0, 'the ladder is not re-applied on every checkout');

// 3) والسلم نفسه بيتحرك ١٠ ← ٢٠ ← ٣٠ ← ١٠ من غير ما يخصم نقطة
const v14 = require(path.join(root, 'database/redesign-v14.js'));
const seen = [];
for (let i = 0; i < 4; i++) {
  const before = Number(db.prepare('SELECT points_balance FROM customers WHERE id=?').get(cust).points_balance);
  const l = v14.ladderFor(db, cust);
  seen.push(l.discount_percent);
  db.prepare('UPDATE customers SET loyalty_use_count = COALESCE(loyalty_use_count,0) + 1 WHERE id = ?').run(cust);
  assert.strictEqual(Number(db.prepare('SELECT points_balance FROM customers WHERE id=?').get(cust).points_balance), before, 'using the ladder spent points');
}
assert.deepStrictEqual(seen, [10, 20, 30, 10], 'the ladder is not 10 → 20 → 30 → 10');

console.log('pos-loyalty-wiring: all checks passed');
