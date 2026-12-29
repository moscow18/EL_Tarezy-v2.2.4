// V15 cloud mirror — the shop PC worker.
// Local SQLite stays the source of truth. This pushes the customer-facing slice to
// Supabase and pulls back what only the cloud knows (signups, chat, read flags).
//
// No service_role key here: the shop authenticates with its own sync token through
// shop_push / shop_pull, and those two functions are the only cloud entry points.

const https = require('https');
const crypto = require('crypto');

const TABLE_ORDER = ['customers', 'invoices', 'invoice_items', 'customer_notifications',
  'app_chat', 'loyalty_settings', 'loyalty_tiers', 'shop_tailors',
  'treasury', 'expenses', 'advances', 'salary_payments', 'returns', 'shifts'];
// اسم الجدول المحلي → الجدول السحابي
const TABLE_MAP = {
  employees: 'shop_tailors',
  treasury: 'shop_money', expenses: 'shop_money', advances: 'shop_money',
  salary_payments: 'shop_money', returns: 'shop_money', shifts: 'shop_shifts'
};
const BATCH = 200;
const BACKOFF_MS = [5000, 15000, 60000, 300000, 900000];
// Usage guards. Every call below is one HTTP round trip to Supabase, and the
// project's usage is billed on them, so a quiet shop must not cost the same as
// a busy one.
const IDLE_AFTER_TICKS = 3;      // quiet ticks before the slow poll kicks in
const IDLE_MS = 45000;           // slow poll interval (was a flat 20 s)
const AUX_MS = 60000;            // pending payments / express lists / settings
const PAY_RESEND_MS = 600000;    // re-send unchanged payment details every 10 min
// One connection reused instead of a fresh TLS handshake per call.
const AGENT = new https.Agent({ keepAlive: true, maxSockets: 4, keepAliveMsecs: 30000 });

function newId() {
  return crypto.randomUUID();
}

function digits(value) {
  const d = String(value == null ? '' : value).replace(/[^0-9]/g, '');
  return d || null;
}

// The same number can reach us as +201001234567, 00201001234567, 1001234567 or
// 01001234567. The cloud folds all of them into 01XXXXXXXXX before matching a
// signup to a customer row, so the local match has to fold them the same way or
// the app account and the shop row would land on two different local customers.
function normEg(value) {
  let d = digits(value);
  if (!d) return null;
  if (d.indexOf('0020') === 0 && d.length >= 13) d = '0' + d.slice(4);
  else if (d.indexOf('20') === 0 && d.length === 12) d = '0' + d.slice(2);
  else if (d.length === 10 && d.charAt(0) === '1') d = '0' + d;
  return d;
}

// Local timestamps are 'YYYY-MM-DD HH:MM:SS' in shop time. The cloud wants ISO.
function toIso(value) {
  if (!value) return null;
  const s = String(value).trim();
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s + 'T00:00:00';
  if (s.includes('T')) return s;
  return s.replace(' ', 'T');
}

// ميعاد الاستلام في المحل متخزن ساعة حيطة (YYYY-MM-DDTHH:MM) من غير منطقة
// زمنية. السحابة بتخزنه لحظة مطلقة، فلازم نلزق فيه فرق التوقيت بتاع المحل
// في اليوم ده نفسه (مصر عندها توقيت صيفي، فالفرق مش ثابت طول السنة).
function shopOffset(dateStr) {
  const d = new Date(String(dateStr || '').replace(' ', 'T'));
  if (isNaN(d.getTime())) return null;
  const mins = -d.getTimezoneOffset();
  const sign = mins >= 0 ? '+' : '-';
  const abs = Math.abs(mins);
  return sign + String(Math.floor(abs / 60)).padStart(2, '0') + ':' + String(abs % 60).padStart(2, '0');
}
function toInstant(value) {
  if (!value) return null;
  const s = String(value).trim();
  if (!s) return null;
  if (/[zZ]$|[+-]\d\d:?\d\d$/.test(s)) return s;
  const off = shopOffset(s);
  const iso = s.includes('T') ? s : s.replace(' ', 'T');
  return off ? iso + off : iso;
}

function toDate(value) {
  const iso = toIso(value);
  return iso ? iso.slice(0, 10) : null;
}

class CloudSync {
  constructor(db, options = {}) {
    this.db = db;
    this.log = options.logger || console;
    this.intervalMs = options.intervalMs || 20000;
    this.sendWhatsApp = options.sendWhatsApp || null;
    this.onChat = options.onChat || null;
    this.timer = null;
    this.busy = false;
    this.backoffIndex = 0;
    this.nextAttemptAt = 0;
    this.lastStatus = null;
    // Usage guards: what the last successful pass already sent, and how long the
    // shop has been quiet.
    this.idleTicks = 0;
    this.nextIdleAt = 0;
    this.lastAuxAt = 0;
    this.forceAux = false;
    this.lastPaySig = null;
    this.lastPayAtMs = 0;
    this.lastLadder = {};
    // Older copies of the database have nowhere to record when a push actually
    // landed, or why the payment details did not. The settings screen reads
    // these to show silence instead of a healthy-looking "connected".
    try {
      const have = db.prepare('PRAGMA table_info(sync_state)').all().map(c => c.name);
      for (const [col, type] of [['last_push_at', 'TEXT'], ['last_pay_at', 'TEXT'], ['last_pay_error', 'TEXT']]) {
        if (!have.includes(col)) db.exec('ALTER TABLE sync_state ADD COLUMN ' + col + ' ' + type);
      }
    } catch (e) {}
  }

  // ── config ────────────────────────────────────────────────────────────────

  config() {
    const out = {};
    try {
      for (const row of this.db.prepare('SELECT key, value FROM sync_config').all()) {
        out[row.key] = row.value;
      }
    } catch (e) { /* table missing on a very old copy */ }
    return out;
  }

  setConfig(patch) {
    const up = this.db.prepare(
      'INSERT INTO sync_config (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
    );
    const tx = this.db.transaction(() => {
      for (const [k, v] of Object.entries(patch)) up.run(k, v == null ? '' : String(v));
    });
    tx();
    this.backoffIndex = 0;
    this.nextAttemptAt = 0;
  }

  isEnabled() {
    const c = this.config();
    return String(c.enabled || '') === '1'
      && !!c.cloud_url && !!c.anon_key && !!c.shop_id && !!c.sync_token;
  }

  state() {
    return this.db.prepare('SELECT * FROM sync_state WHERE id = 1').get() || {};
  }

  status() {
    const s = this.state();
    let queued = 0;
    try {
      queued = this.db.prepare('SELECT COUNT(*) AS n FROM sync_queue').get().n;
    } catch (e) { /* ignore */ }
    const cfg = this.config();
    return {
      enabled: this.isEnabled(),
      configured: !!(cfg.cloud_url && cfg.anon_key && cfg.shop_id && cfg.sync_token),
      shopId: cfg.shop_id || null,
      cloudUrl: cfg.cloud_url || null,
      queued,
      lastSyncAt: s.last_sync_at || null,
      lastPushAt: s.last_push_at || null,
      lastPayAt: s.last_pay_at || null,
      lastPayError: s.last_pay_error || null,
      lastError: s.last_error || null,
      lastPullCursor: s.last_pull_cursor || 0,
      lastPushSeq: s.last_push_seq || 0,
      backfillDone: !!s.backfill_done,
      busy: this.busy
    };
  }

  // ── http ──────────────────────────────────────────────────────────────────

  call(fn, body) {
    const cfg = this.config();
    const url = new URL(`${String(cfg.cloud_url).replace(/\/+$/, '')}/rest/v1/rpc/${fn}`);
    const payload = JSON.stringify(body || {});
    return new Promise((resolve, reject) => {
      const req = https.request({
        hostname: url.hostname,
        port: url.port || 443,
        path: url.pathname + url.search,
        method: 'POST',
        agent: AGENT,
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
          apikey: cfg.anon_key,
          Authorization: `Bearer ${cfg.anon_key}`
        },
        timeout: 30000
      }, (res) => {
        let data = '';
        res.on('data', (chunk) => { data += chunk; });
        res.on('end', () => {
          let parsed = null;
          try { parsed = data ? JSON.parse(data) : null; } catch (e) { parsed = { raw: data }; }
          if (res.statusCode >= 200 && res.statusCode < 300) return resolve(parsed);
          const msg = (parsed && (parsed.message || parsed.error)) || `HTTP ${res.statusCode}`;
          reject(new Error(msg));
        });
      });
      req.on('timeout', () => req.destroy(new Error('انتهت مهلة الاتصال بالسحابة')));
      req.on('error', reject);
      req.write(payload);
      req.end();
    });
  }

  // ── payload building ──────────────────────────────────────────────────────

  withSuppressedGuard(fn) {
    this.db.prepare('UPDATE sync_guard SET suppress = 1 WHERE id = 1').run();
    try {
      return fn();
    } finally {
      this.db.prepare('UPDATE sync_guard SET suppress = 0 WHERE id = 1').run();
    }
  }

  ensureCloudId(table, row) {
    if (!row) return null;
    if (!row.cloud_id) {
      const id = newId();
      this.db.prepare(`UPDATE ${table} SET cloud_id = ? WHERE id = ?`).run(id, row.id);
      row.cloud_id = id;
    }
    return row;
  }

  customerCloudId(customerId) {
    if (!customerId) return null;
    const row = this.db.prepare('SELECT id, cloud_id FROM customers WHERE id = ?').get(customerId);
    if (!row) return null;
    return this.ensureCloudId('customers', row).cloud_id;
  }

  payload(table, rowId) {
    const shopId = this.config().shop_id;
    if (!shopId) return null;

    if (table === 'customers') {
      const row = this.db.prepare(
        'SELECT id, name, phone, points_balance, current_balance, cloud_id FROM customers WHERE id = ?'
      ).get(rowId);
      if (!row) return null;
      const c = this.ensureCloudId('customers', row);
      return {
        id: c.cloud_id, shop_id: shopId, local_id: c.id, name: c.name || null,
        phone: c.phone || null, phone_norm: digits(c.phone),
        points_balance: c.points_balance || 0,
        // رصيد العميل (الآجل) — بيتقري في السحابة لصاحب المحل بس.
        balance: Number(c.current_balance || 0), is_deleted: false
      };
    }

    if (table === 'invoices') {
      const row = this.db.prepare(`
        SELECT i.*, e.name AS tailor_name
          FROM invoices i
          LEFT JOIN employees e ON e.id = i.tailor_id
         WHERE i.id = ?`).get(rowId);
      if (!row) return null;
      const inv = this.ensureCloudId('invoices', row);
      return {
        id: inv.cloud_id, shop_id: shopId, local_id: inv.id,
        invoice_number: inv.invoice_number || null,
        customer_id: this.customerCloudId(inv.customer_id),
        customer_local_id: inv.customer_id || null,
        tailor_name: inv.tailor_name || null,
        invoice_date: toDate(inv.invoice_date),
        status: inv.status || null,
        qr_token: inv.qr_token || null,
        work_at: toIso(inv.work_at),
        ready_at: toIso(inv.ready_at),
        delivered_at: toIso(inv.delivered_at),
        net_total: inv.net_total || 0,
        amount_paid: inv.amount_paid || 0,
        remaining: inv.remaining || 0,
        is_held: !!inv.is_held,
        needs_pricing: !!inv.needs_pricing,
        points_earned: inv.points_earned || 0,
        points_redeemed: inv.points_redeemed || 0,
        express_percent: Number(inv.express_percent || 0),
        // تطبيق صاحب المحل: التوصيل والميعاد والمرتجع ومين الصانيعي بالظبط
        pickup_at: toInstant(inv.pickup_at),
        created_at: toIso(inv.created_at),
        is_returned: !!inv.is_returned,
        tailor_local_id: inv.tailor_id || null,
        is_deleted: false
      };
    }

    if (table === 'invoice_items') {
      const row = this.db.prepare(
        'SELECT id, invoice_id, service_name, quantity, cloud_id FROM invoice_items WHERE id = ?'
      ).get(rowId);
      if (!row) return null;
      const it = this.ensureCloudId('invoice_items', row);
      const inv = this.db.prepare('SELECT id, cloud_id FROM invoices WHERE id = ?').get(it.invoice_id);
      if (!inv) return null;
      return {
        id: it.cloud_id, shop_id: shopId, invoice_id: this.ensureCloudId('invoices', inv).cloud_id,
        invoice_local_id: it.invoice_id,
        service_name: it.service_name || null, quantity: it.quantity || 1, position: it.id
      };
    }

    if (table === 'customer_notifications') {
      const row = this.db.prepare(
        'SELECT * FROM customer_notifications WHERE id = ?'
      ).get(rowId);
      if (!row) return null;
      const n = this.ensureCloudId('customer_notifications', row);
      // The invoice may already be in the cloud under an id this copy has not
      // adopted yet (restored backup, fresh copy of the same shop data). Send the
      // local invoice id too so the cloud can match the real row instead of
      // storing an id nothing points at.
      let invoiceCloudId = null;
      if (n.invoice_id) {
        const inv = this.db.prepare('SELECT id, cloud_id FROM invoices WHERE id = ?').get(n.invoice_id);
        if (inv) invoiceCloudId = this.ensureCloudId('invoices', inv).cloud_id;
      }
      return {
        id: n.cloud_id, shop_id: shopId, customer_id: this.customerCloudId(n.customer_id),
        customer_local_id: n.customer_id || null,
        invoice_id: invoiceCloudId, invoice_local_id: n.invoice_id || null,
        title: n.title || null, body: n.body || null,
        created_at: toIso(n.created_at)
      };
    }

    if (table === 'app_chat') {
      const row = this.db.prepare('SELECT * FROM app_chat WHERE id = ?').get(rowId);
      if (!row) return null;
      const m = this.ensureCloudId('app_chat', row);
      return {
        id: m.cloud_id, shop_id: shopId, customer_id: this.customerCloudId(m.customer_id),
        customer_local_id: m.customer_id || null,
        from_shop: !!m.from_shop, body: m.body || '', client_id: m.client_id || m.cloud_id,
        created_at: toIso(m.created_at),
        kind: m.kind || 'text', media_path: m.media_path || null,
        media_mime: m.media_mime || null, media_dur: m.media_dur || null
      };
    }

    if (table === 'shop_tailors') {
      // الاسم والنشاط بس — من غير تليفون ولا مرتب ولا أي فلوس.
      const row = this.db.prepare(
        'SELECT id, name, is_active, app_access, cloud_id FROM employees WHERE id = ?'
      ).get(rowId);
      if (!row) return null;
      const e = this.ensureCloudId('employees', row);
      return {
        id: e.cloud_id, shop_id: shopId, local_id: e.id, name: e.name || null,
        is_active: row.is_active !== 0, has_app: !!row.app_access, is_deleted: false
      };
    }

    // ── الفلوس: كل الحركات بتتحول لصف واحد في shop_money ──
    if (table === 'treasury') {
      const row = this.db.prepare('SELECT * FROM treasury WHERE id = ?').get(rowId);
      if (!row) return null;
      const t = this.ensureCloudId('treasury', row);
      return {
        id: t.cloud_id, shop_id: shopId, kind: 'treasury', local_id: Number(t.id),
        day: row.date || null, at: row.time || null, label: row.description || row.type || null,
        amount: Number(row.amount || 0), direction: row.type || null,
        treasury_type: row.treasury_type || 'الخزينة',
        balance_after: row.balance_after == null ? null : Number(row.balance_after)
      };
    }

    if (table === 'expenses') {
      const row = this.db.prepare(`SELECT x.*, e.name AS emp_name FROM expenses x
        LEFT JOIN employees e ON e.id = x.employee_id WHERE x.id = ?`).get(rowId);
      if (!row) return null;
      const t = this.ensureCloudId('expenses', row);
      return {
        id: t.cloud_id, shop_id: shopId, kind: 'expense', local_id: Number(t.id),
        day: row.date || null, at: row.time || null,
        label: row.type_name || null, sub: row.description || null,
        employee: row.emp_name || null, amount: Number(row.amount || 0),
        direction: 'مصروف', treasury_type: row.payment_source || 'الخزينة'
      };
    }

    if (table === 'advances') {
      const row = this.db.prepare(`SELECT a.*, e.name AS emp_name FROM advances a
        LEFT JOIN employees e ON e.id = a.employee_id WHERE a.id = ?`).get(rowId);
      if (!row) return null;
      const t = this.ensureCloudId('advances', row);
      return {
        id: t.cloud_id, shop_id: shopId, kind: 'advance', local_id: Number(t.id),
        day: row.date || null, label: row.notes || 'سلفة', employee: row.emp_name || null,
        amount: Number(row.amount || 0), direction: 'مصروف'
      };
    }

    if (table === 'salary_payments') {
      const row = this.db.prepare(`SELECT s.*, e.name AS emp_name FROM salary_payments s
        LEFT JOIN employees e ON e.id = s.employee_id WHERE s.id = ?`).get(rowId);
      if (!row) return null;
      const t = this.ensureCloudId('salary_payments', row);
      return {
        id: t.cloud_id, shop_id: shopId, kind: 'salary', local_id: Number(t.id),
        day: row.paid_date || null, label: row.month || null, employee: row.emp_name || null,
        amount: Number(row.net_salary || 0), direction: 'مصروف'
      };
    }

    if (table === 'returns') {
      const row = this.db.prepare(`SELECT r.*, i.invoice_number FROM returns r
        LEFT JOIN invoices i ON i.id = r.original_invoice_id WHERE r.id = ?`).get(rowId);
      if (!row) return null;
      const t = this.ensureCloudId('returns', row);
      return {
        id: t.cloud_id, shop_id: shopId, kind: 'return', local_id: Number(t.id),
        day: row.return_date || null, label: row.invoice_number || null, sub: row.notes || null,
        amount: Number(row.total_returned || 0), direction: 'مصروف'
      };
    }

    if (table === 'shifts') {
      const row = this.db.prepare(`SELECT s.*, e.name AS emp_name FROM shifts s
        LEFT JOIN employees e ON e.id = s.employee_id WHERE s.id = ?`).get(rowId);
      if (!row) return null;
      const t = this.ensureCloudId('shifts', row);
      return {
        id: t.cloud_id, shop_id: shopId, local_id: Number(t.id), employee: row.emp_name || null,
        // وقت بداية الوردية متخزن محلي في المحل (getLocalISOString)، فلازم
        // يتبعت لحظة بفرق توقيت المحل زي ميعاد الاستلام — من غير الفرق ده
        // التطبيق بيعرضه متأخر بساعتين (UTC مقابل القاهرة).
        started_at: toInstant(row.start_time), opening_cash: Number(row.opening_cash || 0),
        status: row.status || null, total_sales: Number(row.total_sales || 0),
        total_expenses: Number(row.total_expenses || 0), invoice_count: Number(row.invoice_count || 0),
        is_deleted: false
      };
    }

    if (table === 'loyalty_settings') {
      const row = this.db.prepare('SELECT * FROM loyalty_settings WHERE id = 1').get();
      if (!row) return null;
      return { shop_id: shopId, enabled: !!row.enabled, egp_per_point: row.egp_per_point || 10 };
    }

    if (table === 'loyalty_tiers') {
      const row = this.db.prepare('SELECT * FROM loyalty_tiers WHERE id = ?').get(rowId);
      if (!row) return null;
      return {
        shop_id: shopId, points_required: row.points_required,
        discount_percent: row.discount_percent
      };
    }

    return null;
  }

  // ── push ──────────────────────────────────────────────────────────────────

  // المسح من المحل (عميل أو فاتورة) بيتبعت لوحده: مفيش صف نقراه بعد المسح،
  // فالمعرّف السحابي اتحفظ وقت المسح في sync_deleted.
  async pushDeletes() {
    let rows = [];
    try {
      rows = this.db.prepare('SELECT id, table_name, local_id, cloud_id FROM sync_deleted ORDER BY id LIMIT 200').all();
    } catch (e) { return { deleted: 0 }; }
    const items = rows.filter((r) => r.cloud_id).map((r) => ({ table: r.table_name, id: r.cloud_id }));
    if (items.length) {
      const cfg = this.config();
      const res = await this.call('shop_delete_rows', {
        p_shop: cfg.shop_id, p_token: cfg.sync_token, p_items: items
      });
      if (res && res.error) throw new Error(res.error);
    }
    if (rows.length) {
      const ids = rows.map((r) => r.id);
      this.db.prepare(`DELETE FROM sync_deleted WHERE id IN (${ids.map(() => '?').join(',')})`).run(...ids);
    }
    return { deleted: items.length };
  }

  async push() {
    await this.pushDeletes();
    const rows = this.db.prepare(
      'SELECT seq, table_name, row_id FROM sync_queue ORDER BY seq LIMIT ?'
    ).all(BATCH);
    if (!rows.length) return { pushed: 0 };

    const maxSeq = rows[rows.length - 1].seq;

    // Latest state per row, plus the customers that invoices and items depend on,
    // so a batch can never reference a parent row the cloud has not seen yet.
    const wanted = new Map();
    for (const r of rows) wanted.set(`${r.table_name}:${r.row_id}`, r);

    for (const r of [...wanted.values()]) {
      if (r.table_name !== 'invoices' && r.table_name !== 'invoice_items') continue;
      let customerId = null;
      if (r.table_name === 'invoices') {
        const inv = this.db.prepare('SELECT customer_id FROM invoices WHERE id = ?').get(r.row_id);
        customerId = inv && inv.customer_id;
      } else {
        const item = this.db.prepare('SELECT invoice_id FROM invoice_items WHERE id = ?').get(r.row_id);
        if (item) {
          const inv = this.db.prepare('SELECT customer_id FROM invoices WHERE id = ?').get(item.invoice_id);
          customerId = inv && inv.customer_id;
          if (inv) wanted.set(`invoices:${item.invoice_id}`, { table_name: 'invoices', row_id: item.invoice_id });
        }
      }
      if (customerId) wanted.set(`customers:${customerId}`, { table_name: 'customers', row_id: customerId });
    }

    const batch = [];
    for (const table of TABLE_ORDER) {
      for (const r of wanted.values()) {
        if (r.table_name !== table) continue;
        let row = null;
        this.withSuppressedGuard(() => { row = this.payload(table, r.row_id); });
        if (row) batch.push({ table: TABLE_MAP[table] || table, row });
      }
    }

    if (!batch.length) {
      this.db.prepare('DELETE FROM sync_queue WHERE seq <= ?').run(maxSeq);
      return { pushed: 0 };
    }

    const cfg = this.config();
    const res = await this.call('shop_push', {
      p_shop: cfg.shop_id, p_token: cfg.sync_token, p_batch: batch, p_seq: maxSeq
    });
    if (res && res.error) throw new Error(res.error);

    // The cloud may already know a row under a different uuid (restored backup,
    // fresh copy of the same shop data). Adopt its id so the next push matches.
    if (Array.isArray(res.remap) && res.remap.length) {
      this.withSuppressedGuard(() => {
        const upd = { customers: this.db.prepare('UPDATE customers SET cloud_id = ? WHERE id = ?'),
                      invoices: this.db.prepare('UPDATE invoices SET cloud_id = ? WHERE id = ?') };
        for (const m of res.remap) {
          if (upd[m.table]) upd[m.table].run(m.id, m.local_id);
        }
        // Anything already sent in this batch under the old uuid now points at
        // the wrong id, so send the rows that depend on a remapped invoice again.
        const requeue = this.db.prepare(
          "INSERT INTO sync_queue (table_name, row_id, op) VALUES ('customer_notifications', ?, 'update')"
        );
        for (const m of res.remap) {
          if (m.table !== 'invoices') continue;
          for (const n of this.db.prepare('SELECT id FROM customer_notifications WHERE invoice_id = ?').all(m.local_id)) {
            requeue.run(n.id);
          }
        }
      });
    }

    this.db.prepare('DELETE FROM sync_queue WHERE seq <= ?').run(maxSeq);
    this.db.prepare("UPDATE sync_state SET last_push_seq = ?, last_push_at = datetime('now') WHERE id = 1").run(maxSeq);
    return { pushed: batch.length };
  }

  // ── pull ──────────────────────────────────────────────────────────────────

  applyCustomer(row) {
    const phone = normEg(row.phone_norm || row.phone);
    if (!phone) return;
    const cleanName = String(row.name == null ? '' : row.name).trim();
    const safeName = cleanName || String(row.phone || phone || 'عميل').trim();
    // SQLite cannot fold phone formats, so compare in JS over the local rows:
    // a shop holds hundreds of customers, not millions, and this runs per pull.
    let existing = null;
    for (const c of this.db.prepare("SELECT id, cloud_id, name, phone FROM customers WHERE ifnull(phone,'') != ''").all()) {
      if (normEg(c.phone) === phone) { existing = c; break; }
    }
    if (existing) {
      const curName = String(existing.name || '').trim();
      const isPlaceholder = !curName || curName === phone || curName === String(existing.phone || '').trim();
      const nextName = (isPlaceholder && cleanName) ? cleanName : (curName || safeName);
      this.db.prepare(
        'UPDATE customers SET cloud_id = ?, points_balance = ?, name = ? WHERE id = ?'
      ).run(row.id, row.points_balance || 0, nextName, existing.id);
      return;
    }
    this.db.prepare(
      'INSERT INTO customers (name, phone, phone_norm, points_balance, cloud_id) VALUES (?, ?, ?, ?, ?)'
    ).run(safeName, row.phone || phone, phone, row.points_balance || 0, row.id);
  }

  applyChat(row) {
    let customer = this.db.prepare('SELECT id, name FROM customers WHERE cloud_id = ?').get(row.customer_id);
    if (!customer && row.customer_local_id) {
      customer = this.db.prepare('SELECT id, name FROM customers WHERE id = ?').get(Number(row.customer_local_id));
    }
    if (!customer) return null;
    const seen = this.db.prepare('SELECT id FROM app_chat WHERE cloud_id = ? OR (client_id IS NOT NULL AND client_id = ?)').get(row.id, row.client_id || row.id);
    if (seen) return null;
    const info = this.db.prepare(
      'INSERT OR IGNORE INTO app_chat (cloud_id, customer_id, from_shop, body, client_id, created_at, kind, media_path, media_mime, media_dur) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(row.id, customer.id, row.from_shop ? 1 : 0, row.body || '', row.client_id || row.id,
      String(row.created_at || '').replace('T', ' ').slice(0, 19) || null,
      row.kind || 'text', row.media_path || null, row.media_mime || null, row.media_dur || null);
    if (info.changes > 0 && !row.from_shop) {
      return { customer_id: customer.id, customer_name: customer.name || 'عميل',
        body: row.body || (row.kind === 'image' ? 'صورة' : (row.kind === 'voice' ? 'رسالة صوتية' : '')) };
    }
    return null;
  }

  // A read mark coming down from the cloud: the customer opened one of the
  // shop's messages. Returns the customer id so the open chat can redraw.
  applyChatRead(row) {
    const rec = this.db.prepare('SELECT id, customer_id, from_shop, read_at FROM app_chat WHERE cloud_id = ?').get(row.id);
    if (!rec || !rec.from_shop || !row.read_at || rec.read_at) return null;
    const when = String(row.read_at).replace('T', ' ').slice(0, 19);
    this.db.prepare('UPDATE app_chat SET read_at = ? WHERE id = ?').run(when, rec.id);
    return { customer_id: rec.customer_id, read_only: true };
  }

  applyNotificationRead(row) {
    const n = this.db.prepare('SELECT id FROM customer_notifications WHERE cloud_id = ?').get(row.id);
    if (n) {
      this.db.prepare('UPDATE customer_notifications SET read = ? WHERE id = ?').run(row.read ? 1 : 0, n.id);
    }
  }

  async pull() {
    const cfg = this.config();
    const state = this.state();
    const res = await this.call('shop_pull', {
      p_shop: cfg.shop_id, p_token: cfg.sync_token, p_cursor: state.last_pull_cursor || 0
    });
    if (res && res.error) throw new Error(res.error);

    const newChats = [];
    const apply = this.db.transaction(() => {
      this.db.prepare('UPDATE sync_guard SET suppress = 1 WHERE id = 1').run();
      try {
        for (const row of res.customers || []) this.applyCustomer(row);
        // فواتير المحل النازلة من جهاز تاني (v15-028): إضافة بس، ومفيش كتابة فوق
        // فاتورة موجودة. مقفولة بمفتاح sync_pull_invoices = '0'، وبتشتغل لما
        // السحابة ترجّع res.invoices.
        if (res.invoices && res.invoices.length) {
          try {
            require('./invoice-pull').applyPulledInvoices(this.db, res.invoices, { items: res.invoice_items || [] });
          } catch (e) {}
        }
        for (const row of res.app_chat || []) {
          const hit = this.applyChat(row);
          if (hit) newChats.push(hit);
        }
        for (const row of res.chat_reads || []) { const hit = this.applyChatRead(row); if (hit) newChats.push(hit); }
        for (const row of res.customer_notifications || []) this.applyNotificationRead(row);
        this.db.prepare('UPDATE sync_state SET last_pull_cursor = ? WHERE id = 1')
          .run(res.cursor || state.last_pull_cursor || 0);
      } finally {
        this.db.prepare('UPDATE sync_guard SET suppress = 0 WHERE id = 1').run();
      }
    });
    apply();
    if (this.onChat && newChats.length) {
      for (const msg of newChats) {
        try { this.onChat(msg); } catch (e) {}
      }
    }
    return { pulled: (res.customers || []).length + (res.app_chat || []).length };
  }

  // ── live channel ─────────────────────────────────────────────────────────
  // One socket per shop. The shop hears a customer's message the moment the
  // app sends it (instead of waiting for the timer), and tells the app when the
  // shop changes something. If the socket cannot be reached the timer below
  // still syncs, so nothing depends on it.
  liveTopic() {
    const cfg = this.config();
    return cfg.shop_id ? 'realtime:shop:' + cfg.shop_id : null;
  }

  startLive() {
    if (this.ws || !this.isEnabled()) return;
    const cfg = this.config();
    if (!cfg.cloud_url || !cfg.anon_key || !cfg.shop_id) return;
    let WebSocket;
    try { WebSocket = require('ws'); } catch (e) { return; }
    const base = String(cfg.cloud_url).replace(/^http/, 'ws').replace(/\/+$/, '');
    const topic = this.liveTopic();
    let ref = 0;
    let ws;
    try { ws = new WebSocket(base + '/realtime/v1/websocket?apikey=' + encodeURIComponent(cfg.anon_key) + '&vsn=1.0.0'); }
    catch (e) { return; }
    this.ws = ws;
    ws.on('open', () => {
      try {
        ws.send(JSON.stringify({
          topic, event: 'phx_join', ref: String(++ref),
          payload: {
            config: { broadcast: { self: false, ack: false }, presence: { key: '' }, postgres_changes: [] },
            private: false, access_token: cfg.anon_key
          }
        }));
      } catch (e) {}
      this.heartbeat = setInterval(() => {
        try { ws.send(JSON.stringify({ topic: 'phoenix', event: 'heartbeat', payload: {}, ref: String(++ref) })); } catch (e) {}
      }, 25000);
      if (this.heartbeat.unref) this.heartbeat.unref();
      // A socket that just came back may have missed changes: pull once, now, so
      // the screens are never silently stale after a drop.
      this.kick(300);
    });
    ws.on('message', (raw) => {
      let msg; try { msg = JSON.parse(String(raw)); } catch (e) { return; }
      if (msg.event !== 'broadcast') return;
      const payload = (msg.payload && msg.payload.payload) || {};
      try { if (this.onLiveChange) this.onLiveChange(payload); } catch (e) {}
      // Something changed in the cloud: pull it now rather than on the timer.
      this.kick(400);
    });
    const drop = () => {
      if (this.heartbeat) { clearInterval(this.heartbeat); this.heartbeat = null; }
      if (this.ws === ws) this.ws = null;
      if (this.liveRetry) return;
      this.liveRetry = setTimeout(() => { this.liveRetry = null; this.startLive(); }, 5000);
      if (this.liveRetry.unref) this.liveRetry.unref();
    };
    ws.on('close', drop);
    ws.on('error', () => { try { ws.close(); } catch (e) {} });
  }

  stopLive() {
    if (this.heartbeat) { clearInterval(this.heartbeat); this.heartbeat = null; }
    if (this.liveRetry) { clearTimeout(this.liveRetry); this.liveRetry = null; }
    const ws = this.ws; this.ws = null;
    if (ws) { try { ws.close(); } catch (e) {} }
  }

  // A pull now instead of at the next tick, coalesced so a burst is one pull.
  kick(ms) {
    this.forceAux = true;
    if (this.kickTimer) return;
    this.kickTimer = setTimeout(() => { this.kickTimer = null; this.tick(); }, ms || 400);
    if (this.kickTimer.unref) this.kickTimer.unref();
  }

  // Tell the customer app something changed. Only a hint: the app re-reads its
  // own data through the shop's functions. Returns false when the socket is
  // down, which is not an error, the app catches up when it next opens.
  broadcast(kind, extra) {
    const ws = this.ws;
    if (!ws || ws.readyState !== 1) return false;
    try {
      ws.send(JSON.stringify({
        topic: this.liveTopic(), event: 'broadcast', ref: 'b' + Date.now(),
        payload: { type: 'broadcast', event: kind === 'typing' ? 'typing' : 'change',
          payload: Object.assign({ kind: kind || 'change' }, extra || {}) }
      }));
      return true;
    } catch (e) { return false; }
  }

  // ── one pass ──────────────────────────────────────────────────────────────

  async syncNow() {
    if (!this.isEnabled()) return { skipped: 'not-configured' };
    if (this.busy) return { skipped: 'busy' };
    this.busy = true;
    try {
      let pushed = 0;
      let pass = 0;
      // Drain the queue a batch at a time, but never loop forever.
      while (pass < 10) {
        const r = await this.push();
        pushed += r.pushed;
        if (r.pushed < BATCH) break;
        pass += 1;
      }
      const pulled = await this.pull();
      // The four calls below are the same answer almost every time (the shop's
      // payment handles, the ladder, two empty lists). Asking for them on every
      // 20 s tick was most of the project's traffic, so they run on their own
      // slower clock, and at once when the live socket says something happened.
      const now = Date.now();
      const auxDue = this.forceAux || !this.lastAuxAt || (now - this.lastAuxAt) >= AUX_MS;
      if (auxDue) {
        try { await this.pushPayDetails(); } catch (e) { /* the payment address must never break the sync */ }
        try { await this.pushLadder(); } catch (e) { /* nor the discount ladder */ }
        try { await this.pullPendingPayments(); } catch (e) { /* neither must the payment list */ }
        try { await this.pullExpressRequests(); } catch (e) { /* nor the express requests */ }
        this.lastAuxAt = Date.now();
        this.forceAux = false;
      }
      this.db.prepare("UPDATE sync_state SET last_sync_at = datetime('now'), last_error = NULL WHERE id = 1").run();
      this.backoffIndex = 0;
      this.nextAttemptAt = 0;
      if (pushed > 0 || pulled.pulled > 0) {
        this.broadcast('change');
        this.idleTicks = 0;
        this.nextIdleAt = 0;
      } else {
        // Nothing moved: the next pass may wait, so an idle shop costs a
        // fraction of what a busy one does.
        this.idleTicks += 1;
        this.nextIdleAt = Date.now() + IDLE_MS;
      }
      return { pushed, pulled: pulled.pulled };
    } catch (err) {
      const message = err && err.message ? err.message : String(err);
      this.db.prepare('UPDATE sync_state SET last_error = ? WHERE id = 1').run(message);
      this.backoffIndex = Math.min(this.backoffIndex + 1, BACKOFF_MS.length - 1);
      this.nextAttemptAt = Date.now() + BACKOFF_MS[this.backoffIndex];
      throw err;
    } finally {
      this.busy = false;
    }
  }

  // A number claimed by the wrong person: the shop releases it, the customer
  // row and its invoices stay, and the right person can register again.
  async releasePhone(customerId) {
    if (!this.isEnabled()) return { success: false, error: 'المزامنة مش مفعّلة على الجهاز ده' };
    const local = this.db.prepare('SELECT id, name, cloud_id FROM customers WHERE id = ?').get(Number(customerId));
    if (!local) return { success: false, error: 'العميل غير موجود' };
    if (!local.cloud_id) return { success: false, error: 'العميل لسه ماتزامنش مع السحابة' };
    const cfg = this.config();
    try {
      const res = await this.call('shop_release_phone', { p_shop: cfg.shop_id, p_token: cfg.sync_token, p_customer: local.cloud_id });
      if (!res || res.error) return { success: false, error: (res && res.error) || 'فشل تحرير الرقم' };
      return { success: true, released: !!res.released };
    } catch (e) {
      return { success: false, error: e.message };
    }
  }

  // ── express payments ──────────────────────────────────────────────────────
  // The customer sends the money to the address in the shop's own settings, and
  // the shop is the only one who can say it arrived.
  async pushPayDetails() {
    if (!this.isEnabled()) return { success: false };
    const cfg = this.config();
    let row = {};
    try { row = this.db.prepare('SELECT instapay_ipa, wallet_number, wallet_name FROM company_settings WHERE id = 1').get() || {}; }
    catch (e) {
      try { row = this.db.prepare('SELECT instapay_ipa, wallet_number FROM company_settings WHERE id = 1').get() || {}; } catch (e2) { row = {}; }
    }
    // The same two handles do not need a write every 20 seconds. Send them when
    // they change, and once every ten minutes as a safety net for a cloud row
    // that was restored from a backup.
    const sig = [row.instapay_ipa || '', row.wallet_number || '', row.wallet_name || ''].join('|');
    if (this.lastPaySig === sig && (Date.now() - this.lastPayAtMs) < PAY_RESEND_MS) {
      return { success: true, skipped: true };
    }
    try {
      let res;
      try {
        res = await this.call('shop_set_pay_details', {
          p_shop: cfg.shop_id, p_token: cfg.sync_token,
          p_instapay: row.instapay_ipa || '',
          p_wallet: row.wallet_number || '',
          p_wallet_name: row.wallet_name || 'محمود محمد خليل'
        });
      } catch (e4) {
        // Fallback if Supabase still has the 4-argument function signature
        res = await this.call('shop_set_pay_details', {
          p_shop: cfg.shop_id, p_token: cfg.sync_token,
          p_instapay: row.instapay_ipa || '',
          p_wallet: row.wallet_number || ''
        });
      }
      if (res && res.error) throw new Error(res.error);
      this.lastPaySig = sig;
      this.lastPayAtMs = Date.now();
      this.db.prepare("UPDATE sync_state SET last_pay_at = datetime('now'), last_pay_error = NULL WHERE id = 1").run();
      return { success: true };
    } catch (e) {
      // It must never break the sync, but it must never vanish either: the
      // customer's payment card is the only place these two numbers are read
      // from, so a silent failure here looked exactly like "saved and fine".
      try { this.db.prepare("UPDATE sync_state SET last_pay_error = ? WHERE id = 1").run(String(e.message || e)); } catch (err) {}
      return { success: false, error: e.message };
    }
  }

  // ── off-machine backups ──────────────────────────────────────────────────
  // The file leaves the shop PC through the same token-scoped door as the
  // invoices: no service key on the customer's machine, and one shop can only
  // ever see its own copies.
  async pushBackup(localPath) {
    if (!this.isEnabled()) return { success: false, error: 'المزامنة مش مفعّلة' };
    const fs = require('fs');
    const path = require('path');
    try {
      const buf = fs.readFileSync(localPath);
      const res = await this.call('shop_backup_put', {
        p_shop: this.config().shop_id, p_token: this.config().sync_token,
        p_name: path.basename(localPath), p_data: buf.toString('base64')
      });
      if (res && res.error) throw new Error(res.error);
      return { success: true };
    } catch (e) {
      return { success: false, error: e.message };
    }
  }

  async listCloudBackups() {
    if (!this.isEnabled()) return { success: false, error: 'المزامنة مش مفعّلة' };
    try {
      const res = await this.call('shop_backup_list', { p_shop: this.config().shop_id, p_token: this.config().sync_token });
      if (res && res.error) throw new Error(res.error);
      return { success: true, data: Array.isArray(res) ? res : [] };
    } catch (e) {
      return { success: false, error: e.message };
    }
  }

  async pullBackup(name, destPath) {
    if (!this.isEnabled()) return { success: false, error: 'المزامنة مش مفعّلة' };
    const fs = require('fs');
    try {
      const res = await this.call('shop_backup_get', { p_shop: this.config().shop_id, p_token: this.config().sync_token, p_name: name });
      if (!res || res.error) throw new Error((res && res.error) || 'مش موجودة');
      fs.writeFileSync(destPath, Buffer.from(res.data, 'base64'));
      return { success: true, data: { path: destPath, createdAt: res.created_at } };
    } catch (e) {
      return { success: false, error: e.message };
    }
  }

  async pullPendingPayments() {
    if (!this.isEnabled()) return [];
    const cfg = this.config();
    this.db.exec(`CREATE TABLE IF NOT EXISTS pay_waiting (
      invoice_cloud_id TEXT PRIMARY KEY, invoice_number TEXT, customer_name TEXT,
      customer_phone TEXT, net_total REAL, remaining REAL, pay_method TEXT, pay_claimed_at TEXT)`);
    try {
      const cols = this.db.prepare('PRAGMA table_info(pay_waiting)').all().map(c => c.name);
      if (!cols.includes('remaining')) this.db.exec('ALTER TABLE pay_waiting ADD COLUMN remaining REAL');
    } catch (e) {}
    const res = await this.call('shop_pending_payments', { p_shop: cfg.shop_id, p_token: cfg.sync_token });
    if (!Array.isArray(res)) return [];
    const findLocal = this.db.prepare('SELECT remaining, net_total FROM invoices WHERE cloud_id = ? OR invoice_number = ? LIMIT 1');
    const ins = this.db.prepare(`INSERT OR REPLACE INTO pay_waiting
      (invoice_cloud_id, invoice_number, customer_name, customer_phone, net_total, remaining, pay_method, pay_claimed_at)
      VALUES (?,?,?,?,?,?,?,?)`);
    const tx = this.db.transaction(() => {
      this.db.prepare('DELETE FROM pay_waiting').run();
      for (const r of res) {
        const local = findLocal.get(r.id, r.invoice_number || '');
        const rem = local && local.remaining != null
          ? Math.max(0, Number(local.remaining || 0))
          : Math.max(0, Number(r.remaining != null ? r.remaining : (r.net_total || 0)));
        const tot = local && local.net_total != null ? Number(local.net_total || 0) : Number(r.net_total || 0);
        ins.run(r.id, r.invoice_number, r.customer_name, r.customer_phone, tot, rem, r.pay_method, r.pay_claimed_at);
      }
    });
    tx();
    return res;
  }

  pendingPayments() {
    try {
      const rows = this.db.prepare('SELECT * FROM pay_waiting ORDER BY pay_claimed_at').all();
      const findLocal = this.db.prepare('SELECT remaining, net_total FROM invoices WHERE cloud_id = ? OR invoice_number = ? LIMIT 1');
      return rows.map(r => {
        const local = findLocal.get(r.invoice_cloud_id, r.invoice_number || '');
        const remaining = local && local.remaining != null
          ? Math.max(0, Number(local.remaining || 0))
          : Math.max(0, Number(r.remaining != null ? r.remaining : (r.net_total || 0)));
        return { ...r, remaining };
      });
    } catch (e) { return []; }
  }

  async confirmPayment(invoiceCloudId) {
    if (!this.isEnabled()) return { success: false, error: 'المزامنة مش مفعّلة' };
    const cfg = this.config();
    try {
      const claim = this.db.prepare('SELECT * FROM pay_waiting WHERE invoice_cloud_id = ?').get(invoiceCloudId) || null;
      const res = await this.call('shop_confirm_pay', { p_shop: cfg.shop_id, p_token: cfg.sync_token, p_invoice: invoiceCloudId });
      if (!res || res.error) return { success: false, error: (res && res.error) || 'فشل تأكيد الدفع' };

      // Record the received payment in local SQLite (invoices + treasury + customer balance)
      // so Finance and the Dashboard reflect the money immediately.
      const inv = this.db.prepare('SELECT * FROM invoices WHERE cloud_id = ?').get(invoiceCloudId)
        || (claim && claim.invoice_number ? this.db.prepare('SELECT * FROM invoices WHERE invoice_number = ?').get(claim.invoice_number) : null);

      const methodRaw = String((claim && claim.pay_method) || 'instapay').toLowerCase();
      const treasuryType = (methodRaw === 'wallet' || methodRaw === 'vodafone') ? 'فودافون كاش' : 'إنستا باي';
      const amountToPay = inv
        ? Math.max(0, Number(inv.remaining || 0))
        : Math.max(0, Number((claim && (claim.remaining != null ? claim.remaining : claim.net_total)) || 0));

      const dbMod = require('./database/db');
      const settleTx = this.db.transaction(() => {
        if (inv && amountToPay > 0) {
          this.db.prepare(`
            UPDATE invoices
            SET amount_paid = COALESCE(amount_paid, 0) + ?,
                remaining = MAX(0, COALESCE(remaining, 0) - ?)
            WHERE id = ?
          `).run(amountToPay, amountToPay, inv.id);

          dbMod.addTreasuryEntry(
            'إيراد',
            `تأكيد دفع أونلاين (${treasuryType}) - فاتورة ${inv.invoice_number}`,
            amountToPay,
            treasuryType
          );

          if (inv.customer_id) {
            this.db.prepare('UPDATE customers SET current_balance = MAX(0, COALESCE(current_balance, 0) - ?) WHERE id = ?')
              .run(amountToPay, inv.customer_id);
            try {
              this.db.prepare('INSERT INTO customer_notifications (customer_id, invoice_id, title, body) VALUES (?,?,?,?)')
                .run(inv.customer_id, inv.id, 'تم تأكيد استلام الدفع',
                  `تم تأكيد استلام مبلغ ${amountToPay} ج.م عن طريق ${treasuryType} لفاتورة ${inv.invoice_number}.`);
            } catch (e) {}
          }
        }
        try { this.db.prepare('DELETE FROM pay_waiting WHERE invoice_cloud_id = ?').run(invoiceCloudId); } catch (e) {}
      });
      settleTx();

      await this.pullPendingPayments().catch(() => {});
      this.broadcast('change');
      // Push updated invoice remaining=0 and confirmation notification to cloud
      this.syncNow().catch(() => {});
      return { success: true, amount: amountToPay, treasuryType };
    } catch (e) { return { success: false, error: e.message }; }
  }

  async rejectPayment(invoiceCloudId, reason) {
    if (!this.isEnabled()) return { success: false, error: 'المزامنة مش مفعّلة' };
    const cleanReason = String(reason || '').trim();
    if (!cleanReason) return { success: false, error: 'اكتب سبب الرفض الأول' };
    const cfg = this.config();
    try {
      const claim = this.db.prepare('SELECT * FROM pay_waiting WHERE invoice_cloud_id = ?').get(invoiceCloudId) || null;
      const inv = this.db.prepare('SELECT * FROM invoices WHERE cloud_id = ?').get(invoiceCloudId)
        || (claim && claim.invoice_number ? this.db.prepare('SELECT * FROM invoices WHERE invoice_number = ?').get(claim.invoice_number) : null);

      const res = await this.call('shop_reject_pay', {
        p_shop: cfg.shop_id, p_token: cfg.sync_token,
        p_invoice: invoiceCloudId, p_reason: cleanReason
      });
      if (!res || res.error) return { success: false, error: (res && res.error) || 'فشل رفض الدفع' };

      const invNum = (inv && inv.invoice_number) || (claim && claim.invoice_number) || '';
      const custId = inv && inv.customer_id;
      const tx = this.db.transaction(() => {
        if (custId) {
          try {
            this.db.prepare('INSERT INTO customer_notifications (customer_id, invoice_id, title, body) VALUES (?,?,?,?)')
              .run(custId, inv.id, 'تم رفض تأكيد الدفع',
                `تم رفض تأكيد الدفع لفاتورة ${invNum}. السبب: ${cleanReason}`);
          } catch (e) {}
          try {
            this.db.prepare('INSERT INTO app_chat (customer_id, from_shop, body) VALUES (?, 1, ?)')
              .run(custId, `❌ تم رفض تأكيد الدفع لفاتورة ${invNum}\nالسبب: ${cleanReason}`);
          } catch (e) {}
        }
        try { this.db.prepare('DELETE FROM pay_waiting WHERE invoice_cloud_id = ?').run(invoiceCloudId); } catch (e) {}
      });
      tx();

      await this.pullPendingPayments().catch(() => {});
      this.broadcast('change');
      this.syncNow().catch(() => {});
      return { success: true };
    } catch (e) { return { success: false, error: e.message }; }
  }

  // ── the discount ladder ───────────────────────────────────────────────────
  // The rung is the customer's use count, and the customer's own screen has to
  // say it was used, so the count travels to the cloud with the customer.
  async pushLadder() {
    if (!this.isEnabled()) return { success: false };
    const cfg = this.config();
    let rows = [];
    try {
      rows = this.db.prepare(`SELECT cloud_id, loyalty_use_count FROM customers
        WHERE cloud_id IS NOT NULL AND COALESCE(loyalty_use_count,0) > 0`).all();
    } catch (e) { return { success: false, error: e.message }; }
    let pushed = 0;
    for (const r of rows) {
      const uses = Number(r.loyalty_use_count) || 0;
      // One call per customer per pass was the most expensive thing here. The
      // rung only moves when the shop uses a discount, so send the change and
      // stay quiet otherwise.
      if (this.lastLadder[r.cloud_id] === uses) continue;
      try {
        const res = await this.call('shop_set_ladder', {
          p_shop: cfg.shop_id, p_token: cfg.sync_token,
          p_customer: r.cloud_id, p_uses: uses
        });
        if (res && res.ok) { pushed += 1; this.lastLadder[r.cloud_id] = uses; }
      } catch (e) { /* one customer must not stop the sync */ }
    }
    return { success: true, pushed };
  }

  // ── express requests ──────────────────────────────────────────────────────
  // The customer asks for a rush, and the request waits for the shop. Accepting
  // sets the premium here on the shop's own invoice and pushes the new total,
  // so the customer's price and the shop's price are the same number.
  async pullExpressRequests() {
    if (!this.isEnabled()) return [];
    const cfg = this.config();
    this.db.exec(`CREATE TABLE IF NOT EXISTS express_waiting (
      invoice_cloud_id TEXT PRIMARY KEY, invoice_number TEXT, customer_name TEXT,
      customer_phone TEXT, net_total REAL, note TEXT, requested_at TEXT)`);
    const res = await this.call('shop_pending_express', { p_shop: cfg.shop_id, p_token: cfg.sync_token });
    if (!Array.isArray(res)) return [];
    const ins = this.db.prepare(`INSERT OR REPLACE INTO express_waiting
      (invoice_cloud_id, invoice_number, customer_name, customer_phone, net_total, note, requested_at)
      VALUES (?,?,?,?,?,?,?)`);
    this.db.transaction(() => {
      this.db.prepare('DELETE FROM express_waiting').run();
      for (const r of res) ins.run(r.invoice_id, r.invoice_number, r.customer_name, r.customer_phone, r.net_total, r.note, r.requested_at);
    })();
    return res;
  }

  expressRequests() {
    try { return this.db.prepare('SELECT * FROM express_waiting ORDER BY requested_at').all(); }
    catch (e) { return []; }
  }

  // Accepting or refusing. Accepting takes the percent, writes it on the local
  // invoice (so the receipt and the totals move here too) and pushes the row.
  async decideExpress(invoiceCloudId, accept, percent) {
    if (!this.isEnabled()) return { success: false, error: 'المزامنة مش مفعّلة' };
    const cfg = this.config();
    try {
      const pct = Math.max(0, Math.min(200, Number(percent) || 0));
      const res = await this.call('shop_express_decide', {
        p_shop: cfg.shop_id, p_token: cfg.sync_token, p_invoice: invoiceCloudId,
        p_accept: !!accept, p_percent: pct
      });
      if (!res || res.error) return { success: false, error: (res && res.error) || 'فشل تسجيل القرار' };
      if (accept) {
        const inv = this.db.prepare('SELECT * FROM invoices WHERE cloud_id = ?').get(invoiceCloudId);
        if (inv) {
          const base = Number(inv.subtotal || 0) || Number(inv.net_total || 0);
          const net = Math.round((base * (1 + pct / 100)) * 100) / 100;
          // The sync triggers queue this update themselves, so the cloud gets
          // the same total the shop's own receipt now shows.
          this.db.prepare('UPDATE invoices SET express_percent = ?, net_total = ?, remaining = MAX(0, ? - COALESCE(amount_paid,0)) WHERE id = ?')
            .run(pct, net, net, inv.id);
          // The craftsman's phone learns at once: the order just became urgent,
          // and it now sits at the top of his list with the express mark.
          try {
            if (inv.tailor_id) require('./api-server').pushTailor(inv.tailor_id, 'invoice', { invoice_number: inv.invoice_number, express_percent: pct });
          } catch (e) { /* his phone catches up on its next refresh */ }
        }
      }
      await this.pullExpressRequests().catch(() => {});
      return { success: true };
    } catch (e) { return { success: false, error: e.message }; }
  }

  // ── backfill ──────────────────────────────────────────────────────────────

  backfill() {
    const tx = this.db.transaction(() => {
      this.db.prepare('DELETE FROM sync_queue').run();
      const enqueue = this.db.prepare(
        'INSERT INTO sync_queue (table_name, row_id, op) VALUES (?, ?, ?)'
      );
      for (const id of this.db.prepare('SELECT id FROM customers').all()) enqueue.run('customers', id.id, 'backfill');
      for (const id of this.db.prepare('SELECT id FROM invoices').all()) enqueue.run('invoices', id.id, 'backfill');
      for (const id of this.db.prepare('SELECT id FROM invoice_items').all()) enqueue.run('invoice_items', id.id, 'backfill');
      const hasTable = (name) => !!this.db.prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?"
      ).get(name);
      if (hasTable('loyalty_tiers')) {
        for (const id of this.db.prepare('SELECT id FROM loyalty_tiers').all()) enqueue.run('loyalty_tiers', id.id, 'backfill');
      }
      if (hasTable('loyalty_settings')) enqueue.run('loyalty_settings', 1, 'backfill');
      this.db.prepare('UPDATE sync_state SET backfill_done = 1 WHERE id = 1').run();
    });
    tx();
    return this.db.prepare('SELECT COUNT(*) AS n FROM sync_queue').get().n;
  }

  // ── loop ──────────────────────────────────────────────────────────────────

  tick() {
    if (!this.isEnabled()) return;
    if (this.busy) return;
    if (Date.now() < this.nextAttemptAt) return;
    // Quiet shop: poll on the slow clock instead of every 20 s. The live socket
    // still kicks a full pass the moment a customer writes or claims.
    if (this.idleTicks >= IDLE_AFTER_TICKS && Date.now() < (this.nextIdleAt || 0)) return;
    this.syncNow().catch((err) => {
      this.log.warn && this.log.warn('[sync] ' + (err && err.message ? err.message : err));
    });
  }

  start() {
    if (this.timer) return;
    this.startLive();
    this.timer = setInterval(() => this.tick(), this.intervalMs);
    if (this.timer.unref) this.timer.unref();
    const kick = setTimeout(() => this.tick(), 5000);
    if (kick.unref) kick.unref();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.stopLive();
  }
}

function create(db, options) {
  return new CloudSync(db, options);
}

module.exports = { create, CloudSync };
