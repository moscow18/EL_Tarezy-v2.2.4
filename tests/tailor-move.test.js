// An invoice the shop moves to another tailor has to leave the first
// craftsman's list and appear on the second's, with no copy left behind:
// the list query, the QR scan guard, and the live push to both phones.
const Database = require('better-sqlite3');
const fs = require('fs');
const http = require('http');
const assert = require('assert');
const v14 = require('../database/redesign-v14');
const { createHandler, pushTailor } = require('../api-server');

const db = new Database(':memory:');
db.pragma('foreign_keys = ON');
db.exec(fs.readFileSync(__dirname + '/../database/schema.sql', 'utf8'));
const runSafe = s => { try { db.exec(s); } catch (e) {} };
runSafe("ALTER TABLE invoices ADD COLUMN tailor_id INTEGER REFERENCES employees(id)");
runSafe("ALTER TABLE invoices ADD COLUMN status TEXT DEFAULT 'تحت الشغل'");
v14.migrate(db, runSafe);

const a = db.prepare("INSERT INTO employees (name, job_title) VALUES ('ترزي أول','ترزي')").run().lastInsertRowid;
const b = db.prepare("INSERT INTO employees (name, job_title) VALUES ('ترزي تاني','ترزي')").run().lastInsertRowid;
const cust = db.prepare("INSERT INTO customers (name, phone) VALUES ('عميل تحويل','01000000904')").run().lastInsertRowid;
const A = v14.grantTailorAccess(db, a);
const B = v14.grantTailorAccess(db, b);

db.prepare(`INSERT INTO invoices (invoice_number, customer_id, tailor_id, invoice_date, pickup_at, express_percent, status, net_total, qr_token)
  VALUES ('INV-MOVE-1', ?, ?, '2026-12-17', '2026-12-18 12:00', 0, 'تحت الشغل', 300, 'tok-move-1')`).run(cust, a);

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
const nums = async tk => (await call('GET', '/api/tailor/tasks', null, tk)).j.map(x => x.invoice_number);

// Listen on one craftsman's live stream, so the push can be seen arriving.
function listen(token) {
  return new Promise((resolve, reject) => {
    const got = [];
    const r = http.request({ port: server.address().port, path: '/api/tailor/stream?token=' + encodeURIComponent(token) }, res => {
      res.setEncoding('utf8');
      res.on('data', c => { const m = String(c).match(/event: (\w+)\ndata: (.*)\n/); if (m) got.push({ event: m[1], data: JSON.parse(m[2]) }); });
      setTimeout(() => { r.destroy(); resolve(got); }, 700);
    });
    r.on('error', reject); r.end();
  });
}

server.listen(0, async () => {
  try {
    const tkA = (await call('POST', '/api/tailor/login', { code: A.code, pin: A.pin })).j.token;
    const tkB = (await call('POST', '/api/tailor/login', { code: B.code, pin: B.pin })).j.token;
    assert.ok(tkA && tkB, 'both craftsmen must be able to log in');

    assert.deepStrictEqual(await nums(tkA), ['INV-MOVE-1'], 'the invoice starts on the first craftsman');
    assert.deepStrictEqual(await nums(tkB), [], 'the second craftsman must not see it');

    // The shop moves the invoice: same statement db:updateInvoiceTailor runs.
    db.prepare('UPDATE invoices SET tailor_id = ? WHERE id = 1').run(b);

    assert.deepStrictEqual(await nums(tkA), [], 'after the move the first craftsman keeps no copy');
    assert.deepStrictEqual(await nums(tkB), ['INV-MOVE-1'], 'the invoice is now on the second craftsman');

    // The old printed label still carries a QR: the first craftsman is refused
    // with a plain message, the second one works normally.
    const oldScan = await call('POST', '/api/tailor/scan', { qr: 'tok-move-1' }, tkA);
    assert.strictEqual(oldScan.s, 409, 'the old craftsman must be refused, got ' + oldScan.s);
    assert.ok(/اتحولت/.test(oldScan.j.error), 'the refusal must say the invoice moved: ' + oldScan.j.error);
    const newScan = await call('POST', '/api/tailor/scan', { qr: 'tok-move-1' }, tkB);
    assert.strictEqual(newScan.s, 200, 'the new craftsman scans it: ' + JSON.stringify(newScan.j));

    // Both phones hear the move without pulling: the old one refetches and drops
    // it, the new one refetches and shows it.
    const watcher = listen(tkA);
    await new Promise(r => setTimeout(r, 150));
    pushTailor(b, 'invoice', { invoice_number: 'INV-MOVE-1', moved: true });
    pushTailor(a, 'invoice', { invoice_number: 'INV-MOVE-1', moved: true, dropped: true });
    const events = await watcher;
    assert.ok(events.some(e => e.event === 'invoice' && e.data.moved), 'the old craftsman must be told to refetch');

    // A third craftsman never sees it at all.
    const c = db.prepare("INSERT INTO employees (name, job_title) VALUES ('ترزي تالت','ترزي')").run().lastInsertRowid;
    const C = v14.grantTailorAccess(db, c);
    const tkC = (await call('POST', '/api/tailor/login', { code: C.code, pin: C.pin })).j.token;
    assert.deepStrictEqual(await nums(tkC), [], 'an unrelated craftsman must never see it');

    console.log('ALL OK tailor-move');
  } catch (e) {
    console.error('FAIL', e);
    process.exitCode = 1;
  } finally {
    server.close();
  }
});
