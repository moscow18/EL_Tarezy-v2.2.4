// His ladder, as he corrected it: 10% then 20% then 30% then back to 10%, one
// rung per use, and using it never spends a point. The first rung still needs
// its points, so the ladder belongs to a customer who earned it.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const ROOT = path.join(__dirname, '..');
const db = new Database(':memory:');
db.pragma('foreign_keys = ON');
db.exec(fs.readFileSync(path.join(ROOT, 'database', 'schema.sql'), 'utf8'));
const runSafe = (s) => { try { db.exec(s); } catch (e) {} };
const v14 = require('../database/redesign-v14');
v14.migrate(db, runSafe);
require('../database/sync-cloud').migrate(db, runSafe);

const cols = db.prepare('PRAGMA table_info(customers)').all().map((c) => c.name);
assert.ok(cols.includes('loyalty_use_count'), 'customers.loyalty_use_count is missing');

db.prepare("INSERT INTO company_settings (id) VALUES (1)").run();
db.prepare("UPDATE loyalty_settings SET enabled = 1 WHERE id = 1").run();
runSafe("UPDATE loyalty_settings SET max_discount_percent = 30 WHERE id = 1");

const rich = db.prepare("INSERT INTO customers (name, phone, points_balance) VALUES ('غني', '01000000001', 300)").run().lastInsertRowid;
const poor = db.prepare("INSERT INTO customers (name, phone, points_balance) VALUES ('فقير', '01000000002', 0)").run().lastInsertRowid;
const inv = () => db.prepare("INSERT INTO invoices (invoice_number, customer_id, net_total) VALUES ('INV-T-' || abs(random() % 100000), ?, 1000)").run(rich).lastInsertRowid;

// the ladder walks 10, 20, 30 and starts over
const seen = [];
for (let i = 0; i < 4; i++) {
  const before = db.prepare('SELECT points_balance FROM customers WHERE id = ?').get(rich).points_balance;
  const id = inv();
  const r = v14.applyInvoiceLoyalty(db, id, rich, 1000, 1);
  const after = db.prepare('SELECT points_balance FROM customers WHERE id = ?').get(rich).points_balance;
  seen.push(r.ladderPercent);
  assert.ok(after >= before, 'using the discount spent points: ' + before + ' -> ' + after);
  assert.strictEqual(r.redeemed, 0, 'the ladder still records a points redemption');
}
assert.deepStrictEqual(seen, [10, 20, 30, 10], 'the ladder is ' + seen.join(',') + ', expected 10,20,30,10');

const uses = db.prepare('SELECT loyalty_use_count FROM customers WHERE id = ?').get(rich).loyalty_use_count;
assert.strictEqual(uses, 4, 'the use count is ' + uses);

// the ledger records the use without moving the balance
const ladderRows = db.prepare("SELECT points FROM loyalty_ledger WHERE customer_id = ? AND kind = 'ladder'").all(rich);
assert.strictEqual(ladderRows.length, 4, 'the ladder left no ledger trace');
assert.ok(ladderRows.every((r) => r.points === 0), 'a ladder row moved points');

// a customer with no points cannot start the ladder
const lad = v14.ladderFor(db, poor);
assert.strictEqual(lad.eligible, false, 'a customer with no points is allowed to start the ladder');
assert.throws(() => v14.applyInvoiceLoyalty(db, inv(), poor, 1000, 1), /رصيد النقاط/);

// and the rung the shop sees is the customer's own next one
const now = v14.ladderFor(db, rich);
assert.strictEqual(now.discount_percent, 20, 'after four uses the rung should be 20%, got ' + now.discount_percent);
assert.strictEqual(now.rung, 2, 'the rung number is ' + now.rung);

console.log('loyalty ladder ok: 10,20,30,10 with the points untouched, and the first rung needs its points');
