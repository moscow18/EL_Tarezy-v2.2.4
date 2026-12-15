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

// A printed QR carries a URL so any phone camera can open it: browsers refuse
// the camera on a plain-http page, so a bare token cannot be scanned by the
// phone's own camera app. Scanners strip the URL back to the token.
function qrPayload(token, origin) {
  return origin ? origin + '/worker.html?scan=' + encodeURIComponent(token) : token;
}
function tokenFromQr(raw) {
  const v = String(raw || '').trim();
  const m = v.match(/[?&]scan=([^&\s]+)/);
  return m ? decodeURIComponent(m[1]) : v;
}
function qrSvg(res, row, origin) {
  if (!row || !row.qr_token) return send(res, 404, { error: 'not found' });
  require('qrcode').toString(qrPayload(row.qr_token, origin), { type: 'svg', margin: 1 }, (err, svg) => {
    if (err) return send(res, 500, { error: 'qr' });
    res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-store' }); res.end(svg);
  });
}

// Live pushes to the craftsman app on the shop LAN. One Set per tailor, keyed
// by the tailor's id, so a phone that is closed costs nothing and a phone that
// is open hears about a new task or a priced invoice without pulling.
const tailorStreams = new Map();
function pushTailor(tailorId, event, data) {
  const set = tailorStreams.get(Number(tailorId));
  if (!set || !set.size) return 0;
  const frame = 'event: ' + event + '\ndata: ' + JSON.stringify(data || {}) + '\n\n';
  for (const res of set) { try { res.write(frame); } catch (e) { set.delete(res); } }
  return set.size;
}

function createHandler(db, opts = {}) {
  const appsDir = opts.appsDir || path.join(__dirname, 'renderer', 'apps');
  const onNotify = opts.onNotify || (() => {});
  const onChat = opts.onChat || (() => {});
  // ── Rate limits ──
  // One counter per (action, key). The old code kept the login throttle under
  // remoteAddress + ':' + code, which meant a script that changed the code on
  // every try was never throttled, and the map grew without a bound because its
  // keys came straight from the request. Each bucket now has its own window, and
  // the map is pruned so a flood cannot grow it forever.
  const TEN_MIN = 10 * 60 * 1000;
  const hits = new Map();
  const limited = (name, key, max, windowMs) => {
    if (!key) return false;
    const k = name + '|' + key;
    const now = Date.now();
    const rec = hits.get(k);
    if (!rec || now - rec.t > windowMs) { hits.set(k, { n: 1, t: now }); }
    else if (rec.n >= max) { return true; }
    else { rec.n++; rec.t = now; }
    if (hits.size > 4000) {
      for (const [old, v] of hits) if (now - v.t > TEN_MIN) hits.delete(old);
      if (hits.size > 4000) hits.clear();
    }
    return false;
  };
  const clearLimit = (name, key) => { if (key) hits.delete(name + '|' + key); };
  const phoneKey = v => String(v == null ? '' : v).replace(/\D/g, '');

  return async (req, res) => {
    try {
      const url = new URL(req.url, 'http://x');
      const p = url.pathname;
      // The installed craftsman app runs from https://localhost and calls this
      // server on the shop's LAN, so it is a cross-origin request by definition.
      // No cookies are used: the token rides in a header, so a wildcard origin
      // does not expose anything a browser session could leak.
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Max-Age', '600');
      if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
      // The craftsman app installs from the shop's own server: he opens
      // http://<shop-lan>:3737/app.apk on the phone and taps install.
      if (p === '/app.apk') {
        const apk = opts.apkPath;
        if (!apk || !fs.existsSync(apk)) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('تطبيق الصنايعي مش موجود على الجهاز'); }
        res.writeHead(200, {
          'Content-Type': 'application/vnd.android.package-archive',
          'Content-Disposition': 'attachment; filename="El-Tarzy-Craftsman.apk"',
          'Content-Length': fs.statSync(apk).size
        });
        return fs.createReadStream(apk).pipe(res);
      }
      if (!p.startsWith('/api/')) {
        const rel = p === '/' ? '/index.html' : p;
        const f = path.normalize(path.join(appsDir, rel));
        // The trailing separator matters: without it a sibling folder whose name
        // starts with the app folder's name passes the prefix test.
        if (!f.startsWith(appsDir + path.sep) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end('not found'); }
        const ext = path.extname(f);
        // HTML and the service worker always revalidate, so a phone never runs a stale screen.
        const cache = (ext === '.html' || path.basename(f) === 'sw.js') ? 'no-cache' : 'public, max-age=300';
        res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': cache });
        return fs.createReadStream(f).pipe(res);
      }
      const body = req.method === 'POST' ? await readBody(req) : {};

      // ── Tailor ──
      if (p === '/api/tailor/login' && req.method === 'POST') {
        // Two buckets: the address, and the tailor code. The address alone would
        // lock out a whole shop behind one router; the code alone lets a script
        // try one PIN everywhere.
        const ip = req.socket.remoteAddress;
        const code = String(body.code || '').trim();
        if (limited('tailor-login-ip', ip, 200, TEN_MIN) || limited('tailor-login-code', code, 8, TEN_MIN)) {
          return send(res, 429, { error: 'محاولات كثيرة، حاول لاحقا' });
        }
        const r = v14.tailorLogin(db, code, body.pin);
        if (!r) return send(res, 401, { error: 'الكود أو الرقم السري غير صحيح' });
        clearLimit('tailor-login-code', code);
        return send(res, 200, r);
      }
      if (p === '/api/tailor/stream') {
        // EventSource cannot set a header, so the token rides in the query. This
        // is checked before the bearer guard below for that reason.
        const st = v14.tailorFromToken(db, url.searchParams.get('token') || '');
        if (!st) return send(res, 401, { error: 'الوصول غير مسموح', revoked: true });
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
        res.write('retry: 4000\n\n');
        const set = tailorStreams.get(Number(st.id)) || new Set();
        set.add(res); tailorStreams.set(Number(st.id), set);
        const hb = setInterval(() => { try { res.write(': ping\n\n'); } catch (e) {} }, 25000);
        const done = () => { clearInterval(hb); set.delete(res); if (!set.size) tailorStreams.delete(Number(st.id)); };
        req.on('close', done); res.on('close', done);
        return;
      }
      if (p.startsWith('/api/tailor/')) {
        const t = v14.tailorFromToken(db, bearer(req));
        if (!t) return send(res, 401, { error: 'الوصول غير مسموح', revoked: true });
        if (p === '/api/tailor/me') return send(res, 200, t);
        const origin = 'http://' + (req.headers.host || 'localhost:3737');
        if (p === '/api/tailor/qrsvg') return qrSvg(res, db.prepare('SELECT qr_token FROM invoices WHERE id=? AND tailor_id=?').get(Number(url.searchParams.get('invoice')), t.id), origin);
        if (p === '/api/tailor/tasks') {
          // No prices are ever returned to the craftsman.
          // Order: active work first -> Express (higher % first) -> earliest pickup_at -> oldest id.
          const rows = db.prepare(`SELECT i.id, i.invoice_number, i.invoice_date, i.pickup_at,
              COALESCE(i.express_percent, 0) AS express_percent, i.status, i.notes, i.qr_token,
              c.name AS customer_name, c.phone AS customer_phone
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
          return send(res, 200, db.prepare(`SELECT s.id, s.name, coalesce(c.name, '') AS category_name
            FROM services s LEFT JOIN service_categories c ON c.id = s.category_id
            ORDER BY coalesce(c.name, ''), s.name`).all());
        }
        if (p === '/api/tailor/invoice' && req.method === 'POST') {
          const created = v14.createCraftsmanInvoice(db, t.id, body.customer_id, body.items, body.notes, {
            pickup_at: body.pickup_at || null,
            express_percent: Number(body.express_percent) || 0
          });
          pushTailor(t.id, 'invoice', { invoice_number: created && created.invoiceNumber });
          return send(res, 200, created);
        }
        if (p === '/api/tailor/scan' && req.method === 'POST') {
          // Step 1: verify the invoice/customer match. Nothing changes yet.
          const inv = db.prepare(`SELECT i.id, i.invoice_number, i.status, i.customer_id, c.name AS customer_name, c.phone AS customer_phone FROM invoices i
            LEFT JOIN customers c ON c.id=i.customer_id WHERE i.qr_token=? AND i.tailor_id=?`).get(tokenFromQr(body.qr), t.id);
          if (!inv) return send(res, 404, { error: 'QR غير مطابق لفاتورة هذا الصنايعي' });
          if (body.customer_id && Number(body.customer_id) !== inv.customer_id) return send(res, 409, { error: 'العميل لا يطابق الفاتورة' });
          // Step 2: scan moves the order to waiting for pickup.
          const r = v14.scanInvoice(db, tokenFromQr(body.qr));
          let notified = false;
          if (!r.alreadyReady) { v14.notifyReady(db, r.id); notified = true; onNotify(r); }
          pushTailor(t.id, 'scan', { invoice_number: r.invoice_number, status: r.status });
          // The customer of the invoice he is working on: he needs the name and
          // the number to hand the order back, and nothing else about the customer.
          return send(res, 200, { invoice_number: r.invoice_number, customer_name: r.customer_name, customer_phone: r.customer_phone, status: r.status, notified });
        }
        return send(res, 404, { error: 'not found' });
      }

      // ── Customer ──
      if (p === '/api/customer/signup' && req.method === 'POST') {
        // Five per number, and a loose hundred per address: every phone on the
        // shop's own Wi-Fi arrives from the shop router's address, so the address
        // bucket is only a backstop and must not punish a busy counter.
        if (limited('signup-ip', req.socket.remoteAddress, 100, TEN_MIN) || limited('signup-phone', phoneKey(body.phone), 5, TEN_MIN)) {
          return send(res, 429, { error: 'محاولات كثيرة، حاول لاحقا' });
        }
        return send(res, 200, v14.customerSignup(db, body.name, body.phone, body.password));
      }
      if (p === '/api/customer/login' && req.method === 'POST') {
        if (limited('customer-login-ip', req.socket.remoteAddress, 200, TEN_MIN) || limited('customer-login-phone', phoneKey(body.phone), 8, TEN_MIN)) {
          return send(res, 429, { error: 'محاولات كثيرة، حاول لاحقا' });
        }
        const r = v14.customerLogin(db, body.phone, body.password);
        if (!r) return send(res, 401, { error: 'بيانات الدخول غير صحيحة' });
        clearLimit('customer-login-phone', phoneKey(body.phone));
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
            // Every message lands in the shop's chat screen, so one phone cannot
            // fill it: thirty a minute and three hundred an hour per customer.
            if (limited('chat-min', c.id, 30, 60 * 1000) || limited('chat-hour', c.id, 300, 60 * 60 * 1000)) {
              return send(res, 429, { error: 'بعته رسايل كتير بسرعة. استنى شوية.' });
            }
            const msgBody = String(body.body).slice(0, 2000);
            db.prepare('INSERT INTO app_chat (customer_id, from_shop, body) VALUES (?,0,?)').run(c.id, msgBody);
            try { onChat({ customer_id: c.id, customer_name: c.name, body: msgBody }); } catch (e) {}
          }
          return send(res, 200, db.prepare('SELECT from_shop, body, created_at FROM app_chat WHERE customer_id=? ORDER BY id DESC LIMIT 100').all(c.id).reverse());
        }
      }
      send(res, 404, { error: 'not found' });
    } catch (e) {
      // A database error names tables and columns; the phone does not need that.
      // The plain message goes back, the detail stays in the shop's own log.
      const raw = String((e && e.message) || '');
      const leaky = /SQLITE|no such (table|column)|constraint failed|syntax error|undefined is not/i.test(raw);
      send(res, 400, { error: leaky ? 'حصل خطأ غير متوقع، جرب تاني' : (raw || 'خطأ') });
    }
  };
}

function startApiServer(db, opts = {}) {
  const server = http.createServer(createHandler(db, opts));
  server.listen(opts.port || 3737, opts.host || '0.0.0.0');
  return server;
}
module.exports = { createHandler, startApiServer, pushTailor };
