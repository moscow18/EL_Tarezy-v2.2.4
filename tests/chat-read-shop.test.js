// The shop's half of the one-way read receipt: a read mark comes down from the
// cloud, lands on the shop's own copy of the message, and the customer's side
// never gets it back.
const Database = require('better-sqlite3');
const assert = require('assert');
const { CloudSync } = require('../cloud-sync');

const db = new Database(':memory:');
db.exec(`CREATE TABLE app_chat (
  id INTEGER PRIMARY KEY AUTOINCREMENT, customer_id INTEGER, from_shop INTEGER DEFAULT 1,
  body TEXT, cloud_id TEXT, client_id TEXT, created_at TEXT, read_at TEXT)`);
db.prepare("INSERT INTO app_chat (customer_id, from_shop, body, cloud_id, created_at) VALUES (7, 1, 'الطلب جاهز', 'c-1', '2026-12-17 10:00:00')").run();
db.prepare("INSERT INTO app_chat (customer_id, from_shop, body, cloud_id, created_at) VALUES (7, 0, 'تمام', 'c-2', '2026-12-17 10:01:00')").run();

const sync = new CloudSync(db, {});

// a read mark for the shop's own message
const hit = sync.applyChatRead({ id: 'c-1', read_at: '2026-12-17T12:34:56.789+00:00' });
assert.ok(hit && hit.customer_id === 7, 'the read mark must name the customer so the chat can redraw');
assert.strictEqual(db.prepare("SELECT read_at FROM app_chat WHERE cloud_id='c-1'").get().read_at, '2026-12-17 12:34:56',
  'the mark must land on the shop copy, trimmed to the app timestamp');

// nothing to do the second time, and never on the customer's own message
assert.strictEqual(sync.applyChatRead({ id: 'c-1', read_at: '2026-12-17T12:34:56.789+00:00' }), null, 'a repeat must be a no-op');
assert.strictEqual(sync.applyChatRead({ id: 'c-2', read_at: '2026-12-17T12:35:00+00:00' }), null, 'the customer message carries no read mark');
assert.strictEqual(db.prepare("SELECT read_at FROM app_chat WHERE cloud_id='c-2'").get().read_at, null, 'the customer message must stay unmarked');

// an unknown cloud row is ignored rather than invented
assert.strictEqual(sync.applyChatRead({ id: 'nope', read_at: '2026-12-17T12:35:00+00:00' }), null, 'unknown rows are ignored');

// the shop's own reading is never recorded anywhere: there is no write path for it
const src = require('fs').readFileSync(__dirname + '/../cloud-sync.js', 'utf8');
assert.ok(!/read_at[^\n]*push/i.test(src), 'nothing pushes a read mark up to the cloud');
assert.ok(!/customer_notifications[^\n]*read_at/.test(src), 'customer notifications are untouched');

console.log('ALL OK chat-read-shop');
