// The one-tap WhatsApp send: the link must carry this customer's own number and
// the code the shop generated for them, and nothing else.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const ROOT = path.join(__dirname, '..');
const outbox = require('../database/wa-code-outbox');

const db = new Database(':memory:');
db.exec(fs.readFileSync(path.join(ROOT, 'database', 'schema.sql'), 'utf8'));
outbox.ensure(db);

const a = db.prepare("INSERT INTO customers (name, phone) VALUES ('محمود سيد','01012345678')").run().lastInsertRowid;
const b = db.prepare("INSERT INTO customers (name, phone) VALUES ('يوسف خليل','01129021377')").run().lastInsertRowid;

outbox.remember(db, { customer_id: a, phone: '01012345678', code: '483920', kind: 'signup' });
outbox.remember(db, { customer_id: b, phone: '01129021377', code: '771204', kind: 'signup' });

// Each customer gets their own code, never the other one's.
const ra = outbox.latest(db, a);
const rb = outbox.latest(db, b);
assert.ok(ra && rb);
assert.strictEqual(ra.code, '483920');
assert.strictEqual(rb.code, '771204');

const urlA = outbox.buildLink('01012345678', ra.code, ra.kind);
assert.ok(urlA.startsWith('https://wa.me/201012345678?text='), 'wrong number in the link: ' + urlA.slice(0, 40));
const textA = decodeURIComponent(urlA.split('text=')[1]);
assert.ok(textA.includes('483920'), 'the link does not carry the code');
assert.ok(!textA.includes('771204'), 'the link carries the other customer\'s code');
assert.ok(/تطبيق الترزي/.test(textA), 'the message does not say what the code is for');

// Number shapes the shop actually has: local, with a country code, with spaces.
assert.strictEqual(outbox.waNumber('01012345678'), '201012345678');
assert.strictEqual(outbox.waNumber('+20 101 234 5678'), '201012345678');
assert.strictEqual(outbox.waNumber('00201012345678'), '201012345678');
assert.strictEqual(outbox.waNumber('1012345678'), '201012345678');
assert.strictEqual(outbox.buildLink('', '123456', 'signup'), null);

// An expired code is not offered, and a customer with no code gets nothing.
db.prepare("UPDATE wa_code_outbox SET expires_at = datetime('now','-1 minute') WHERE customer_id = ?").run(b);
assert.strictEqual(outbox.latest(db, b), null, 'an expired code was still offered');

const c = db.prepare("INSERT INTO customers (name, phone) VALUES ('عمرو','01151045234')").run().lastInsertRowid;
assert.strictEqual(outbox.latest(db, c), null, 'a customer with no code got one');

// The screen offers the button and the handler opens the link.
const html = fs.readFileSync(path.join(ROOT, 'renderer', 'customers.html'), 'utf8');
assert.ok(html.includes('sendWaCode('), 'the customer row has no one-tap button');
assert.ok(html.includes('waCodeLink'), 'the handler does not ask for the link');

console.log('wa-code-link ok: own number, own code, expired and missing codes refused');
