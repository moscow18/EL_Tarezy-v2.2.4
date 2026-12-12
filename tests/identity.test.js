// One customer, one row, however the number was written. The cloud folds
// +20/0020/10-digit forms into 01XXXXXXXXX before matching a signup to a shop
// customer; the shop side must fold the same way when a cloud customer is pulled
// down, or the app account and the shop row would become two local customers.
const assert = require('assert'); const fs = require('fs'); const os = require('os'); const path = require('path');
const load = require('./harness.js');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'elt-ident-'));
const h = load(path.join(__dirname, '..'), dir); const db = h.db;
const runSafe = s => { try { db.exec(s); } catch (e) {} };
require('../database/redesign-v14').migrate(db, runSafe);
require('../database/sync-cloud').migrate(db, runSafe);
const { CloudSync } = require('../cloud-sync.js');
const sync = new CloudSync(db, { logger: { log() {}, error() {} } });

const local = db.prepare("INSERT INTO customers (name, phone, phone_norm) VALUES ('أحمد','+201001234567','201001234567')").run().lastInsertRowid;
sync.applyCustomer({ id: '99999999-9999-4999-8999-999999999999', phone: '01001234567', phone_norm: '01001234567', name: 'أحمد من التطبيق', points_balance: 0 });
const rows = db.prepare("SELECT id, cloud_id FROM customers WHERE name LIKE 'أحمد%'").all();
assert.strictEqual(rows.length, 1, 'the pulled app customer should land on the existing shop row, got ' + rows.length);
assert.strictEqual(rows[0].id, local, 'the local row id changed');
assert.strictEqual(rows[0].cloud_id, '99999999-9999-4999-8999-999999999999', 'cloud id not linked to the shop row');

sync.applyCustomer({ id: '88888888-8888-4888-8888-888888888888', phone: '01111111111', phone_norm: '01111111111', name: 'عميل جديد' });
const fresh = db.prepare("SELECT cloud_id FROM customers WHERE phone = '01111111111'").get();
assert.ok(fresh && fresh.cloud_id === '88888888-8888-4888-8888-888888888888', 'a new cloud customer was not created locally');

sync.applyCustomer({ id: '88888888-8888-4888-8888-888888888888', phone: '01111111111', phone_norm: '01111111111', name: 'عميل جديد' });
assert.strictEqual(db.prepare("SELECT COUNT(*) c FROM customers WHERE phone = '01111111111'").get().c, 1, 'a repeated pull duplicated the customer');

console.log('ALL OK identity');
