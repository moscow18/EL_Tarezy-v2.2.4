'use strict';
// V14 local HTTP API for the craftsman app and the customer app.
// Every tailor request re-checks the session against the employee row, so a
// disabled or deleted tailor is locked out on the very next request.
const http = require('http');
const fs = require('fs');
const path = require('path');
const v14 = require('./database/redesign-v14');

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.ttf': 'font/ttf', '.woff2': 'font/woff2' };

function send(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let b = ''; req.on('data', c => { b += c; if (b.length > 1e6) { reject(new Error('big')); req.destroy(); } });
    req.on('end', () => { try { resolve(b ? JSON.parse(b) : {}); } catch (e) { reject(e); } });
  });
}
const bearer = req => (req.headers.authorization || '').replace(/^Bearer /, '');

function qrSvg(res, row) {
  if (!row || !row.qr_token) return send(res, 404, { error: 'not found' });
  require('qrcode').toString(row.qr_token, { type: 'svg', margin: 1 }, (err, svg) => {
    if (err) return send(res, 500, { error: 'qr' });
    res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-store' }); res.end(svg);
  });
}

function createHandler(db, opts = {}) {
  const appsDir = opts.appsDir || path.join(__dirname, 'renderer', 'apps');
  const onNotify = opts.onNotify || (() => {});
  const onChat = opts.onChat || (() => {});
  const loginFails = new Map();
  const throttled = key => { const f = loginFails.get(key); return f && f.n >= 8 && Date.now() - f.t < 10 * 60 * 1000; };
  const fail = key => { const f = loginFails.get(key) || { n: 0, t: 0 }; f.n++; f.t = Date.now(); loginFails.set(key, f); };

  return async (req, res) => {
    try {
      const url = new URL(req.url, 'http://x');
      const p = url.pathname;
      if (!p.startsWith('/api/')) {
        const rel = p === '/' ? '/index.html' : p;
        const f = path.normalize(path.join(appsDir, rel));
        if (!f.startsWith(appsDir) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end('not found'); }
        const ext = path.extname(f);
        // HTML and the service worker always revalidate, so a phone never runs a stale screen.
        const cache = (ext === '.html' || path.basename(f) === 'sw.js') ? 'no-cache' : 'public, max-age=300';
        res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': cache });
        return fs.createReadStream(f).pipe(res);
      }
      const body = req.method === 'POST' ? await readBody(req) : {};

      // ── Tailor ──
      if (p === '/api/tailor/login' && req.method === 'POST') {
        const key = req.socket.remoteAddress + ':' + body.code;
        if (throttled(key)) return send(res, 429, { error: 'محاولات كثيرة، حاول لاحقا' });
        const r = v14.tailorLogin(db, String(body.code || ''), body.pin);
        if (!r) { fail(key); return send(res, 401, { error: 'الكود أو الرقم السري غير صحيح' }); }
        return send(res, 200, r);
      }
      if (p.startsWith('/api/tailor/')) {
        const t = v14.tailorFromToken(db, bearer(req));
        if (!t) return send(res, 401, { error: 'الوصول غير مسموح', revoked: true });
        if (p === '/api/tailor/me') return send(res, 200, t);
        if (p === '/api/tailor/qrsvg') return qrSvg(res, db.prepare('SELECT qr_token FROM invoices WHERE id=? AND tailor_id=?').get(Number(url.searchParams.get('invoice')), t.id));
        if (p === '/api/tailor/tasks') {
          // No prices are ever returned to the craftsman.
          // Order: active work first -> Express (higher % first) -> earliest pickup_at -> oldest id.
          const rows = db.prepare(`SELECT i.id, i.invoice_number, i.invoice_date, i.pickup_at,
              COALESCE(i.express_percent, 0) AS express_percent, i.status, i.notes, i.qr_token, c.name AS customer_name
            FROM invoices i LEFT JOIN customers c ON c.id=i.customer_id
            WHERE i.tailor_id=?
            ORDER BY
              CASE
                WHEN i.status IN ('تم التسليم','مستلم','مرتجع','ملغي','ملغى') THEN 2
                WHEN i.status IN ('جاهز للاستلام','في انتظار الاستلام') THEN 1
                ELSE 0
              END ASC,
              CASE WHEN COALESCE(i.express_percent, 0) > 0 THEN 0 ELSE 1 END ASC,
              COALESCE(i.express_percent, 0) DESC,
              CASE WHEN i.pickup_at IS NULL OR TRIM(i.pickup_at) = '' THEN 1 ELSE 0 END ASC,
              i.pickup_at ASC,
              i.id ASC
            LIMIT 100`).all(t.id);
          const items = db.prepare('SELECT service_name, quantity FROM invoice_items WHERE invoice_id=?');
          return send(res, 200, rows.map(r => ({
            ...r,
            is_express: Number(r.express_percent || 0) > 0,
            items: items.all(r.id)
          })));
        }
        if (p === '/api/tailor/customers') {
          return send(res, 200, db.prepare('SELECT id, name, phone FROM customers WHERE name LIKE ? OR phone LIKE ? ORDER BY name LIMIT 30')
            .all('%' + (url.searchParams.get('q') || '') + '%', '%' + (url.searchParams.get('q') || '') + '%'));
        }
        if (p === '/api/tailor/services') {
          return send(res, 200, db.prepare('SELECT id, name FROM services ORDER BY name LIMIT 300').all());
        }
        if (p === '/api/tailor/invoice' && req.method === 'POST') {
          return send(res, 200, v14.createCraftsmanInvoice(db, t.id, body.customer_id, body.items, body.notes, {
            pickup_at: body.pickup_at || null,
            express_percent: Number(body.express_percent) || 0
          }));
        }
        if (p === '/api/tailor/scan' && req.method === 'POST') {
          // Step 1: verify the invoice/customer match. Nothing changes yet.
          const inv = db.prepare(`SELECT i.id, i.invoice_number, i.status, i.customer_id, c.name customer_name FROM invoices i
            LEFT JOIN customers c ON c.id=i.customer_id WHERE i.qr_token=? AND i.tailor_id=?`).get(String(body.qr || ''), t.id);
          if (!inv) return send(res, 404, { error: 'QR غير مطابق لفاتورة هذا الصنايعي' });
          if (body.customer_id && Number(body.customer_id) !== inv.customer_id) return send(res, 409, { error: 'العميل لا يطابق الفاتورة' });
          // Step 2: scan moves the order to waiting for pickup.
          const r = v14.scanInvoice(db, String(body.qr));
          let notified = false;
          if (!r.alreadyReady) { v14.notifyReady(db, r.id); notified = true; onNotify(r); }
          return send(res, 200, { invoice_number: r.invoice_number, customer_name: r.customer_name, status: r.status, notified });
        }
        return send(res, 404, { error: 'not found' });
      }

      // ── Customer ──
      if (p === '/api/customer/signup' && req.method === 'POST') return send(res, 200, v14.customerSignup(db, body.name, body.phone, body.password));
      if (p === '/api/customer/login' && req.method === 'POST') {
        const key = req.socket.remoteAddress + ':' + body.phone;
        if (throttled(key)) return send(res, 429, { error: 'محاولات كثيرة، حاول لاحقا' });
        const r = v14.customerLogin(db, body.phone, body.password);
        if (!r) { fail(key); return send(res, 401, { error: 'بيانات الدخول غير صحيحة' }); }
        return send(res, 200, r);
      }
      if (p.startsWith('/api/customer/')) {
        const c = v14.customerFromToken(db, bearer(req));
        if (!c) return send(res, 401, { error: 'سجل الدخول' });
        if (p === '/api/customer/me') return send(res, 200, c);
        if (p === '/api/customer/orders') {
          return send(res, 200, db.prepare(`SELECT i.id, i.invoice_number, i.invoice_date, i.status, i.ready_at, i.net_total, i.remaining,
              COALESCE(i.express_percent, 0) AS express_percent, e.name AS tailor_name
            FROM invoices i LEFT JOIN employees e ON e.id=i.tailor_id WHERE i.customer_id=? AND (COALESCE(i.is_held,0)=0 OR i.status='جاهز للاستلام') ORDER BY i.id DESC LIMIT 50`).all(c.id));
        }
        if (p === '/api/customer/qr') {
          const q = db.prepare('SELECT qr_token FROM invoices WHERE id=? AND customer_id=?').get(Number(url.searchParams.get('invoice')), c.id);
          return q ? send(res, 200, q) : send(res, 404, { error: 'not found' });
        }
        if (p === '/api/customer/qrsvg') {
          return qrSvg(res, db.prepare('SELECT qr_token FROM invoices WHERE id=? AND customer_id=?').get(Number(url.searchParams.get('invoice')), c.id));
        }
        if (p === '/api/customer/points') {
          return send(res, 200, { balance: c.points_balance || 0, settings: v14.getLoyaltySettings(db),
            ledger: db.prepare('SELECT kind, points, note, created_at FROM loyalty_ledger WHERE customer_id=? ORDER BY id DESC LIMIT 50').all(c.id) });
        }
        if (p === '/api/customer/notifications') {
          const rows = db.prepare('SELECT id, title, body, read, created_at FROM customer_notifications WHERE customer_id=? ORDER BY id DESC LIMIT 50').all(c.id);
          if (body.mark_read) db.prepare('UPDATE customer_notifications SET read=1 WHERE customer_id=?').run(c.id);
          return send(res, 200, rows);
        }
        if (p === '/api/customer/chat') {
          if (req.method === 'POST' && String(body.body || '').trim()) {
            const msgBody = String(body.body).slice(0, 2000);
            db.prepare('INSERT INTO app_chat (customer_id, from_shop, body) VALUES (?,0,?)').run(c.id, msgBody);
            try { onChat({ customer_id: c.id, customer_name: c.name, body: msgBody }); } catch (e) {}
          }
          return send(res, 200, db.prepare('SELECT from_shop, body, created_at FROM app_chat WHERE customer_id=? ORDER BY id DESC LIMIT 100').all(c.id).reverse());
        }
      }
      send(res, 404, { error: 'not found' });
    } catch (e) {
      send(res, 400, { error: e.message });
    }
  };
}

function startApiServer(db, opts = {}) {
  const server = http.createServer(createHandler(db, opts));
  server.listen(opts.port || 3737, opts.host || '0.0.0.0');
  return server;
}
module.exports = { createHandler, startApiServer };
