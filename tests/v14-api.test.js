// Runs against an in-memory DB with dummy data only.
const Database = require('better-sqlite3'); const fs = require('fs'); const http = require('http'); const assert = require('assert');
const v14 = require('../database/redesign-v14'); const { createHandler } = require('../api-server');
const db = new Database(':memory:'); db.pragma('foreign_keys = ON');
db.exec(fs.readFileSync(__dirname + '/../database/schema.sql', 'utf8'));
const runSafe = s => { try { db.exec(s); } catch (e) {} };
runSafe("ALTER TABLE invoices ADD COLUMN tailor_id INTEGER REFERENCES employees(id)");
runSafe("ALTER TABLE invoices ADD COLUMN status TEXT DEFAULT 'تحت الشغل'");
v14.migrate(db, runSafe);
const emp = db.prepare("INSERT INTO employees (name, job_title) VALUES ('ترزي تجريبي','ترزي')").run().lastInsertRowid;
const cust = db.prepare("INSERT INTO customers (name, phone) VALUES ('عميل تجريبي','01000000903')").run().lastInsertRowid;
const { code, pin } = v14.grantTailorAccess(db, emp);
const server = http.createServer(createHandler(db, { onNotify: () => {} }));
function call(method, path, body, token) {
  return new Promise((ok, no) => { const r = http.request({ port: server.address().port, path, method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) } },
    res => { let d = ''; res.on('data', c => d += c); res.on('end', () => ok({ s: res.statusCode, j: JSON.parse(d || '{}') })); }); r.on('error', no); r.end(body ? JSON.stringify(body) : undefined); });
}
server.listen(0, async () => {
  try {
    assert.strictEqual((await call('POST', '/api/tailor/login', { code, pin: '000000' })).s, 401);
    const lg = await call('POST', '/api/tailor/login', { code, pin }); assert.strictEqual(lg.s, 200); const tk = lg.j.token;
    const inv = await call('POST', '/api/tailor/invoice', { customer_id: cust, items: [{ service_name: 'تفصيل بدلة', quantity: 1 }] }, tk); assert.strictEqual(inv.s, 200);
    const svg = await new Promise(ok=>http.get({port:server.address().port,path:'/api/tailor/qrsvg?invoice='+inv.j.invoiceId,headers:{Authorization:'Bearer '+tk}},r=>{let d='';r.on('data',c=>d+=c);r.on('end',()=>ok(d))})); assert.ok(svg.includes('<svg'));
    const pg = await new Promise(ok=>http.get({port:server.address().port,path:'/worker.html'},r=>ok(r.statusCode))); assert.strictEqual(pg,200);
    for (const f of ['/manifest-worker.webmanifest','/manifest-customer.webmanifest','/sw.js','/icon-worker-512.png','/install.js','/jsQR.js','/app.css']) {
      const code = await new Promise(ok=>http.get({port:server.address().port,path:f},r=>{r.resume();ok(r.statusCode)})); assert.strictEqual(code,200,f);
    }
    // The craftsman picks from the shop's own catalog, grouped by category, and
    // never sees a price.
    db.prepare("INSERT INTO service_categories (name) VALUES ('بنطلون')").run();
    const catId = db.prepare("SELECT id FROM service_categories WHERE name='بنطلون'").get().id;
    db.prepare("INSERT INTO services (name, category_id) VALUES ('تقصير بنطلون', ?)").run(catId);
    const svc = await call('GET', '/api/tailor/services', null, tk);
    assert.strictEqual(svc.s, 200);
    const shorts = svc.j.find(x => x.name === 'تقصير بنطلون');
    assert.ok(shorts && shorts.category_name === 'بنطلون', 'services must carry their category: ' + JSON.stringify(svc.j).slice(0, 200));
    assert.ok(!JSON.stringify(svc.j).includes('sell_price') && !JSON.stringify(svc.j).includes('price'), 'services must not leak a price');
    const tasks = await call('GET', '/api/tailor/tasks', null, tk); assert.ok(!JSON.stringify(tasks.j).includes('net_total') && !JSON.stringify(tasks.j).includes('sell_price'));
    const row = db.prepare('SELECT * FROM invoices WHERE id=?').get(inv.j.invoiceId); assert.strictEqual(row.needs_pricing, 1); assert.strictEqual(row.tailor_id, emp);
    const item = db.prepare('SELECT id FROM invoice_items WHERE invoice_id=?').get(inv.j.invoiceId);
    v14.priceCraftsmanInvoice(db, inv.j.invoiceId, { [item.id]: 1850 }); assert.strictEqual(db.prepare('SELECT net_total FROM invoices WHERE id=?').get(inv.j.invoiceId).net_total, 1850);
    // customer app
    const su = await call('POST', '/api/customer/signup', { name: 'x', phone: '01000000903', password: '1234' }); assert.strictEqual(su.s, 200);
    // wrong customer scan rejected
    assert.strictEqual((await call('POST', '/api/tailor/scan', { qr: row.qr_token, customer_id: 9999 }, tk)).s, 409);
    // The printed QR carries a URL, so the phone's own camera opens it; the
    // scanner still has to accept that form.
    const scanned = await call('POST', '/api/tailor/scan', { qr: 'http://192.168.1.9:3737/worker.html?scan=' + encodeURIComponent(row.qr_token), customer_id: cust }, tk);
    assert.strictEqual(scanned.s, 200, 'a URL-shaped QR must scan: ' + JSON.stringify(scanned.j));
    // One QR, two scans: the first starts the clock on the machine and tells the
    // customer work began; the second makes it ready and notifies once more.
    assert.strictEqual(scanned.j.action, 'started');
    assert.strictEqual(scanned.j.status, 'تحت الشغل');
    assert.strictEqual(scanned.j.notified, true, 'the first scan must tell the customer work started');
    const ready = await call('POST', '/api/tailor/scan', { qr: row.qr_token, customer_id: cust }, tk);
    assert.strictEqual(ready.j.action, 'ready');
    assert.strictEqual(ready.j.status, 'في انتظار الاستلام');
    assert.strictEqual(ready.j.notified, true, 'the second scan must say it is ready');
    // A third scan changes nothing and never re-notifies.
    const sc = await call('POST', '/api/tailor/scan', { qr: row.qr_token }, tk);
    assert.strictEqual(sc.j.action, 'none'); assert.strictEqual(sc.j.status, 'في انتظار الاستلام'); assert.strictEqual(sc.j.notified, false);
    const notes = await call('POST', '/api/customer/notifications', {}, su.j.token); assert.strictEqual(notes.j.length, 2);
    const ords = await call('GET', '/api/customer/orders', null, su.j.token); assert.strictEqual(ords.j.length, 1); assert.ok(ords.j[0].tailor_name);
    // revoke: immediate lockout
    v14.revokeTailorAccess(db, emp); assert.strictEqual((await call('GET', '/api/tailor/me', null, tk)).s, 401);
    assert.strictEqual((await call('POST', '/api/tailor/login', { code, pin })).s, 401);
    // re-grant then delete: lockout
    const g = v14.grantTailorAccess(db, emp); const l2 = await call('POST', '/api/tailor/login', { code: g.code, pin: g.pin }); assert.strictEqual(l2.s, 200);
    db.prepare('UPDATE invoices SET tailor_id=NULL WHERE tailor_id=?').run(emp);
    db.prepare('DELETE FROM employees WHERE id=?').run(emp); assert.strictEqual((await call('GET', '/api/tailor/me', null, l2.j.token)).s, 401);
    console.log('ALL OK');
  } catch (e) { console.error('FAIL', e); process.exitCode = 1; } finally { server.close(); }
});
