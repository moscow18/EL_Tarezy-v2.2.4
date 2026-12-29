'use strict';
// V14 local HTTP API for the craftsman app and the customer app.
// Every tailor request re-checks the session against the employee row, so a
// disabled or deleted tailor is locked out on the very next request.
const http = require('http');
const fs = require('fs');
const path = require('path');
const v14 = require('./database/redesign-v14');
const ownerApp = require('./database/owner-app');

// The build stamp is what lets an installed app notice a new shop build. It is
// stamped into sw.js and the pages at serve time, so every release changes it.
const BUILD = (() => {
  try {
    const v = require('./package.json').version || '0';
    const apps = path.join(__dirname, 'renderer', 'apps');
    let newest = 0;
    for (const f of fs.readdirSync(apps)) {
      try { const st = fs.statSync(path.join(apps, f)); if (st.isFile() && st.mtimeMs > newest) newest = st.mtimeMs; } catch (e) {}
    }
    return v + '.' + Math.floor(newest / 1000).toString(36);
  } catch (e) { return 'dev'; }
})();

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.webmanifest': 'application/manifest+json', '.ttf': 'font/ttf', '.woff2': 'font/woff2' };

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
  const onCraftsmanInvoice = opts.onCraftsmanInvoice || (() => {});
  // Any change made from a phone must reach the screens open on the shop PC.
  const onDataChanged = opts.onDataChanged || (() => {});
  const resolveApkPath = () => {
    try {
      const p = typeof opts.apkPath === 'function' ? opts.apkPath() : opts.apkPath;
      return (p && fs.existsSync(p)) ? p : null;
    } catch (e) { return null; }
  };
  const loginFails = new Map();
  const throttled = key => { const f = loginFails.get(key); return f && f.n >= 8 && Date.now() - f.t < 10 * 60 * 1000; };
  const fail = key => { const f = loginFails.get(key) || { n: 0, t: 0 }; f.n++; f.t = Date.now(); loginFails.set(key, f); };

  return async (req, res) => {
    try {
      const url = new URL(req.url, 'http://x');
      const p = url.pathname;
      // The installed craftsman app runs from https://localhost and calls this
      // server on the shop's LAN, so it is a cross-origin request by definition.
      // No cookies are used: the token rides in a header, so a wildcard origin
      // does not expose anything a browser session could leak.
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Device-Id');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Max-Age', '600');
      if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
      // Public metadata so the mobile page knows whether a direct APK download is bundled.
      if (p === '/api/app-version') return send(res, 200, { build: BUILD });
      if (p === '/api/app-meta') {
        const apk = resolveApkPath();
        return send(res, 200, { hasApk: Boolean(apk), apkUrl: '/app.apk', apkSize: apk ? fs.statSync(apk).size : 0 });
      }
      // The craftsman app installs from the shop's own server: he opens
      // http://<shop-lan>:3737/app.apk on the phone and taps install.
      if (p === '/app.apk') {
        const apk = resolveApkPath();
        if (!apk) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('ملف الـ APK غير مرفوع بعد على جهاز المحل — يمكنك تثبيت التطبيق مباشرة من المتصفح (إضافة للشاشة الرئيسية) أو رفع El-Tarzy-Craftsman.apk من نافذة تطبيق الصنايعي.'); }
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
        if (!f.startsWith(appsDir) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end('not found'); }
        const ext = path.extname(f);
        const isShell = ext === '.html' || path.basename(f) === 'sw.js';
        if (isShell) {
          // A phone that installed the app kept the screen it first installed,
          // because nothing told it a new build existed. The stamp below makes
          // every release a different file, so the installed app updates itself
          // on the next open instead of needing a delete and a reinstall.
          const text = fs.readFileSync(f, 'utf8').split('__BUILD__').join(BUILD);
          res.writeHead(200, { 'Content-Type': MIME[ext] || 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
          return res.end(text);
        }
        res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': 'public, max-age=300' });
        return fs.createReadStream(f).pipe(res);
      }
      const body = req.method === 'POST' ? await readBody(req) : {};

      // ── Tailor ──
      if (p === '/api/tailor/login' && req.method === 'POST') {
        const key = req.socket.remoteAddress + ':' + body.code;
        if (throttled(key)) return send(res, 429, { error: 'محاولات كثيرة، حاول لاحقا' });
        const devId = body.deviceId || req.headers['x-device-id'] || '';
        const devLabel = body.deviceLabel || (req.headers['user-agent'] || '').slice(0, 80);
        const r = v14.tailorLogin(db, String(body.code || ''), body.pin, devId, devLabel);
        if (!r) { fail(key); return send(res, 401, { error: 'الكود أو الرقم السري غير صحيح' }); }
        if (r.locked) return send(res, 403, { error: r.error, locked: true });
        return send(res, 200, r);
      }
      if (p === '/api/tailor/claim-qr' && req.method === 'POST') {
        const devId = body.deviceId || req.headers['x-device-id'] || '';
        const devLabel = body.deviceLabel || (req.headers['user-agent'] || '').slice(0, 80);
        const r = v14.claimTailorQr(db, body.token, devId, devLabel);
        if (!r || r.error) return send(res, r && r.locked ? 403 : 401, { error: (r && r.error) || 'الرابط غير صالح', locked: !!(r && r.locked) });
        return send(res, 200, r);
      }
      if (p === '/api/tailor/stream') {
        // EventSource cannot set a header, so the token rides in the query. This
        // is checked before the bearer guard below for that reason.
        const st = v14.tailorFromToken(db, url.searchParams.get('token') || '', url.searchParams.get('device') || '');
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
        const devId = req.headers['x-device-id'] || '';
        const t = v14.tailorFromToken(db, bearer(req), devId);
        if (!t) return send(res, 401, { error: 'الوصول غير مسموح أو مربوط بموبايل آخر', revoked: true });
        if (p === '/api/tailor/me') return send(res, 200, t);
        const proto = (req.headers['x-forwarded-proto'] || '').split(',')[0].trim() || 'http';
        const origin = proto + '://' + (req.headers.host || 'localhost:3737');
        if (p === '/api/tailor/qrsvg') return qrSvg(res, db.prepare('SELECT qr_token FROM invoices WHERE id=? AND tailor_id=?').get(Number(url.searchParams.get('invoice')), t.id), origin);
        if (p === '/api/tailor/tasks') {
          // No prices are ever returned to the craftsman.
          // Order: active work first -> Express (higher % first) -> earliest pickup_at -> oldest id.
          const rows = db.prepare(`SELECT i.id, i.invoice_number, i.invoice_date, i.pickup_at,
              COALESCE(i.express_percent, 0) AS express_percent, i.status, i.notes, i.qr_token,
              c.name AS customer_name, c.phone AS customer_phone
            FROM invoices i LEFT JOIN customers c ON c.id=i.customer_id
            WHERE i.tailor_id=?
              -- A finished job leaves his list: it is handed over, returned or
              -- cancelled, so the next one comes up in its place.
              AND i.status NOT IN ('تم التسليم','مستلم','مرتجع','ملغي','ملغى')
            ORDER BY
              CASE
                WHEN i.status IN ('جاهز للاستلام','في انتظار الاستلام','انتظار الاستلام') THEN 1
                ELSE 0
              END ASC,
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
          return send(res, 200, db.prepare(`SELECT s.id, s.name, COALESCE(NULLIF(TRIM(c.name), ''), 'عام') AS category_name
            FROM services s LEFT JOIN service_categories c ON c.id = s.category_id
            ORDER BY COALESCE(NULLIF(TRIM(c.name), ''), 'عام'), s.name`).all());
        }
        if (p === '/api/tailor/invoice' && req.method === 'POST') {
          const created = v14.createCraftsmanInvoice(db, t.id, body.customer_id, body.items, body.notes, {
            pickup_at: body.pickup_at || null,
            express_percent: Number(body.express_percent) || 0
          });
          pushTailor(t.id, 'invoice', { invoice_number: created && created.invoiceNumber });
          try {
            onCraftsmanInvoice({
              invoiceId: created && created.invoiceId,
              invoiceNumber: created && created.invoiceNumber,
              tailorId: t.id,
              tailorName: t.name,
              itemsCount: Array.isArray(body.items) ? body.items.length : 0,
              express_percent: Number(body.express_percent) || 0
            });
          } catch (e) {}
          try { onDataChanged('craftsman:invoice'); } catch (e) {}
          return send(res, 200, created);
        }
        if (p === '/api/tailor/scan' && req.method === 'POST') {
          // Step 1: verify the invoice/customer match. Nothing changes yet.
          const scanTok = tokenFromQr(body.qr);
          const own = db.prepare(`SELECT i.id, i.invoice_number, i.status, i.customer_id, c.name AS customer_name, c.phone AS customer_phone FROM invoices i
            LEFT JOIN customers c ON c.id=i.customer_id WHERE i.qr_token=? AND i.tailor_id=?`).get(scanTok, t.id);
          // The shop may have moved this invoice to another tailor after the
          // label was printed. The old craftsman is told plainly, instead of
          // scanning work that is no longer his.
          if (!own && db.prepare('SELECT 1 FROM invoices WHERE qr_token=?').get(scanTok)) {
            return send(res, 409, { error: 'الفاتورة دي اتحولت لصنايعي تاني — مش هتلاقيها عندك تاني', moved: true });
          }
          const inv = own;
          if (!inv) return send(res, 404, { error: 'QR غير مطابق لفاتورة هذا الصنايعي' });
          if (body.customer_id && Number(body.customer_id) !== inv.customer_id) return send(res, 409, { error: 'العميل لا يطابق الفاتورة' });
          // Step 2: one QR, two scans. The first starts the clock on the machine
          // and tells the customer nothing; the second makes it ready and sends
          // the single notification; a third does nothing at all.
          // Counted before the scan, because the scan itself can queue the
          // notification. notified means a message was created by this scan,
          // not that the stage has ever notified: a repeat scan reports false.
          const notesBefore = db.prepare('SELECT COUNT(*) c FROM customer_notifications WHERE invoice_id=?').get(inv.id).c;
          const r = v14.scanInvoice(db, tokenFromQr(body.qr), { tailorId: t.id });
          if (r.action === 'started') v14.notifyStarted(db, r.id);
          if (r.action === 'ready') { v14.notifyReady(db, r.id); onNotify(r); }
          const notified = db.prepare('SELECT COUNT(*) c FROM customer_notifications WHERE invoice_id=?').get(r.id).c > notesBefore;
          pushTailor(t.id, 'scan', { invoice_number: r.invoice_number, status: r.status, action: r.action });
          const after = db.prepare('SELECT work_started_at, ready_at FROM invoices WHERE id=?').get(r.id);
          try { onDataChanged('craftsman:scan'); } catch (e) {}
          // The customer of the invoice he is working on: he needs the name and
          // the number to hand the order back, and nothing else about the customer.
          return send(res, 200, {
            action: r.action, invoice_number: r.invoice_number, customer_name: r.customer_name,
            customer_phone: r.customer_phone, status: r.status, notified,
            work_started_at: after && after.work_started_at, ready_at: after && after.ready_at
          });
        }

        // رجوع خطوة: undo the last scan on this invoice.
        if (p === '/api/tailor/scan-undo' && req.method === 'POST') {
          const inv = db.prepare('SELECT id, invoice_number FROM invoices WHERE (qr_token=? OR invoice_number=?) AND tailor_id=?')
            .get(tokenFromQr(body.qr || ''), String(body.invoice_number || ''), t.id);
          if (!inv) return send(res, 404, { error: 'الفاتورة مش بتاعتك' });
          const r = v14.undoScan(db, inv.id);
          pushTailor(t.id, 'scan', { invoice_number: inv.invoice_number, status: r && r.status, action: 'undo' });
          try { onDataChanged('craftsman:scan-undo'); } catch (e) {}
          const after = db.prepare('SELECT work_started_at, ready_at FROM invoices WHERE id=?').get(inv.id);
          return send(res, 200, { action: r.action, invoice_number: inv.invoice_number, status: r.status, work_started_at: after.work_started_at, ready_at: after.ready_at });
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
            FROM invoices i LEFT JOIN employees e ON e.id=i.tailor_id WHERE i.customer_id=? AND (COALESCE(i.is_held,0)=0 OR i.status IN ('في انتظار الاستلام','جاهز للاستلام')) ORDER BY i.id DESC LIMIT 50`).all(c.id));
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
      // ── Owner (صاحب المحل) ──
      // كود الربط بيطلع من إعدادات جهاز المحل بس، والتوكن بعد كده مربوط بموبايل
      // واحد. مسارات صاحب المحل منفصلة تماماً عن مسارات الصنايعي والعميل: توكن
      // صنايعي أو عميل هنا بيترفض، وتوكن صاحب المحل مابيخشش على شاشاتهم.
      if (p === '/api/owner/pair' && req.method === 'POST') {
        const key = 'owner-pair:' + req.socket.remoteAddress;
        if (throttled(key)) return send(res, 429, { error: 'محاولات كثيرة، حاول بعد شوية' });
        const devId = body.deviceId || req.headers['x-device-id'] || '';
        const devLabel = body.deviceLabel || (req.headers['user-agent'] || '').slice(0, 80);
        const r = ownerApp.claimPairToken(db, body.token, devId, devLabel);
        if (r.error) { fail(key); return send(res, 401, { error: r.error }); }
        return send(res, 200, r);
      }
      if (p.startsWith('/api/owner/')) {
        const o = ownerApp.ownerFromToken(db, bearer(req), req.headers['x-device-id'] || '');
        if (!o) return send(res, 401, { error: 'الوصول غير مسموح — اربط التطبيق من إعدادات المحل', revoked: true });
        if (p === '/api/owner/me') {
          const extra = (() => { try { return opts.ownerStatus ? opts.ownerStatus() : {}; } catch (e) { return {}; } })();
          // إعدادات السحابة بتوصل للموبايل هنا مرة واحدة وقت الربط: العنوان
          // والمفتاح العام ومعرّف المحل وتوكن صاحب المحل (قراءة بس).
          const cloud = (() => {
            try {
              const cfg = Object.fromEntries(db.prepare('SELECT key, value FROM sync_config').all().map((r) => [r.key, r.value]));
              const tok = db.prepare("SELECT value FROM app_config WHERE key = 'owner_cloud_token'").get();
              const ready = !!(cfg.cloud_url && cfg.anon_key && cfg.shop_id && tok && tok.value);
              return {
                ready,
                url: ready ? String(cfg.cloud_url).replace(/\/+$/, '') : '',
                anonKey: ready ? String(cfg.anon_key) : '',
                shopId: ready ? String(cfg.shop_id) : '',
                token: ready ? String(tok.value) : ''
              };
            } catch (e) { return { ready: false }; }
          })();
          return send(res, 200, { ...o, shop: ownerApp.shopName(db), build: BUILD, cloud, ...extra });
        }
        if (p === '/api/owner/home') return send(res, 200, ownerApp.home(db));
        if (p === '/api/owner/orders') return send(res, 200, ownerApp.orders(db, {
          status: url.searchParams.get('status') || 'active',
          tailor_id: url.searchParams.get('tailor'),
          q: url.searchParams.get('q') || ''
        }));
        if (p === '/api/owner/tailors') return send(res, 200, ownerApp.tailors(db));
        if (p === '/api/owner/invoices') return send(res, 200, ownerApp.invoices(db, {
          from: url.searchParams.get('from'), to: url.searchParams.get('to'), q: url.searchParams.get('q') || ''
        }));
        if (p === '/api/owner/invoice') {
          const d = ownerApp.invoiceDetail(db, url.searchParams.get('id'));
          return d ? send(res, 200, d) : send(res, 404, { error: 'الفاتورة مش موجودة' });
        }
        if (p === '/api/owner/customers') return send(res, 200, ownerApp.customers(db, { q: url.searchParams.get('q') || '' }));
        if (p === '/api/owner/customer') {
          const d = ownerApp.customerDetail(db, url.searchParams.get('id'));
          return d ? send(res, 200, d) : send(res, 404, { error: 'العميل مش موجود' });
        }
        if (p === '/api/owner/money') return send(res, 200, ownerApp.money(db, { date: url.searchParams.get('date') || '' }));
        if (p === '/api/owner/activity') return send(res, 200, ownerApp.activity(db));
        if (p === '/api/owner/unpair' && req.method === 'POST') return send(res, 200, ownerApp.unpair(db));
        return send(res, 404, { error: 'not found' });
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
module.exports = { createHandler, startApiServer, pushTailor };
