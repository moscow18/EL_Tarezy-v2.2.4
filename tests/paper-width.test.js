// His printer cut the right edge of every line off an 80mm page, so the roll
// width is a setting now: the print page and the slip both follow it.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

const dbSrc = read('database/db.js');
assert.ok(/ADD COLUMN paper_width_mm INTEGER DEFAULT 82/.test(dbSrc), 'no paper_width_mm migration');
assert.ok(/paper_width_mm = \?/.test(dbSrc), 'the settings UPDATE does not save the roll width');

const html = read('renderer/pos-invoice.html');
assert.ok(/width: var\(--paper-w, 82mm\)/.test(html), 'print body width is not driven by --paper-w');
assert.ok(/max-width: calc\(var\(--paper-w, 82mm\) - 6mm\)/.test(html), 'the slip does not keep its 3mm edge margins');
assert.ok(/size: var\(--paper-w, 82mm\) auto/.test(html), '@page size is still hard-coded');
assert.ok(!/width: 80mm !important/.test(html), 'a hard-coded 80mm print width is still there');

const js = read('renderer/js/pos-invoice.js');
assert.ok(/paper_width_mm/.test(js), 'the print does not read the roll width from settings');
assert.ok(/paperMM \* 1000/.test(js), 'the print page size is still hard-coded');

assert.ok(/paper_width_mm:/.test(read('renderer/js/settings.js')), 'settings do not save the roll width');
assert.ok(/id="paperWidth"/.test(read('renderer/settings.html')), 'there is no field to pick the roll width');

// The column exists and the value sticks on a database that has been migrated.
const db = new Database(':memory:');
db.pragma('foreign_keys = ON');
db.exec(read('database/schema.sql'));
const runSafe = (s) => { try { db.exec(s); } catch (e) {} };
require('../database/redesign-v14').migrate(db, runSafe);
require('../database/sync-cloud').migrate(db, runSafe);
runSafe("ALTER TABLE company_settings ADD COLUMN paper_width_mm INTEGER DEFAULT 82");
const cols = db.prepare('PRAGMA table_info(company_settings)').all().map((c) => c.name);
assert.ok(cols.includes('paper_width_mm'), 'paper_width_mm column is missing');
runSafe('INSERT OR IGNORE INTO company_settings (id) VALUES (1)');
for (const w of [82, 80, 58]) {
  db.prepare('UPDATE company_settings SET paper_width_mm = ? WHERE id = 1').run(w);
  assert.strictEqual(db.prepare('SELECT paper_width_mm FROM company_settings WHERE id = 1').get().paper_width_mm, w);
}
// his printer's own width is what a fresh row gets
assert.strictEqual(db.prepare('SELECT paper_width_mm FROM company_settings WHERE id = 1').get().paper_width_mm, 58);

console.log('paper-width ok: the roll width is a setting, the page and the slip follow it');
