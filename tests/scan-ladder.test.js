// The scan ladder: the order is received with its label, the first scan puts it
// on the machine, the second makes it wait for the customer, a third does
// nothing at all. Plus what happens to invoices that already existed.
const Database = require('better-sqlite3');
const fs = require('fs');
const http = require('http');
const assert = require('assert');
const v14 = require('../database/redesign-v14');
const { createHandler } = require('../api-server');

const db = new Database(':memory:');
db.pragma('foreign_keys = ON');
db.exec(fs.readFileSync(__dirname + '/../database/schema.sql', 'utf8'));
const runSafe = s => { try { db.exec(s); } catch (e) {} };
runSafe("ALTER TABLE invoices ADD COLUMN tailor_id INTEGER REFERENCES employees(id)");
runSafe("ALTER TABLE invoices ADD COLUMN status TEXT DEFAULT 'تحت الشغل'");
v14.migrate(db, runSafe);

const tailor = db.prepare("INSERT INTO employees (name, job_title) VALUES ('ترزي سلم','ترزي')").run().lastInsertRowid;
const cust = db.prepare("INSERT INTO customers (name, phone) VALUES ('عميل سلم','01000000905')").run().lastInsertRowid;
const T = v14.grantTailorAccess(db, tailor);

const server = http.createServer(createHandler(db, { onNotify: () => {}, onChat: () => {} }));
function call(method, path, body, token) {
  return new Promise((ok, no) => {
    const r = http.request({
      port: server.address().port, path, method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }
    }, res => { let d = ''; res.on('data', c => d += c); res.on('end', () => ok({ s: res.statusCode, j: JSON.parse(d || '{}') })); });
    r.on('error', no);
    r.end(body ? JSON.stringify(body) : undefined);
  });
}
const st = id => db.prepare('SELECT status, work_started_at, ready_at FROM invoices WHERE id = ?').get(id);
const notes = id => db.prepare('SELECT title FROM customer_notifications WHERE invoice_id = ? ORDER BY id').all(id).map(r => r.title);
const tok = id => db.prepare('SELECT qr_token FROM invoices WHERE id = ?').get(id).qr_token;

server.listen(0, async () => {
  try {
    const login = await call('POST', '/api/tailor/login', { code: T.code, pin: T.pin });
    const tk = login.j.token;

    // ── the ladder ──
    const made = v14.createCraftsmanInvoice(db, tailor, cust, [{ service_name: 'قميص', quantity: 1 }], null, {});
    assert.strictEqual(st(made.invoiceId).status, 'استلام الطلب', 'the order must be received, not started');

    let r = await call('POST', '/api/tailor/scan', { qr: tok(made.invoiceId) }, tk);
    assert.strictEqual(r.j.action, 'started', 'first scan action: ' + r.j.action);
    assert.strictEqual(st(made.invoiceId).status, 'تحت الشغل', 'first scan must put it on the machine');
    assert.ok(st(made.invoiceId).work_started_at, 'first scan must stamp the start time');
    assert.deepStrictEqual(notes(made.invoiceId), ['بدأنا الشغل'], 'the customer hears that work started, once');

    r = await call('POST', '/api/tailor/scan', { qr: tok(made.invoiceId) }, tk);
    assert.strictEqual(r.j.action, 'ready', 'second scan action: ' + r.j.action);
    assert.strictEqual(st(made.invoiceId).status, 'في انتظار الاستلام', 'second scan must wait for the customer');
    assert.ok(st(made.invoiceId).ready_at, 'second scan must stamp the ready time');
    assert.deepStrictEqual(notes(made.invoiceId), ['بدأنا الشغل', 'طلبك جاهز'], 'the customer hears it is ready, once');

    r = await call('POST', '/api/tailor/scan', { qr: tok(made.invoiceId) }, tk);
    assert.strictEqual(r.j.action, 'none', 'a third scan must do nothing, got ' + r.j.action);
    assert.strictEqual(st(made.invoiceId).status, 'في انتظار الاستلام', 'a third scan must not move it');
    assert.deepStrictEqual(notes(made.invoiceId), ['بدأنا الشغل', 'طلبك جاهز'], 'a third scan must not notify again');

    // ── رجوع خطوة from waiting for the customer ──
    const undo = await call('POST', '/api/tailor/scan-undo', { qr: tok(made.invoiceId) }, tk);
    assert.strictEqual(undo.j.action, 'undone-ready', 'undo action: ' + undo.j.action);
    assert.strictEqual(st(made.invoiceId).status, 'تحت الشغل', 'undo must take it back to the machine');
    assert.strictEqual(st(made.invoiceId).ready_at, null, 'undo must clear the ready stamp');
    r = await call('POST', '/api/tailor/scan', { qr: tok(made.invoiceId) }, tk);
    assert.strictEqual(r.j.action, 'ready', 'scanning again after undo makes it ready again');
    assert.deepStrictEqual(notes(made.invoiceId), ['بدأنا الشغل', 'طلبك جاهز'], 'the customer is never told twice');

    // ── invoices that existed before this change ──
    // Old one sitting in «تحت الشغل» with no start stamp: the first scan starts it
    // and says nothing about being ready.
    const legacy = v14.createCraftsmanInvoice(db, tailor, cust, [{ service_name: 'بنطلون', quantity: 1 }], null, {});
    db.prepare("UPDATE invoices SET status='تحت الشغل', work_started_at=NULL WHERE id=?").run(legacy.invoiceId);
    r = await call('POST', '/api/tailor/scan', { qr: tok(legacy.invoiceId) }, tk);
    assert.strictEqual(r.j.action, 'started', 'a legacy invoice starts on its first scan');
    assert.strictEqual(st(legacy.invoiceId).status, 'تحت الشغل');
    assert.deepStrictEqual(notes(legacy.invoiceId), ['بدأنا الشغل'], 'a legacy invoice is not told it is ready');

    // Old one already carrying the old word: nothing happens, nothing re-notifies.
    const oldReady = v14.createCraftsmanInvoice(db, tailor, cust, [{ service_name: 'جاكيت', quantity: 1 }], null, {});
    db.prepare("UPDATE invoices SET status='جاهز للاستلام', work_started_at=datetime('now'), ready_at=datetime('now') WHERE id=?").run(oldReady.invoiceId);
    r = await call('POST', '/api/tailor/scan', { qr: tok(oldReady.invoiceId) }, tk);
    assert.strictEqual(r.j.action, 'none', 'an invoice already ready must not move');
    assert.strictEqual(st(oldReady.invoiceId).status, 'جاهز للاستلام', 'the old word is left as it was');
    assert.deepStrictEqual(notes(oldReady.invoiceId), [], 'an old ready invoice is not re-notified');

    // ── the customer app still sees a craftsman invoice that is waiting ──
    const su = await call('POST', '/api/customer/signup', { name: 'عميل سلم', phone: '01000000905', password: '1234' });
    assert.strictEqual(su.s, 200, 'customer signup: ' + JSON.stringify(su.j));
    const ords = await call('GET', '/api/customer/orders', null, su.j.token);
    const seen = ords.j.find(x => x.invoice_number === made.invoiceNumber);
    assert.ok(seen, 'the customer must see his held craftsman invoice once it waits for him');
    assert.strictEqual(seen.status, 'في انتظار الاستلام');

    console.log('ALL OK scan-ladder');
  } catch (e) {
    console.error('FAIL', e);
    process.exitCode = 1;
  } finally {
    server.close();
  }
});
