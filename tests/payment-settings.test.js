// The express payment address is the shop's setting, never a constant in the
// customer app: a wrong hard-coded address would send money to a stranger.
//
// Checked here: the columns exist on a database that has been migrated, saving
// through the same UPDATE the settings screen uses stores them, and the
// customer app source contains no payment address of its own.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const ROOT = path.join(__dirname, '..');
const db = new Database(':memory:');
db.pragma('foreign_keys = ON');
db.exec(fs.readFileSync(path.join(ROOT, 'database', 'schema.sql'), 'utf8'));
const runSafe = (s) => { try { db.exec(s); } catch (e) {} };
require('../database/redesign-v14').migrate(db, runSafe);
require('../database/sync-cloud').migrate(db, runSafe);

// The same additive migration the app runs on an old database.
runSafe("ALTER TABLE company_settings ADD COLUMN instapay_ipa TEXT DEFAULT ''");
runSafe("ALTER TABLE company_settings ADD COLUMN wallet_number TEXT DEFAULT ''");

const cols = db.prepare("PRAGMA table_info(company_settings)").all().map(c => c.name);
assert.ok(cols.includes('instapay_ipa'), 'instapay_ipa column is missing');
assert.ok(cols.includes('wallet_number'), 'wallet_number column is missing');

runSafe('INSERT OR IGNORE INTO company_settings (id) VALUES (1)');
const row = db.prepare('SELECT instapay_ipa, wallet_number FROM company_settings WHERE id = 1').get();
assert.ok(row, 'company_settings has no row');
assert.strictEqual(row.instapay_ipa, '', 'a fresh shop must start with no payment address, not a placeholder');
assert.strictEqual(row.wallet_number, '');

db.prepare('UPDATE company_settings SET instapay_ipa = ?, wallet_number = ? WHERE id = 1').run('shop@instapay', '01000000000');
const after = db.prepare('SELECT instapay_ipa, wallet_number FROM company_settings WHERE id = 1').get();
assert.strictEqual(after.instapay_ipa, 'shop@instapay');
assert.strictEqual(after.wallet_number, '01000000000');

// The customer app must not carry an address of its own.
const custApp = fs.readFileSync(path.join(ROOT, 'customer-app', 'app.js'), 'utf8');
assert.ok(!/@instapay/.test(custApp), 'the customer app hard-codes an InstaPay address');

// The settings screen must offer both fields.
const html = fs.readFileSync(path.join(ROOT, 'renderer', 'settings.html'), 'utf8');
assert.ok(html.includes('id="instapayIpa"'), 'the settings screen has no InstaPay field');
assert.ok(html.includes('id="walletNumber"'), 'the settings screen has no wallet field');

console.log('payment-settings ok: address lives in settings, empty by default, saved and readable');
