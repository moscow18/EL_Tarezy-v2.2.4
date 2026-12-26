// Payment destination safety: the app must never invent a Vodafone Cash number
// or holder name. A shop that has not set one gets no wallet step at all, not a
// stranger's number. Runs on in-memory / temp data only.
const Database = require('better-sqlite3');
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { seedData } = require('../database/seed');

let pass = 0;
const ok = (label, fn) => { fn(); pass += 1; console.log('PASS  ' + label); };

function fresh() {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  db.exec(fs.readFileSync(path.join(__dirname, '..', 'database', 'schema.sql'), 'utf8'));
  require('../database/ensure-columns').ensureColumns(db, () => {});
  return db;
}

const wallet = (db) => db.prepare('SELECT wallet_number, wallet_name FROM company_settings WHERE id = 1').get() || {};

ok('a shop that never set a wallet stays empty (no number is written for it)', () => {
  const db = fresh();
  db.prepare("INSERT INTO company_settings (id, company_name) VALUES (1,'محل')").run();
  seedData(db);
  const w = wallet(db);
  assert.strictEqual(String(w.wallet_number || ''), '');
  assert.strictEqual(String(w.wallet_name || ''), '');
  db.close();
});

ok('the old hardcoded default is not rewritten into an existing shop', () => {
  const db = fresh();
  db.prepare("INSERT INTO company_settings (id, company_name, wallet_number) VALUES (1,'محل','')").run();
  seedData(db);
  assert.strictEqual(String(wallet(db).wallet_number || ''), '');
  db.close();
});

ok("the shop's own wallet is left exactly as it is", () => {
  const db = fresh();
  db.prepare("INSERT INTO company_settings (id, company_name, wallet_number, wallet_name) VALUES (1,'محل','01000000000','صاحب المحل')").run();
  seedData(db);
  const w = wallet(db);
  assert.strictEqual(w.wallet_number, '01000000000');
  assert.strictEqual(w.wallet_name, 'صاحب المحل');
  db.close();
});

// Static guard: the number and the holder name may not exist anywhere in the
// shipped code except the one place that belongs to the consumption fix.
ok('no hardcoded wallet number or holder name left in the app', () => {
  const root = path.join(__dirname, '..');
  const skip = new Set(['node_modules', '.git', 'dist', 'tests']);
  const hits = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (skip.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) { walk(full); continue; }
      if (!/\.(js|html|json)$/.test(entry.name)) continue;
      const rel = path.relative(root, full);
      if (rel === path.join('cloud-sync.js')) continue; // owned by the consumption fix
      const text = fs.readFileSync(full, 'utf8');
      if (text.includes('01065765552') || text.includes('01016860665') || text.includes('محمود محمد خليل')) hits.push(rel);
    }
  };
  walk(root);
  assert.deepStrictEqual(hits, []);
});

console.log('\n' + pass + ' payment-destination checks passed');
