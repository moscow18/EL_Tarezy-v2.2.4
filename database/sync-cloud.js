// V15 cloud mirror — local side.
// Additive only: new tables, new cloud_id columns, a queue and triggers.
// Nothing here changes an existing column or drops anything.

const MIRRORED = ['customers', 'invoices', 'invoice_items', 'customer_notifications', 'app_chat'];
const SHOP_LEVEL = ['loyalty_settings', 'loyalty_tiers'];
// فلوس المحل: بتتزامن لصاحب المحل بس (جدول shop_money في السحابة)، والقراءة
// بدالة owner_money المربوطة بحسابه. مفيش أي صلاحية تانية بتشوفها.
const MONEY_TABLES = ['treasury', 'expenses', 'advances', 'salary_payments', 'returns', 'shifts'];

function migrate(db, runSafe) {
  // 1. Local tables the customer app needs that did not exist before.
  runSafe(`CREATE TABLE IF NOT EXISTS customer_notifications (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    cloud_id    TEXT,
    customer_id INTEGER REFERENCES customers(id) ON DELETE CASCADE,
    invoice_id  INTEGER,
    title       TEXT,
    body        TEXT,
    read        INTEGER DEFAULT 0,
    created_at  TEXT DEFAULT (datetime('now'))
  )`);

  runSafe(`CREATE TABLE IF NOT EXISTS app_chat (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    cloud_id    TEXT,
    customer_id INTEGER REFERENCES customers(id) ON DELETE CASCADE,
    from_shop   INTEGER DEFAULT 1,
    body        TEXT,
    client_id   TEXT UNIQUE,
    created_at  TEXT DEFAULT (datetime('now'))
  )`);

  // 1b. Older copies may already carry a slimmer app_chat (the LAN tailor chat),
  // so every column this sync needs is added if it is missing.
  runSafe('ALTER TABLE app_chat ADD COLUMN cloud_id TEXT');
  runSafe('ALTER TABLE app_chat ADD COLUMN client_id TEXT');
  runSafe('ALTER TABLE app_chat ADD COLUMN from_shop INTEGER DEFAULT 1');
  runSafe('ALTER TABLE app_chat ADD COLUMN created_at TEXT');
  // When the customer opened a message the shop sent. Filled from the cloud on
  // the pull; it never travels back up, so a customer cannot see whether the
  // shop read his own message.
  runSafe('ALTER TABLE app_chat ADD COLUMN read_at TEXT');
  // Photos and voice notes. The file itself lives in the cloud bucket; the row
  // carries only its path, its type and (for a voice note) how long it runs.
  runSafe("ALTER TABLE app_chat ADD COLUMN kind TEXT DEFAULT 'text'");
  runSafe('ALTER TABLE app_chat ADD COLUMN media_path TEXT');
  runSafe('ALTER TABLE app_chat ADD COLUMN media_mime TEXT');
  runSafe('ALTER TABLE app_chat ADD COLUMN media_dur INTEGER');
  runSafe('ALTER TABLE customer_notifications ADD COLUMN cloud_id TEXT');
  runSafe('ALTER TABLE customer_notifications ADD COLUMN invoice_id INTEGER');

  // 1c. الصنايعية: معرّف سحابي للموظف، والطابور بيسمّي الجدول shop_tailors
  // عشان السحابة تستقبله في جدولها الخفيف (اسم ونشاط بس).
  runSafe('ALTER TABLE employees ADD COLUMN cloud_id TEXT');
  runSafe('CREATE UNIQUE INDEX IF NOT EXISTS idx_cloud_id_employees ON employees(cloud_id)');

  // 1d. جداول الفلوس: معرّف سحابي لكل صف، والطابور بيرفعهم كـ shop_money/shop_shifts.
  const hasTable = (name) => !!db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?"
  ).get(name);
  for (const t of MONEY_TABLES) {
    if (!hasTable(t)) continue;
    runSafe(`ALTER TABLE ${t} ADD COLUMN cloud_id TEXT`);
    runSafe(`CREATE UNIQUE INDEX IF NOT EXISTS idx_cloud_id_${t} ON ${t}(cloud_id)`);
  }

  // 2. One cloud uuid per mirrored row. Filled on first push.
  for (const t of MIRRORED) runSafe(`ALTER TABLE ${t} ADD COLUMN cloud_id TEXT`);
  for (const t of MIRRORED) {
    runSafe(`CREATE UNIQUE INDEX IF NOT EXISTS idx_cloud_id_${t} ON ${t}(cloud_id)`);
  }

  // 2b. phone_norm on customers: the link between a cloud signup and the shop row.
  runSafe('ALTER TABLE customers ADD COLUMN phone_norm TEXT');
  runSafe(`UPDATE customers
              SET phone_norm = nullif(replace(replace(replace(replace(ifnull(phone, ''), ' ', ''), '-', ''), '+', ''), '(', ''), '')
            WHERE phone_norm IS NULL`);
  runSafe('CREATE INDEX IF NOT EXISTS idx_customers_phone_norm ON customers(phone_norm)');

  // 2c. اللي بيتمسح من المحل: بنحفظ معرّفه السحابي قبل ما الصف يختفي، عشان
  // السحابة تعرف تعلّمه ممسوح بدل ما يفضل ظاهر لصاحب المحل.
  runSafe(`CREATE TABLE IF NOT EXISTS sync_deleted (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    table_name TEXT NOT NULL,
    local_id   INTEGER NOT NULL,
    cloud_id   TEXT,
    created_at TEXT DEFAULT (datetime('now'))
  )`);
  const hasTableNow = (name) => !!db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?"
  ).get(name);
  for (const t of ['customers', 'invoices']) {
    if (!hasTableNow(t)) continue;
    runSafe(`CREATE TRIGGER IF NOT EXISTS sync_d_${t}
      AFTER DELETE ON ${t}
      BEGIN
        INSERT INTO sync_deleted (table_name, local_id, cloud_id)
        VALUES ('${t}', OLD.id, OLD.cloud_id);
      END`);
  }

  // 3. Queue, state, config, and the guard that stops the pull from re-queueing itself.
  runSafe(`CREATE TABLE IF NOT EXISTS sync_queue (
    seq        INTEGER PRIMARY KEY AUTOINCREMENT,
    table_name TEXT NOT NULL,
    row_id     INTEGER NOT NULL,
    op         TEXT NOT NULL,
    created_at TEXT DEFAULT (datetime('now'))
  )`);

  runSafe(`CREATE TABLE IF NOT EXISTS sync_state (
    id               INTEGER PRIMARY KEY CHECK (id = 1),
    last_pull_cursor INTEGER DEFAULT 0,
    last_push_seq    INTEGER DEFAULT 0,
    last_sync_at     TEXT,
    last_error       TEXT,
    backfill_done    INTEGER DEFAULT 0
  )`);
  // When the last push actually landed, and whether the payment details made
  // it: the settings screen shows these so silence is visible.
  runSafe('ALTER TABLE sync_state ADD COLUMN last_push_at TEXT');
  runSafe('ALTER TABLE sync_state ADD COLUMN last_pay_at TEXT');
  runSafe('ALTER TABLE sync_state ADD COLUMN last_pay_error TEXT');
  runSafe('INSERT OR IGNORE INTO sync_state (id) VALUES (1)');

  runSafe(`CREATE TABLE IF NOT EXISTS sync_config (
    key   TEXT PRIMARY KEY,
    value TEXT
  )`);

  runSafe(`CREATE TABLE IF NOT EXISTS sync_guard (
    id       INTEGER PRIMARY KEY CHECK (id = 1),
    suppress INTEGER DEFAULT 0
  )`);
  runSafe('INSERT OR IGNORE INTO sync_guard (id, suppress) VALUES (1, 0)');

  // A build made for one shop ships its cloud link in cloud-defaults.json next
  // to the app. On a fresh install the sync settings are empty, so they are
  // filled from that file once; anything the shopkeeper edits in settings
  // afterwards wins, because this only writes when the row is missing.
  // The file is not in git: the sync token travels inside the installer only.
  try {
    const empty = !db.prepare('SELECT value FROM sync_config WHERE key = ?').get('cloud_url');
    if (empty) {
      const defaults = JSON.parse(require('fs').readFileSync(require('path').join(__dirname, '..', 'cloud-defaults.json'), 'utf8'));
      const put = db.prepare('INSERT INTO sync_config (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
      for (const [k, v] of Object.entries(defaults)) put.run(k, String(v));
    }
  } catch (e) { /* no defaults file, or a shop that already set its own */ }

  // 3b. ترحيل مرة واحدة: الفواتير القديمة لازم تترفع تاني عشان الحقول الجديدة
  // (ميعاد الاستلام، وقت الإنشاء، المرتجع، معرّف الصانيعي) توصل للسحابة.
  // بنحدّها بآخر 120 يوم + كل اللي لسه شغال، عشان ما نرفعش أرشيف سنين.
  try {
    const done = db.prepare('SELECT 1 FROM sync_guard WHERE id = 1').get();
    if (done && !db.prepare("SELECT 1 FROM sync_config WHERE key = 'owner_backfill_done'").get()) {
      const rows = db.prepare(`SELECT id FROM invoices
        WHERE invoice_date >= date('now','localtime','-120 days')
           OR status NOT IN ('تم التسليم','مستلم','مرتجع','ملغي','ملغى')`).all();
      const q = db.prepare("INSERT INTO sync_queue (table_name, row_id, op) VALUES ('invoices', ?, 'update')");
      db.transaction(() => { for (const r of rows) q.run(r.id); })();
      runSafe("INSERT INTO sync_config (key, value) VALUES ('owner_backfill_done', '1') ON CONFLICT(key) DO UPDATE SET value = excluded.value");
      console.log('[SYNC] queued ' + rows.length + ' invoices for the owner-app fields');
    }
  } catch (e) { /* a copy without the queue yet */ }

  // 3c. ترحيل مرة واحدة للفلوس: أول ما الجهاز يشتغل بالنسخة الجديدة، حركات
  // آخر ٧ أيام والوردية المفتوحة بيترفعوا مرة واحدة، عشان شاشة الفلوس في
  // تطبيق صاحب المحل ما تبدأش أصفار. بعد كده الطابور العادي هو اللي بيمشي.
  try {
    if (!db.prepare("SELECT 1 FROM sync_config WHERE key = 'owner_money_backfill_done'").get()) {
      const q = db.prepare("INSERT INTO sync_queue (table_name, row_id, op) VALUES (?, ?, 'update')");
      let n = 0;
      const each = (table, sql) => {
        if (!hasTableNow(table)) return;
        for (const r of db.prepare(sql).all()) { q.run(table, r.id); n += 1; }
      };
      each('treasury', "SELECT id FROM treasury WHERE date >= date('now','localtime','-7 days')");
      each('expenses', "SELECT id FROM expenses WHERE date >= date('now','localtime','-7 days')");
      each('advances', "SELECT id FROM advances WHERE date >= date('now','localtime','-7 days')");
      each('returns', "SELECT id FROM returns WHERE return_date >= date('now','localtime','-7 days')");
      each('salary_payments', "SELECT id FROM salary_payments WHERE paid_date >= date('now','localtime','-60 days')");
      each('shifts', "SELECT id FROM shifts ORDER BY id DESC LIMIT 5");
      runSafe("INSERT INTO sync_config (key, value) VALUES ('owner_money_backfill_done', '1') ON CONFLICT(key) DO UPDATE SET value = excluded.value");
      console.log('[SYNC] queued ' + n + ' money rows for the owner app');
    }
  } catch (e) { /* قاعدة قديمة من غير جداول الفلوس */ }

  // 4. Triggers: every write path is captured without touching business code.
  const tableExists = (name) => !!db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?"
  ).get(name);
  for (const t of [...MIRRORED, ...SHOP_LEVEL]) {
    if (!tableExists(t)) continue;
    for (const ev of ['INSERT', 'UPDATE']) {
      runSafe(`CREATE TRIGGER IF NOT EXISTS sync_q_${t}_${ev.toLowerCase()}
        AFTER ${ev} ON ${t}
        WHEN (SELECT suppress FROM sync_guard WHERE id = 1) = 0
        BEGIN
          INSERT INTO sync_queue (table_name, row_id, op)
          VALUES ('${t}', NEW.id, '${ev.toLowerCase()}');
        END`);
    }
  }
  // الفلوس: نفس الطابور، وكل جدول بيتبعت كـ shop_money في السحابة.
  for (const t of MONEY_TABLES) {
    if (!tableExists(t)) continue;
    for (const ev of ['INSERT', 'UPDATE']) {
      runSafe(`CREATE TRIGGER IF NOT EXISTS sync_q_${t}_${ev.toLowerCase()}
        AFTER ${ev} ON ${t}
        WHEN (SELECT suppress FROM sync_guard WHERE id = 1) = 0
        BEGIN
          INSERT INTO sync_queue (table_name, row_id, op)
          VALUES ('${t}', NEW.id, '${ev.toLowerCase()}');
        END`);
    }
  }

  // الصنايعية: نفس الطابور، بس باسم الجدول السحابي shop_tailors.
  if (tableExists('employees')) {
    for (const ev of ['INSERT', 'UPDATE']) {
      runSafe(`CREATE TRIGGER IF NOT EXISTS sync_q_shop_tailors_${ev.toLowerCase()}
        AFTER ${ev} ON employees
        WHEN (SELECT suppress FROM sync_guard WHERE id = 1) = 0
        BEGIN
          INSERT INTO sync_queue (table_name, row_id, op)
          VALUES ('shop_tailors', NEW.id, '${ev.toLowerCase()}');
        END`);
    }
  }
}

// Called whenever an invoice status changes. A ready order produces exactly one
// in-app notification per invoice, which the queue then carries to the cloud.
const READY_STATUSES = ['جاهز للاستلام', 'في انتظار الاستلام'];

function markReadyIfNeeded(db, invoiceId, status) {
  if (!READY_STATUSES.includes(String(status || '').trim())) return false;
  const inv = db.prepare('SELECT id, invoice_number, customer_id, ready_at FROM invoices WHERE id = ?').get(invoiceId);
  if (!inv) return false;
  if (!inv.ready_at) {
    db.prepare("UPDATE invoices SET ready_at = datetime('now') WHERE id = ?").run(invoiceId);
  }
  if (!inv.customer_id) return false;
  const seen = db.prepare("SELECT id FROM customer_notifications WHERE invoice_id = ? AND title = 'طلبك جاهز'").get(invoiceId);
  if (seen) return false;
  db.prepare('INSERT INTO customer_notifications (customer_id, invoice_id, title, body) VALUES (?, ?, ?, ?)')
    .run(inv.customer_id, inv.id, 'طلبك جاهز', `فاتورة ${inv.invoice_number || ''} جاهزة للاستلام من المحل`);
  return true;
}

// تحت الشغل is a stage the customer app dates, so the column is filled the
// first time an order is in the workshop and never rewritten afterwards. An
// invoice saved with the default status counts as entering the workshop then.
const WORK_STATUSES = ['تحت الشغل', 'قيد التنفيذ'];

function markWorkIfNeeded(db, invoiceId, status) {
  if (!WORK_STATUSES.includes(String(status || '').trim())) return false;
  const inv = db.prepare('SELECT id, work_at FROM invoices WHERE id = ?').get(invoiceId);
  if (!inv || inv.work_at) return false;
  db.prepare("UPDATE invoices SET work_at = datetime('now') WHERE id = ?").run(invoiceId);
  return true;
}

// The customer app dates the last stage from delivered_at, so the moment an
// order is marked delivered is the moment that column gets its value. One
// write, never overwritten: a re-save or a second status change keeps the
// original handover time.
const DELIVERED_STATUSES = ['تم التسليم'];

function markDeliveredIfNeeded(db, invoiceId, status) {
  if (!DELIVERED_STATUSES.includes(String(status || '').trim())) return false;
  const inv = db.prepare('SELECT id, invoice_number, customer_id, delivered_at FROM invoices WHERE id = ?').get(invoiceId);
  if (!inv || inv.delivered_at) return false;
  db.prepare("UPDATE invoices SET delivered_at = datetime('now') WHERE id = ?").run(invoiceId);
  // The handover is the customer's last notification on that order, so it gets
  // one too, once per invoice, the same way the ready message works.
  if (inv.customer_id) {
    const seen = db.prepare("SELECT id FROM customer_notifications WHERE invoice_id = ? AND title = 'طلبك اتسلم'").get(inv.id);
    if (!seen) {
      db.prepare('INSERT INTO customer_notifications (customer_id, invoice_id, title, body) VALUES (?, ?, ?, ?)')
        .run(inv.customer_id, inv.id, 'طلبك اتسلم', `فاتورة ${inv.invoice_number || ''} اتسلمت. شكراً لثقتك في المحل.`);
    }
  }
  return true;
}

module.exports = { migrate, markReadyIfNeeded, markWorkIfNeeded, markDeliveredIfNeeded, READY_STATUSES, DELIVERED_STATUSES, WORK_STATUSES, MIRRORED, SHOP_LEVEL };
