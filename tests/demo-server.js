// Dummy-data demo server for screenshots only.
const Database = require('better-sqlite3'); const fs = require('fs'); const http = require('http');
const v14 = require('../database/redesign-v14'); const { createHandler } = require('../api-server');
const db = new Database(':memory:'); db.pragma('foreign_keys = ON');
db.exec(fs.readFileSync(__dirname + '/../database/schema.sql', 'utf8'));
const rs = s => { try { db.exec(s); } catch (e) {} };
rs("ALTER TABLE invoices ADD COLUMN tailor_id INTEGER REFERENCES employees(id)"); rs("ALTER TABLE invoices ADD COLUMN status TEXT DEFAULT 'تحت الشغل'");
v14.migrate(db, rs);
const emp = db.prepare("INSERT INTO employees (name, job_title) VALUES ('كريم نبيل','ترزي')").run().lastInsertRowid;
const cust = db.prepare("INSERT INTO customers (name, phone, points_balance) VALUES ('ليلى حسن','01012345678',640)").run().lastInsertRowid;
const g = v14.grantTailorAccess(db, emp);
const inv = v14.createCraftsmanInvoice(db, emp, cust, [{ service_name: 'بنطلون تقصير', quantity: 1 }, { service_name: 'بلوزة تضييق', quantity: 1 }, { service_name: 'اسدال تقصير', quantity: 1 }]);
db.prepare("UPDATE invoices SET is_held=0, needs_pricing=0, net_total=70, remaining=40 WHERE id=?").run(inv.invoiceId);
db.prepare("INSERT INTO loyalty_ledger (customer_id, kind, points, note) VALUES (?, 'earn', 640, 'نقاط فاتورة')").run(cust);
const acc = v14.customerSignup(db, 'ليلى حسن', '01012345678', '1234');
const wt = v14.tailorLogin(db, g.code, g.pin).token;
const h = createHandler(db);
http.createServer((q, r) => {
  const m = q.url.match(/^\/__demo\/(worker|customer)(\?.*)?$/);
  if (m) { const k = m[1] === 'worker' ? 'wtoken' : 'ctoken'; const t = m[1] === 'worker' ? wt : acc.token;
    r.writeHead(200, { 'Content-Type': 'text/html' }); return r.end(`<script>localStorage.${k}='${t}';location='/${m[1]}.html${q.url.split('?')[1] ? '#' + q.url.split('?')[1] : ''}'</script>`); }
  h(q, r);
}).listen(3799, () => console.log('up', g.code, g.pin));
