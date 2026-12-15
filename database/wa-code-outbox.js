// Verification codes the shop sends by hand.
//
// The shop generates the code and normally sends it from its own WhatsApp. When
// that fails, or when the shopkeeper would rather tap once, the code has to be
// sitting next to the customer so a wa.me link can carry it. It is stored only
// here, on the shop's own machine, and only until it expires.
const crypto = require('crypto');

const TTL_MINUTES = 10;

function ensure(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS wa_code_outbox (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    customer_id INTEGER,
    phone TEXT,
    code TEXT NOT NULL,
    kind TEXT DEFAULT 'signup',
    created_at TEXT DEFAULT (datetime('now')),
    expires_at TEXT NOT NULL,
    delivered_at TEXT,
    cloud_code_id TEXT
  )`);
}

// Normalise an Egyptian number for wa.me: country code, digits only.
function waNumber(phone) {
  let d = String(phone || '').replace(/[^0-9]/g, '');
  if (!d) return '';
  if (d.startsWith('00')) d = d.slice(2);
  if (d.startsWith('20')) return d;
  if (d.startsWith('0')) return '20' + d.slice(1);
  if (d.length === 10) return '20' + d;
  return d;
}

function messageFor(code, kind) {
  return kind === 'reset'
    ? `كود استرجاع كلمة المرور في تطبيق الترزي: ${code}\nصالح ١٠ دقايق، ولو مش إنت اللي طلبته اتجاهله.`
    : `كود تأكيد رقمك في تطبيق الترزي: ${code}\nصالح ١٠ دقايق. لو مش إنت اللي سجلت، اتجاهل الرسالة.`;
}

function buildLink(phone, code, kind) {
  const n = waNumber(phone);
  if (!n) return null;
  return 'https://wa.me/' + n + '?text=' + encodeURIComponent(messageFor(code, kind));
}

function remember(db, { customer_id, phone, code, kind, cloud_code_id }) {
  ensure(db);
  const expires = new Date(Date.now() + TTL_MINUTES * 60 * 1000).toISOString().replace('T', ' ').slice(0, 19);
  const info = db.prepare('INSERT INTO wa_code_outbox (customer_id, phone, code, kind, expires_at, cloud_code_id) VALUES (?,?,?,?,?,?)')
    .run(customer_id == null ? null : Number(customer_id), String(phone || ''), String(code), kind || 'signup', expires,
         cloud_code_id == null ? null : String(cloud_code_id));
  return { id: info.lastInsertRowid, code, expires_at: expires };
}

// The newest code for one customer that has not expired. Never another
// customer's: the caller passes the customer, the lookup filters on it.
function latest(db, customerId) {
  ensure(db);
  const row = db.prepare(`SELECT * FROM wa_code_outbox
    WHERE customer_id = ? AND expires_at > datetime('now')
    ORDER BY id DESC LIMIT 1`).get(Number(customerId));
  return row || null;
}

function markDelivered(db, id) {
  ensure(db);
  db.prepare("UPDATE wa_code_outbox SET delivered_at = datetime('now') WHERE id = ?").run(Number(id));
}

function hash(code) {
  return crypto.createHash('sha256').update(String(code)).digest('hex');
}

module.exports = { ensure, remember, latest, markDelivered, buildLink, waNumber, messageFor, hash, TTL_MINUTES };
