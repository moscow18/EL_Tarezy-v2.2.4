'use strict';
// تطبيق صاحب المحل: تطبيق منفصل بيقرا نفس قاعدة بيانات المحل.
// كل حاجة هنا للقراءة فقط — التطبيق مش بيكتب في السيستم، ولا بياخد أي صلاحية
// من صلاحيات الكاشير أو الصنايعي. الربط بيتم بكود من شاشة الإعدادات على جهاز
// المحل، ومربوط بموبايل واحد، وبيتقفل من نفس الشاشة.
const crypto = require('crypto');

const FINISHED_SQL = "('تم التسليم','مستلم','مرتجع','ملغي','ملغى')";
const WAITING_SQL = "('في انتظار الاستلام','جاهز للاستلام')";
const RECEIVED_SQL = "('استلام الطلب')";

function migrate(db, runSafe) {
  const safe = typeof runSafe === 'function' ? runSafe : (s) => { try { db.exec(s); } catch (e) {} };
  db.exec(`
    CREATE TABLE IF NOT EXISTS owner_app (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      device_id TEXT,
      device_label TEXT,
      paired_at TEXT,
      last_seen TEXT
    );
  `);
  safe("CREATE INDEX IF NOT EXISTS idx_owner_sessions ON app_sessions(kind)");
}

// ─── الربط ────────────────────────────────────────────────────────────────
// الكود بيطلع من الإعدادات على جهاز المحل بس، وصالح 15 دقيقة ولمرة واحدة.
const PAIR_TTL_MS = 15 * 60 * 1000;

function createPairToken(db) {
  // كود جديد يلغي أي كود قديم ما اتستخدمش، عشان ما يفضلش كود شغال في الدرج.
  db.prepare("DELETE FROM app_sessions WHERE kind = 'owner_pair'").run();
  const token = crypto.randomBytes(24).toString('hex');
  db.prepare("INSERT INTO app_sessions (token, kind, last_seen) VALUES (?, 'owner_pair', datetime('now'))").run(token);
  return { token, expiresAt: new Date(Date.now() + PAIR_TTL_MS).toISOString() };
}

function pairAgeMs(row) {
  if (!row || !row.created_at) return Infinity;
  const t = Date.parse(String(row.created_at).replace(' ', 'T') + 'Z');
  return Number.isFinite(t) ? Date.now() - t : Infinity;
}

// الموبايل بيبعت الكود ومعاه معرّف الجهاز، فبندّه الجهاز بيه.
function claimPairToken(db, token, deviceId, deviceLabel) {
  const cleanTok = String(token || '').trim();
  const cleanDev = String(deviceId || '').trim().slice(0, 120);
  const cleanLbl = String(deviceLabel || '').trim().slice(0, 120);
  if (!cleanTok) return { error: 'كود الربط غير صالح' };
  if (!cleanDev) return { error: 'تعذّر التعرف على الموبايل' };
  const row = db.prepare("SELECT token, created_at FROM app_sessions WHERE token = ? AND kind = 'owner_pair'").get(cleanTok);
  if (!row) return { error: 'الكود مش صالح — اعمل كود جديد من الإعدادات في المحل' };
  if (pairAgeMs(row) > PAIR_TTL_MS) {
    db.prepare("DELETE FROM app_sessions WHERE token = ? AND kind = 'owner_pair'").run(cleanTok);
    return { error: 'الكود انتهت صلاحيته — اعمل كود جديد من الإعدادات في المحل' };
  }
  // الكود بيتحرق أول ما يتستخدم.
  db.prepare("DELETE FROM app_sessions WHERE token = ? AND kind = 'owner_pair'").run(cleanTok);
  const session = crypto.randomBytes(24).toString('hex');
  db.prepare("INSERT INTO app_sessions (token, kind, device_id, last_seen) VALUES (?, 'owner', ?, datetime('now'))")
    .run(session, cleanDev);
  // موبايل جديد بياخد مكان القديم: نفس فكرة واتساب.
  db.prepare("DELETE FROM app_sessions WHERE kind = 'owner' AND token != ?").run(session);
  db.prepare(`INSERT INTO owner_app (id, device_id, device_label, paired_at, last_seen)
      VALUES (1, ?, ?, datetime('now'), datetime('now'))
      ON CONFLICT(id) DO UPDATE SET device_id = excluded.device_id, device_label = excluded.device_label,
        paired_at = excluded.paired_at, last_seen = excluded.last_seen`)
    .run(cleanDev, cleanLbl || 'موبايل صاحب المحل');
  return { token: session, deviceLabel: cleanLbl || 'موبايل صاحب المحل' };
}

// بيتنفذ على كل طلب: توكن صاحب المحل بس، ومربوط بالموبايل اللي اتربط.
function ownerFromToken(db, token, deviceId) {
  const cleanTok = String(token || '').trim();
  if (!cleanTok) return null;
  const row = db.prepare("SELECT token, device_id FROM app_sessions WHERE token = ? AND kind = 'owner'").get(cleanTok);
  if (!row) return null;
  const app = db.prepare('SELECT device_id, device_label FROM owner_app WHERE id = 1').get();
  if (!app || !app.device_id) return null;
  const cleanDev = String(deviceId || '').trim();
  if (cleanDev && app.device_id !== cleanDev) return null;
  db.prepare("UPDATE app_sessions SET last_seen = datetime('now') WHERE token = ?").run(cleanTok);
  db.prepare("UPDATE owner_app SET last_seen = datetime('now') WHERE id = 1").run();
  return { name: 'صاحب المحل', deviceLabel: app.device_label || '' };
}

function ownerStatus(db) {
  const app = db.prepare('SELECT device_id, device_label, paired_at, last_seen FROM owner_app WHERE id = 1').get();
  const sessions = db.prepare("SELECT COUNT(*) AS n FROM app_sessions WHERE kind = 'owner'").get().n;
  return {
    paired: !!(app && app.device_id && sessions > 0),
    deviceLabel: (app && app.device_label) || '',
    pairedAt: (app && app.paired_at) || null,
    lastSeen: (app && app.last_seen) || null
  };
}

function unpair(db) {
  db.prepare("DELETE FROM app_sessions WHERE kind = 'owner' OR kind = 'owner_pair'").run();
  db.prepare('UPDATE owner_app SET device_id = NULL, device_label = NULL, paired_at = NULL WHERE id = 1').run();
  return { paired: false };
}

// ─── أدوات ────────────────────────────────────────────────────────────────
// نفس حساب اليوم التجاري اللي البرنامج بيستخدمه (قلب اليوم من الإعدادات).
function businessDate(db, d = new Date()) {
  const offset = d.getTimezoneOffset() * 60000;
  const localD = new Date(d.getTime() - offset);
  try {
    const row = db.prepare('SELECT day_cutoff_hour FROM company_settings WHERE id = 1').get();
    const cutoff = row && row.day_cutoff_hour ? parseInt(row.day_cutoff_hour, 10) : 0;
    if (cutoff > 0 && localD.getUTCHours() < cutoff) localD.setUTCDate(localD.getUTCDate() - 1);
  } catch (e) {}
  return localD.toISOString().split('T')[0];
}

function num(v) { const n = Number(v); return Number.isFinite(n) ? n : 0; }
// أعمدة الوقت في السيستم متخزنة UTC (datetime('now'))، والتطبيق بيعرض بتوقيت
// الموبايل: بنبعتهم ISO بـ Z عشان الجافاسكريبت يحولهم لوقت القاهرة صح.
function utcIso(v) {
  const s = String(v || '').trim();
  if (!s) return null;
  if (/Z$|[+-]\d\d:?\d\d$/.test(s)) return s;
  return s.replace(' ', 'T') + 'Z';
}
function today(db) { return businessDate(db); }
function monthStart(db) { return today(db).slice(0, 8) + '01'; }
function nowLocal() {
  const d = new Date();
  const off = d.getTimezoneOffset() * 60000;
  return new Date(d.getTime() - off).toISOString().slice(0, 16).replace('T', ' ');
}

function normPhone(v) {
  return String(v || '')
    .replace(/[٠-٩]/g, (d) => '0123456789'['٠١٢٣٤٥٦٧٨٩'.indexOf(d)])
    .replace(/[۰-۹]/g, (d) => '0123456789'['۰۱۲۳۴۵۶۷۸۹'.indexOf(d)])
    .replace(/[^\d]/g, '');
}

// ─── الرئيسية ─────────────────────────────────────────────────────────────
function home(db) {
  const date = today(db);
  // الفاتورة المعلقة (اللي الصنايعي عملها من موبايله ولسه ما اتسعرتش) مش بيعة:
  // بتتحسب في «محتاج انتباهك» بس، مش في مبيعات النهاردة.
  const sales = db.prepare(`SELECT COALESCE(SUM(net_total),0) AS total, COUNT(*) AS cnt,
      COALESCE(SUM(amount_paid),0) AS paid, COALESCE(SUM(remaining),0) AS remaining
    FROM invoices WHERE invoice_date = ? AND COALESCE(is_returned,0) = 0 AND COALESCE(is_held,0) = 0`).get(date);
  const treasuryToday = (type) => num(db.prepare(`SELECT COALESCE(SUM(CASE WHEN type = 'إيراد' THEN amount ELSE -amount END),0) AS net
      FROM treasury WHERE date = ? AND treasury_type = ?`).get(date, type).net);
  const balance = (type) => num((db.prepare('SELECT balance_after FROM treasury WHERE treasury_type = ? ORDER BY id DESC LIMIT 1').get(type) || {}).balance_after);
  const expenses = num(db.prepare('SELECT COALESCE(SUM(amount),0) AS t FROM expenses WHERE date = ?').get(date).t);
  const advances = num(db.prepare('SELECT COALESCE(SUM(amount),0) AS t FROM advances WHERE date = ?').get(date).t);
  const returns = num(db.prepare('SELECT COALESCE(SUM(total_returned),0) AS t FROM returns WHERE return_date = ?').get(date).t);
  const revenues = (() => { try { return num(db.prepare('SELECT COALESCE(SUM(amount),0) AS t FROM revenues WHERE date = ?').get(date).t); } catch (e) { return 0; } })();

  const orders = db.prepare(`SELECT
      SUM(CASE WHEN status IN ${RECEIVED_SQL} THEN 1 ELSE 0 END) AS received,
      SUM(CASE WHEN status NOT IN ${FINISHED_SQL} AND status NOT IN ${RECEIVED_SQL} AND status NOT IN ${WAITING_SQL} THEN 1 ELSE 0 END) AS working,
      SUM(CASE WHEN status IN ${WAITING_SQL} THEN 1 ELSE 0 END) AS waiting,
      SUM(CASE WHEN COALESCE(express_percent,0) > 0 THEN 1 ELSE 0 END) AS express
    FROM invoices WHERE status NOT IN ${FINISHED_SQL} AND COALESCE(is_held,0) = 0`).get();
  const overdue = num(db.prepare(`SELECT COUNT(*) AS n FROM invoices
    WHERE status NOT IN ${FINISHED_SQL} AND COALESCE(is_held,0) = 0
      AND TRIM(COALESCE(pickup_at,'')) != '' AND REPLACE(pickup_at,'T',' ') < ?`).get(nowLocal()).n);
  const pendingPricing = num(db.prepare('SELECT COUNT(*) AS n FROM invoices WHERE COALESCE(needs_pricing,0) = 1 AND COALESCE(is_held,0) = 1').get().n);
  const tailorsWorking = num(db.prepare(`SELECT COUNT(DISTINCT tailor_id) AS n FROM invoices
    WHERE status NOT IN ${FINISHED_SQL} AND COALESCE(is_held,0) = 0 AND tailor_id IS NOT NULL`).get().n);
  const customers = num(db.prepare('SELECT COUNT(*) AS n FROM customers').get().n);
  const newCustomers = num(db.prepare("SELECT COUNT(*) AS n FROM customers WHERE date(datetime(created_at,'localtime')) = ?").get(date).n);
  const unpaid = num(db.prepare('SELECT COALESCE(SUM(remaining),0) AS t FROM invoices WHERE COALESCE(remaining,0) > 0 AND COALESCE(is_returned,0) = 0').get().t);
  const unreadChats = num(db.prepare(`SELECT COUNT(*) AS n FROM app_chat x WHERE x.from_shop = 0 AND x.id > COALESCE(
      (SELECT MAX(y.id) FROM app_chat y WHERE y.customer_id = x.customer_id AND y.from_shop = 1
         AND y.body NOT LIKE 'طلبك رقم%'), 0)`).get().n);
  const shift = db.prepare(`SELECT s.id, s.start_time, s.opening_cash, e.name AS employee_name
    FROM shifts s LEFT JOIN employees e ON e.id = s.employee_id
    WHERE COALESCE(s.status,'مفتوح') = 'مفتوح' ORDER BY s.id DESC LIMIT 1`).get() || null;

  return {
    date,
    shop: shopName(db),
    sales: { total: num(sales.total), count: num(sales.cnt), paid: num(sales.paid), remaining: num(sales.remaining) },
    treasury: {
      drawer: { today: treasuryToday('الخزينة'), balance: balance('الخزينة') },
      vodafone: { today: treasuryToday('فودافون كاش'), balance: balance('فودافون كاش') },
      instapay: { today: treasuryToday('إنستا باي'), balance: balance('إنستا باي') }
    },
    expenses, advances, returns, revenues,
    orders: {
      received: num(orders.received), working: num(orders.working), waiting: num(orders.waiting),
      express: num(orders.express), overdue, active: num(orders.received) + num(orders.working) + num(orders.waiting)
    },
    tailorsWorking, customers: { total: customers, newToday: newCustomers }, unpaid,
    unreadChats, pendingPricing,
    shift: shift ? { open: true, employee: shift.employee_name || '', start: shift.start_time || '', openingCash: num(shift.opening_cash) } : { open: false }
  };
}

function shopName(db) {
  try {
    const s = db.prepare('SELECT company_name FROM company_settings WHERE id = 1').get();
    return (s && s.company_name) || 'الترزي';
  } catch (e) { return 'الترزي'; }
}

// ─── الشغل ────────────────────────────────────────────────────────────────
function orders(db, opts = {}) {
  const status = String(opts.status || 'active');
  const tailorId = Number(opts.tailor_id) || 0;
  const q = String(opts.q || '').trim();
  const date = today(db);
  let where = `i.status NOT IN ${FINISHED_SQL} AND COALESCE(i.is_held,0) = 0`;
  if (status === 'received') where += ` AND i.status IN ${RECEIVED_SQL}`;
  else if (status === 'working') where += ` AND i.status NOT IN ${RECEIVED_SQL} AND i.status NOT IN ${WAITING_SQL}`;
  else if (status === 'waiting') where += ` AND i.status IN ${WAITING_SQL}`;
  else if (status === 'overdue') where += ` AND TRIM(COALESCE(i.pickup_at,'')) != '' AND REPLACE(i.pickup_at,'T',' ') < '${nowLocal()}'`;
  else if (status === 'express') where += ' AND COALESCE(i.express_percent,0) > 0';
  else if (status === 'done') where = `i.status IN ${FINISHED_SQL} AND COALESCE(i.is_held,0) = 0
    AND (CASE WHEN i.delivered_at IS NULL THEN i.invoice_date ELSE date(datetime(i.delivered_at,'localtime')) END) = '${date}'`;
  const params = [];
  if (tailorId) { where += ' AND i.tailor_id = ?'; params.push(tailorId); }
  if (q) {
    where += ' AND (i.invoice_number LIKE ? OR c.name LIKE ? OR c.phone LIKE ?)';
    const like = '%' + q + '%';
    // رقم موبايل بالأرقام العربية لازم يطابق المحفوظ
    params.push(like, like, '%' + (normPhone(q) || q) + '%');
  }
  const rows = db.prepare(`SELECT i.id, i.invoice_number, i.invoice_date, i.status, i.pickup_at,
      COALESCE(i.express_percent,0) AS express_percent, i.net_total, i.remaining, i.amount_paid,
      i.work_started_at, i.ready_at, i.delivered_at, i.notes, i.created_at,
      COALESCE(i.needs_pricing,0) AS needs_pricing,
      c.name AS customer_name, c.phone AS customer_phone,
      e.name AS tailor_name, i.tailor_id
    FROM invoices i LEFT JOIN customers c ON c.id = i.customer_id
    LEFT JOIN employees e ON e.id = i.tailor_id
    WHERE ${where}
    ORDER BY CASE WHEN COALESCE(i.express_percent,0) > 0 THEN 0 ELSE 1 END,
      CASE WHEN TRIM(COALESCE(i.pickup_at,'')) = '' THEN 1 ELSE 0 END,
      REPLACE(i.pickup_at,'T',' ') ASC, i.id DESC
    LIMIT 80`).all(...params);
  const items = db.prepare('SELECT service_name, quantity FROM invoice_items WHERE invoice_id = ?');
  const now = nowLocal();
  return rows.map((r) => ({
    ...r,
    work_started_at: utcIso(r.work_started_at),
    ready_at: utcIso(r.ready_at),
    delivered_at: utcIso(r.delivered_at),
    created_at: utcIso(r.created_at),
    items: items.all(r.id),
    is_express: num(r.express_percent) > 0,
    is_overdue: !!(r.pickup_at && String(r.pickup_at).replace('T', ' ') < now)
  }));
}

// ─── الصنايعية ────────────────────────────────────────────────────────────
function tailors(db) {
  const date = today(db);
  const month = monthStart(db);
  const rows = db.prepare(`SELECT e.id, e.name, e.job_title, e.is_active,
      COALESCE(e.app_access,0) AS app_access, e.app_last_login
    FROM employees e
    WHERE e.is_active != 0 AND (
      COALESCE(e.app_access,0) = 1
      OR e.job_title LIKE '%ترزي%' OR e.job_title LIKE '%خياط%'
      OR e.id IN (SELECT DISTINCT tailor_id FROM invoices WHERE tailor_id IS NOT NULL)
    ) ORDER BY e.name`).all();
  const st = {
    active: db.prepare(`SELECT COUNT(*) AS n FROM invoices WHERE tailor_id = ? AND status NOT IN ${FINISHED_SQL} AND status NOT IN ${WAITING_SQL} AND COALESCE(is_held,0) = 0`),
    waiting: db.prepare(`SELECT COUNT(*) AS n FROM invoices WHERE tailor_id = ? AND status IN ${WAITING_SQL} AND COALESCE(is_held,0) = 0`),
    doneToday: db.prepare(`SELECT COUNT(*) AS n FROM invoices WHERE tailor_id = ? AND status IN ${FINISHED_SQL} AND COALESCE(is_returned,0) = 0
      AND (CASE WHEN delivered_at IS NULL THEN invoice_date ELSE date(datetime(delivered_at,'localtime')) END) = ?`),
    express: db.prepare(`SELECT COUNT(*) AS n FROM invoices WHERE tailor_id = ? AND status NOT IN ${FINISHED_SQL} AND COALESCE(express_percent,0) > 0 AND COALESCE(is_held,0) = 0`),
    overdue: db.prepare(`SELECT COUNT(*) AS n FROM invoices WHERE tailor_id = ? AND status NOT IN ${FINISHED_SQL} AND COALESCE(is_held,0) = 0 AND TRIM(COALESCE(pickup_at,'')) != '' AND REPLACE(pickup_at,'T',' ') < ?`),
    month: db.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(net_total),0) AS value FROM invoices
      WHERE tailor_id = ? AND invoice_date >= ? AND COALESCE(is_returned,0) = 0 AND COALESCE(is_held,0) = 0`),
    avgHours: db.prepare(`SELECT AVG((julianday(ready_at) - julianday(work_started_at)) * 24) AS h FROM invoices WHERE tailor_id = ? AND work_started_at IS NOT NULL AND ready_at IS NOT NULL AND invoice_date >= date(?, '-30 days')`),
    last: db.prepare(`SELECT datetime(MAX(COALESCE(delivered_at, ready_at, work_started_at, created_at)), 'localtime') AS t FROM invoices WHERE tailor_id = ?`)
  };
  const now = nowLocal();
  return rows.map((e) => {
    const m = st.month.get(e.id, month);
    return {
      id: e.id, name: e.name, job_title: e.job_title || '', app: !!e.app_access,
      active: num(st.active.get(e.id).n), waiting: num(st.waiting.get(e.id).n),
      doneToday: num(st.doneToday.get(e.id, date).n), express: num(st.express.get(e.id).n),
      overdue: num(st.overdue.get(e.id, now).n),
      monthCount: num(m.n), monthValue: num(m.value),
      avgHours: (() => { const h = st.avgHours.get(e.id, date).h; return h == null ? null : Math.round(num(h) * 10) / 10; })(),
      lastActivity: (st.last.get(e.id) || {}).t || null
    };
  });
}

// ─── الفواتير ─────────────────────────────────────────────────────────────
function invoices(db, opts = {}) {
  const to = String(opts.to || today(db)).slice(0, 10);
  const from = String(opts.from || to).slice(0, 10);
  const q = String(opts.q || '').trim();
  let where = 'i.invoice_date >= ? AND i.invoice_date <= ?';
  const params = [from, to];
  if (q) {
    where += ' AND (i.invoice_number LIKE ? OR c.name LIKE ? OR c.phone LIKE ?)';
    const like = '%' + q + '%';
    params.push(like, like, '%' + (normPhone(q) || q) + '%');
  }
  const totals = db.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(i.net_total),0) AS net,
      COALESCE(SUM(i.amount_paid),0) AS paid, COALESCE(SUM(i.remaining),0) AS remaining
    FROM invoices i LEFT JOIN customers c ON c.id = i.customer_id WHERE ${where}`).get(...params);
  const rows = db.prepare(`SELECT i.id, i.invoice_number, i.invoice_date, i.status, i.payment_method,
      i.net_total, i.amount_paid, i.remaining, COALESCE(i.is_returned,0) AS is_returned,
      COALESCE(i.express_percent,0) AS express_percent, i.tailor_id,
      c.name AS customer_name, c.phone AS customer_phone, e.name AS tailor_name
    FROM invoices i LEFT JOIN customers c ON c.id = i.customer_id
    LEFT JOIN employees e ON e.id = i.tailor_id
    WHERE ${where} ORDER BY i.invoice_date DESC, i.id DESC LIMIT 100`).all(...params);
  return { from, to, totals: { count: num(totals.n), net: num(totals.net), paid: num(totals.paid), remaining: num(totals.remaining) }, rows };
}

function invoiceDetail(db, id) {
  const inv = db.prepare(`SELECT i.*, c.name AS customer_name, c.phone AS customer_phone,
      e.name AS tailor_name, u.name AS cashier_name
    FROM invoices i LEFT JOIN customers c ON c.id = i.customer_id
    LEFT JOIN employees e ON e.id = i.tailor_id
    LEFT JOIN employees u ON u.id = i.employee_id WHERE i.id = ?`).get(Number(id));
  if (!inv) return null;
  const items = db.prepare('SELECT service_name, category_name, quantity, sell_price, total FROM invoice_items WHERE invoice_id = ?').all(inv.id);
  const payments = db.prepare(`SELECT type, description, amount, date, time, treasury_type FROM treasury
    WHERE description LIKE ? ORDER BY id DESC LIMIT 20`).all('%' + inv.invoice_number + '%');
  return { invoice: inv, items, payments };
}

// ─── العملاء ──────────────────────────────────────────────────────────────
function customers(db, opts = {}) {
  const q = String(opts.q || '').trim();
  const where = q ? 'WHERE c.name LIKE ? OR c.phone LIKE ? OR CAST(c.id AS TEXT) = ?' : '';
  const params = q ? ['%' + q + '%', '%' + (normPhone(q) || q) + '%', normPhone(q) || q] : [];
  const rows = db.prepare(`SELECT c.id, c.name, c.phone, COALESCE(c.current_balance,0) AS balance,
      COALESCE(c.points_balance,0) AS points,
      (SELECT COUNT(*) FROM invoices i WHERE i.customer_id = c.id) AS orders,
      (SELECT MAX(i.invoice_date) FROM invoices i WHERE i.customer_id = c.id) AS last_order
    FROM customers c ${where} ORDER BY COALESCE(c.current_balance,0) DESC, c.id DESC LIMIT 60`).all(...params);
  const totals = db.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(current_balance),0) AS balance FROM customers c ${where}`).get(...params);
  return { count: num(totals.n), balance: num(totals.balance), rows };
}

function customerDetail(db, id) {
  const c = db.prepare('SELECT id, name, phone, address, current_balance, points_balance, loyalty_use_count FROM customers WHERE id = ?').get(Number(id));
  if (!c) return null;
  const orders = db.prepare(`SELECT i.id, i.invoice_number, i.invoice_date, i.status, i.net_total, i.remaining, e.name AS tailor_name
    FROM invoices i LEFT JOIN employees e ON e.id = i.tailor_id WHERE i.customer_id = ? ORDER BY i.id DESC LIMIT 20`).all(c.id);
  return { customer: c, orders };
}

// ─── الفلوس ───────────────────────────────────────────────────────────────
function money(db, opts = {}) {
  const date = String(opts.date || today(db)).slice(0, 10);
  const perType = (type) => {
    const t = db.prepare(`SELECT COALESCE(SUM(CASE WHEN type = 'إيراد' THEN amount ELSE 0 END),0) AS in_sum,
        COALESCE(SUM(CASE WHEN type != 'إيراد' THEN amount ELSE 0 END),0) AS out_sum
      FROM treasury WHERE date = ? AND treasury_type = ?`).get(date, type);
    const bal = db.prepare('SELECT balance_after FROM treasury WHERE treasury_type = ? ORDER BY id DESC LIMIT 1').get(type);
    return { in: num(t.in_sum), out: num(t.out_sum), net: num(t.in_sum) - num(t.out_sum), balance: num((bal || {}).balance_after) };
  };
  const expenses = db.prepare(`SELECT x.id, COALESCE(x.type_name, t.name, 'مصروف') AS type_name, x.description, x.amount,
      x.payment_source, x.time, e.name AS employee_name
    FROM expenses x LEFT JOIN expense_types t ON t.id = x.type_id LEFT JOIN employees e ON e.id = x.employee_id
    WHERE x.date = ? ORDER BY x.id DESC`).all(date);
  const advances = db.prepare(`SELECT a.id, a.amount, a.notes, e.name AS employee_name FROM advances a
    LEFT JOIN employees e ON e.id = a.employee_id WHERE a.date = ? ORDER BY a.id DESC`).all(date);
  const movements = db.prepare(`SELECT type, description, amount, treasury_type, time FROM treasury WHERE date = ? ORDER BY id DESC LIMIT 60`).all(date);
  const returns = db.prepare(`SELECT r.id, r.total_returned, r.notes, i.invoice_number, c.name AS customer_name
    FROM returns r LEFT JOIN invoices i ON i.id = r.original_invoice_id LEFT JOIN customers c ON c.id = i.customer_id
    WHERE r.return_date = ? ORDER BY r.id DESC`).all(date);
  const salaries = db.prepare(`SELECT COALESCE(SUM(net_salary),0) AS t FROM salary_payments WHERE substr(paid_date,1,7) = ?`).get(date.slice(0, 7));
  const unpaid = db.prepare(`SELECT COALESCE(SUM(remaining),0) AS t, COUNT(*) AS n FROM invoices
    WHERE COALESCE(remaining,0) > 0 AND COALESCE(is_returned,0) = 0`).get();
  const shift = db.prepare(`SELECT s.id, s.start_time, s.opening_cash, s.total_sales, s.total_expenses, s.invoice_count, e.name AS employee_name
    FROM shifts s LEFT JOIN employees e ON e.id = s.employee_id
    WHERE COALESCE(s.status,'مفتوح') = 'مفتوح' ORDER BY s.id DESC LIMIT 1`).get() || null;
  return {
    date,
    drawer: perType('الخزينة'), vodafone: perType('فودافون كاش'), instapay: perType('إنستا باي'),
    expenses: { total: expenses.reduce((s, x) => s + num(x.amount), 0), rows: expenses },
    advances: { total: advances.reduce((s, x) => s + num(x.amount), 0), rows: advances },
    movements, returns,
    salariesMonth: num(salaries.t),
    unpaid: { total: num(unpaid.t), invoices: num(unpaid.n) },
    shift: shift ? { open: true, employee: shift.employee_name || '', start: shift.start_time || '', openingCash: num(shift.opening_cash), sales: num(shift.total_sales), expenses: num(shift.total_expenses), invoices: num(shift.invoice_count) } : { open: false }
  };
}

// ─── محتاج انتباهك ────────────────────────────────────────────────────────
function activity(db) {
  const pendingPricing = db.prepare(`SELECT i.id, i.invoice_number, i.created_at, i.pickup_at,
      COALESCE(i.express_percent,0) AS express_percent, c.name AS customer_name, e.name AS tailor_name,
      (SELECT COUNT(*) FROM invoice_items x WHERE x.invoice_id = i.id) AS items_count
    FROM invoices i LEFT JOIN customers c ON c.id = i.customer_id LEFT JOIN employees e ON e.id = i.tailor_id
    WHERE COALESCE(i.needs_pricing,0) = 1 AND COALESCE(i.is_held,0) = 1
    ORDER BY i.id DESC LIMIT 30`).all();
  const chats = db.prepare(`SELECT c.id AS customer_id, c.name, c.phone, COUNT(*) AS unread,
      MAX(x.created_at) AS last_at,
      (SELECT y.body FROM app_chat y WHERE y.customer_id = c.id ORDER BY y.id DESC LIMIT 1) AS last_body
    FROM app_chat x JOIN customers c ON c.id = x.customer_id
    WHERE x.from_shop = 0 AND x.id > COALESCE((SELECT MAX(z.id) FROM app_chat z
        WHERE z.customer_id = x.customer_id AND z.from_shop = 1 AND z.body NOT LIKE 'طلبك رقم%'), 0)
    GROUP BY c.id ORDER BY last_at DESC LIMIT 30`).all();
  const overdue = db.prepare(`SELECT i.id, i.invoice_number, i.pickup_at, i.status, c.name AS customer_name, e.name AS tailor_name
    FROM invoices i LEFT JOIN customers c ON c.id = i.customer_id LEFT JOIN employees e ON e.id = i.tailor_id
    WHERE i.status NOT IN ${FINISHED_SQL} AND COALESCE(i.is_held,0) = 0
      AND TRIM(COALESCE(i.pickup_at,'')) != '' AND REPLACE(i.pickup_at,'T',' ') < ?
    ORDER BY REPLACE(i.pickup_at,'T',' ') ASC LIMIT 30`).all(nowLocal());
  const express = db.prepare(`SELECT i.id, i.invoice_number, i.pickup_at, i.status, COALESCE(i.express_percent,0) AS express_percent,
      c.name AS customer_name, e.name AS tailor_name
    FROM invoices i LEFT JOIN customers c ON c.id = i.customer_id LEFT JOIN employees e ON e.id = i.tailor_id
    WHERE i.status NOT IN ${FINISHED_SQL} AND COALESCE(i.express_percent,0) > 0 AND COALESCE(i.is_held,0) = 0
    ORDER BY i.id DESC LIMIT 30`).all();
  return { pendingPricing, chats, overdue, express };
}

module.exports = {
  migrate, createPairToken, claimPairToken, ownerFromToken, ownerStatus, unpair,
  businessDate, home, orders, tailors, invoices, invoiceDetail, customers, customerDetail, money, activity, shopName
};
