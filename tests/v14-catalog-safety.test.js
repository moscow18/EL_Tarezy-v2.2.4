// Catalog safety: opening a database must never wipe, replace or add to the
// shop's own services. The 301-service catalog is only for a completely empty
// catalog. Runs on in-memory / temp copies only. No network, no Electron.
const Database = require('better-sqlite3');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { seedData } = require('../database/seed');
const { applyShopCatalog } = require('../database/catalog-data');

let pass = 0;
const ok = (label, fn) => { fn(); pass += 1; console.log('PASS  ' + label); };

function fresh() {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  db.exec(fs.readFileSync(path.join(__dirname, '..', 'database', 'schema.sql'), 'utf8'));
  return db;
}
const count = (db, sql) => db.prepare(sql).get().n;
const services = (db) => db.prepare('SELECT id, category_id, name, sell_price, cost_price FROM services ORDER BY id').all();
const cats = (db) => db.prepare('SELECT id, name FROM service_categories ORDER BY id').all();

// ── 1. a fresh, empty catalog still gets the full catalog ───────────────────
ok('fresh install: 301 services / 29 categories, flag set', () => {
  const db = fresh();
  seedData(db);
  assert.strictEqual(count(db, 'SELECT COUNT(*) n FROM services'), 301);
  assert.strictEqual(count(db, 'SELECT COUNT(*) n FROM service_categories'), 29);
  assert.strictEqual(db.prepare("SELECT value FROM app_config WHERE key='catalog_301_v1_applied'").get().value, '1');
  db.close();
});

// ── 2. an existing shop keeps its catalog exactly as it was ─────────────────
const db = fresh();
const own = {};
own.a = db.prepare("INSERT INTO services (name, sell_price, cost_price) VALUES ('تعديل بدلة','150',30)").run().lastInsertRowid;
own.b = db.prepare("INSERT INTO services (name, sell_price, cost_price) VALUES ('تقصير بنطلون','60',10)").run().lastInsertRowid;
own.c = db.prepare("INSERT INTO services (name, sell_price, cost_price) VALUES ('بنطلون تقصير','55',10)").run().lastInsertRowid; // same name as a catalog row
const ownCat = db.prepare("INSERT INTO service_categories (name) VALUES ('خدمات المحل')").run().lastInsertRowid;
db.prepare('UPDATE services SET category_id = ?').run(ownCat);
const cust = db.prepare("INSERT INTO customers (name, phone) VALUES ('عميل قديم','01000000001')").run().lastInsertRowid;
const inv = db.prepare("INSERT INTO invoices (invoice_number, customer_id, net_total, amount_paid, remaining) VALUES ('INV-OLD-1', ?, 210, 0, 210)").run(cust).lastInsertRowid;
db.prepare("INSERT INTO invoice_items (invoice_id, service_id, service_name, sell_price, quantity, total) VALUES (?,?,'تعديل بدلة',150,1,150)").run(inv, own.a);
db.prepare("INSERT INTO invoice_items (invoice_id, service_id, service_name, sell_price, quantity, total) VALUES (?,?,'بنطلون تقصير',55,1,55)").run(inv, own.c);
const svcBefore = services(db);
const catsBefore = cats(db);
const itemsBefore = db.prepare('SELECT * FROM invoice_items ORDER BY id').all();

seedData(db);

ok('existing shop: services unchanged, nothing added, nothing deleted', () => {
  assert.deepStrictEqual(services(db), svcBefore);
  assert.strictEqual(count(db, 'SELECT COUNT(*) n FROM services'), 3);
  assert.strictEqual(count(db, "SELECT COUNT(*) n FROM services WHERE name = 'بنطلون تقصير'"), 1);
});

ok('existing shop: categories unchanged, catalog categories not added', () => {
  assert.deepStrictEqual(cats(db), catsBefore);
  assert.strictEqual(count(db, 'SELECT COUNT(*) n FROM service_categories'), 1);
});

ok('existing shop: invoice items keep their service_id and their text', () => {
  assert.deepStrictEqual(db.prepare('SELECT * FROM invoice_items ORDER BY id').all(), itemsBefore);
  assert.ok(itemsBefore.every((r) => r.service_id !== null));
});

ok('existing shop: flag written so it is a one-time check', () => {
  assert.strictEqual(db.prepare("SELECT value FROM app_config WHERE key='catalog_301_v1_applied'").get().value, '1');
});

ok('existing shop: a second open changes nothing (idempotent)', () => {
  const before = services(db);
  seedData(db);
  assert.deepStrictEqual(services(db), before);
  assert.strictEqual(count(db, 'SELECT COUNT(*) n FROM services'), 3);
});

// ── 3. categories only, no services: nothing at all is added ───────────────
ok('categories-only shop: stays exactly as it is (no services seeded)', () => {
  const d = fresh();
  d.prepare("INSERT INTO service_categories (name) VALUES ('جديد')").run();
  const before = cats(d);
  seedData(d);
  assert.deepStrictEqual(cats(d), before);
  assert.strictEqual(count(d, 'SELECT COUNT(*) n FROM services'), 0);
  d.close();
});

// ── 4. one stray service and nothing else: still left alone ────────────────
ok('single service, no categories: untouched', () => {
  const d = fresh();
  d.prepare("INSERT INTO services (name, sell_price) VALUES ('خدمة واحدة',25)").run();
  seedData(d);
  assert.strictEqual(count(d, 'SELECT COUNT(*) n FROM services'), 1);
  assert.strictEqual(count(d, 'SELECT COUNT(*) n FROM service_categories'), 0);
  d.close();
});

// ── 5. catalog already present but the flag was lost: no duplicates ────────
ok('catalog present, flag missing: still 301, nothing added', () => {
  const d = fresh();
  applyShopCatalog(d, { replaceExisting: true });
  seedData(d);
  d.prepare("DELETE FROM app_config WHERE key = 'catalog_301_v1_applied'").run();
  seedData(d);
  assert.strictEqual(count(d, 'SELECT COUNT(*) n FROM services'), 301);
  assert.strictEqual(count(d, 'SELECT COUNT(*) n FROM service_categories'), 29);
  d.close();
});

console.log('\n' + pass + ' catalog-safety checks passed');
db.close();
