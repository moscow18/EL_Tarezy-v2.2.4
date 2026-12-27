// تنزيل فواتير المحل من السحابة — الجهاز التاني يشوف الفواتير مش العملاء بس.
//
// القواعد:
//   • إضافة بس: لو الفاتورة موجودة محليًا (بـcloud_id أو برقم الفاتورة) مش بنكتب
//     فوقها. الداتابيز المحلية هي المصدر، والسحابة مرآة.
//   • التنزيل مرتين مش بيكرر ومش بيضاعف نقاط: المطابقة بالـcloud_id وبعدها برقم
//     الفاتورة، والبنود بالـcloud_id.
//   • الفواتير اللي تاريخها قبل يوم التشغيل تتنزل معلّمة is_imported = 1 وصفر
//     نقاط — نفس بوابة محرك النقاط، فمفيش نقاط ولا سلّم من القديم.
//   • النقاط مش بتتحسب هنا خالص: الديسكتوب هو المصدر، والرقم بييجي مع صف العميل.

const crm = require('./crm');
const v14 = require('./redesign-v14');

function hasCol(db, table, col) {
  try { return db.prepare('PRAGMA table_info(' + table + ')').all().some((c) => c.name === col); }
  catch (e) { return false; }
}

function getCfg(db, key) {
  try {
    const r = db.prepare('SELECT value FROM app_config WHERE key = ?').get(key);
    return r ? String(r.value == null ? '' : r.value) : null;
  } catch (e) { return null; }
}

function ensureColumns(db) {
  const add = (table, col, ddl) => {
    if (!hasCol(db, table, col)) { try { db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${ddl}`); } catch (e) {} }
  };
  add('invoices', 'cloud_id', 'TEXT');
  add('invoice_items', 'cloud_id', 'TEXT');
  add('invoices', 'is_imported', 'INTEGER DEFAULT 0');
  add('invoices', 'import_batch', 'TEXT');
  add('invoices', 'imported_at', 'TEXT');
  add('invoices', 'source', 'TEXT');
  try { db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_invoices_cloud ON invoices(cloud_id) WHERE cloud_id IS NOT NULL'); } catch (e) {}
  try { db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_invoice_items_cloud ON invoice_items(cloud_id) WHERE cloud_id IS NOT NULL'); } catch (e) {}
  try { db.exec('CREATE INDEX IF NOT EXISTS idx_invoices_number ON invoices(invoice_number)'); } catch (e) {}
}

const day = (v) => {
  const s = v == null ? '' : String(v);
  const m = s.match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : null;
};

const num = (v) => (v == null || v === '' ? 0 : Number(v) || 0);

// cloud_id → عميل محلي
function customerFor(db, row) {
  if (row.customer_id) {
    const hit = db.prepare('SELECT id FROM customers WHERE cloud_id = ?').get(String(row.customer_id));
    if (hit) return hit.id;
  }
  if (row.customer_local_id) {
    const hit = db.prepare('SELECT id, cloud_id FROM customers WHERE id = ?').get(Number(row.customer_local_id));
    if (hit && (!hit.cloud_id || !row.customer_id || hit.cloud_id === row.customer_id)) return hit.id;
  }
  return null;
}

// ── التطبيق: بيرجع أرقام عشان التقرير، ومش بيرمي لوحدة ناقصة ────────────────
function applyPulledInvoices(db, invoices, opts = {}) {
  if (getCfg(db, 'sync_pull_invoices') === '0') return { disabled: true };
  const rows = Array.isArray(invoices) ? invoices : [];
  if (!rows.length) return { inserted: 0, linked: 0, existing: 0, noCustomer: [], items: 0, customers: 0 };

  ensureColumns(db);
  const cutoff = opts.cutoff || getCfg(db, 'loyalty_cutoff_date') || null;
  const batch = opts.batch || 'cloud';
  const now = new Date().toISOString();
  const items = Array.isArray(opts.items) ? opts.items : [];

  const byCloud = db.prepare('SELECT id, cloud_id, invoice_number FROM invoices WHERE cloud_id = ?');
  const byNumber = db.prepare('SELECT id, cloud_id FROM invoices WHERE invoice_number = ? LIMIT 1');
  const insertInvoice = db.prepare(`
    INSERT INTO invoices (invoice_number, customer_id, invoice_date, status, qr_token,
      subtotal, net_total, amount_paid, remaining, is_held, needs_pricing, work_at, ready_at, delivered_at,
      express_percent, points_earned, points_redeemed, is_imported, import_batch, imported_at, source, cloud_id, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'cloud', ?, ?)`);
  const tokenTaken = db.prepare('SELECT 1 AS x FROM invoices WHERE qr_token = ?');
  const itemByCloud = db.prepare('SELECT id FROM invoice_items WHERE cloud_id = ?');
  const insertItem = db.prepare('INSERT INTO invoice_items (invoice_id, service_name, quantity, cloud_id) VALUES (?, ?, ?, ?)');

  let inserted = 0, linked = 0, existing = 0, itemsInserted = 0;
  const noCustomer = [];
  const touchedCustomers = new Set();
  const cloudToLocal = new Map();

  const run = db.transaction(() => {
    for (const row of rows) {
      if (!row || !row.id) continue;
      if (row.is_deleted) continue;
      const cloudId = String(row.id);

      const known = byCloud.get(cloudId);
      if (known) { existing += 1; cloudToLocal.set(cloudId, known.id); continue; }

      // نفس رقم الفاتورة موجود محليًا (الجهاز نفسه أو نسخة مستعادة): نربط الـcloud_id بس
      const sameNumber = row.invoice_number ? byNumber.get(String(row.invoice_number)) : null;
      if (sameNumber) {
        if (!sameNumber.cloud_id) db.prepare('UPDATE invoices SET cloud_id = ? WHERE id = ?').run(cloudId, sameNumber.id);
        linked += 1;
        cloudToLocal.set(cloudId, sameNumber.id);
        continue;
      }

      // فاتورة من غير عميل (مسودة الخياط) بتنزل عادي؛ فاتورة بعميل مش موجود
      // محليًا بتتخطى لأنها هتبقى معلّقة في الهوا.
      const customerId = customerFor(db, row);
      if (customerId == null && row.customer_id) { noCustomer.push(row.invoice_number || cloudId); continue; }

      const date = day(row.invoice_date) || day(row.created_at) || new Date().toISOString().slice(0, 10);
      const imported = cutoff ? date < cutoff : false;
      // كود الـQR في السحابة ممكن يكون متكرر بين فاتورتين؛ المحلي عليه فهرس
      // فريد، فبناخد كود جديد بدل ما الفاتورة تقع.
      const token = row.qr_token && !tokenTaken.get(String(row.qr_token)) ? String(row.qr_token) : null;
      const info = insertInvoice.run(
        row.invoice_number ? String(row.invoice_number) : null,
        customerId,
        date,
        row.status || 'تم التسليم',
        token,
        num(row.net_total), num(row.net_total), num(row.amount_paid), num(row.remaining),
        row.is_held ? 1 : 0, row.needs_pricing ? 1 : 0,
        row.work_at || null, row.ready_at || null, row.delivered_at || null,
        num(row.express_percent),
        imported ? 0 : num(row.points_earned),
        imported ? 0 : num(row.points_redeemed),
        imported ? 1 : 0, imported ? batch : null, imported ? now : null,
        cloudId, date + ' 12:00:00'
      );
      inserted += 1;
      if (customerId != null) touchedCustomers.add(customerId);
      const newId = Number(info.lastInsertRowid);
      if (!token) { try { v14.ensureQrToken(db, newId); } catch (e) {} }
      cloudToLocal.set(cloudId, newId);
    }

    // بنود الفواتير اللي دخلت (أو اللي بندها مش موجود)
    for (const it of items) {
      if (!it || !it.id || !it.invoice_id) continue;
      const localInvoice = cloudToLocal.get(String(it.invoice_id));
      if (!localInvoice) continue;
      if (itemByCloud.get(String(it.id))) continue;
      insertItem.run(localInvoice, it.service_name || null, num(it.quantity) || 1, String(it.id));
      itemsInserted += 1;
    }
  });
  run();

  // الرصيد المخزّن يتبع الفواتير الجديدة (المصدر هو الفواتير والمدفوعات)
  let customers = 0;
  for (const id of touchedCustomers) {
    try { crm.refreshCache(db, id); customers += 1; } catch (e) {}
  }

  return {
    inserted, linked, existing, items: itemsInserted, customers,
    noCustomer: noCustomer.slice(0, 20), noCustomerCount: noCustomer.length
  };
}

module.exports = { applyPulledInvoices, ensureColumns, customerFor };
