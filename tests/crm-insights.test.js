// تصنيف العملاء + عملاء بطلوا يجوا + أعمار الديون. قاعدة في الذاكرة فقط.
const Database = require('better-sqlite3');
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const crm = require('../database/crm');

let pass = 0;
const ok = (label, fn) => { fn(); pass += 1; console.log('PASS  ' + label); };

const db = new Database(':memory:');
db.exec(fs.readFileSync(path.join(__dirname, '..', 'database', 'schema.sql'), 'utf8'));
db.exec("CREATE TABLE IF NOT EXISTS loyalty_ledger (id INTEGER PRIMARY KEY AUTOINCREMENT, customer_id INTEGER NOT NULL, invoice_id INTEGER, kind TEXT NOT NULL, points INTEGER NOT NULL, note TEXT, created_at TEXT DEFAULT (datetime('now')))");
crm.migrate(db, (s) => { try { db.exec(s); } catch (e) {} });

const insC = db.prepare('INSERT INTO customers (name, phone, current_balance) VALUES (?,?,?)');
const insI = db.prepare("INSERT INTO invoices (invoice_number, customer_id, invoice_date, subtotal, net_total, amount_paid, remaining) VALUES (?,?,?,?,?,?,?)");
const insP = db.prepare("INSERT INTO loyalty_ledger (customer_id, kind, points) VALUES (?, 'earn', ?)");

const gold = Number(insC.run('ذهبي', '01000000001', 0).lastInsertRowid);
const vip = Number(insC.run('مميز', '01000000002', 0).lastInsertRowid);
const reg = Number(insC.run('دائم', '01000000003', 0).lastInsertRowid);
const neu = Number(insC.run('جديد', '01000000004', 0).lastInsertRowid);

for (let i = 0; i < 6; i++) insI.run('G-' + i, gold, '2026-12-01', 500, 500, 500, 0);
insP.run(gold, 1200);
for (let i = 0; i < 4; i++) insI.run('V-' + i, vip, '2026-12-02', 300, 300, 300, 0);
insP.run(vip, 600);
for (let i = 0; i < 3; i++) insI.run('R-' + i, reg, '2026-12-03', 200, 200, 200, 0);
insP.run(reg, 150);
insI.run('N-0', neu, '2026-12-04', 100, 100, 100, 0);

ok('التصنيف: جديد/دائم/مميز/ذهبي بالنقاط وعدد الفواتير', () => {
  assert.strictEqual(crm.tierOf(1200, 6), 'gold');
  assert.strictEqual(crm.tierOf(600, 4), 'vip');
  assert.strictEqual(crm.tierOf(150, 3), 'regular');
  assert.strictEqual(crm.tierOf(50, 1), 'new');
  assert.strictEqual(crm.tierLabel('vip'), 'مميز');
});

ok('كل عميل راجع بتصنيفه في نتيجة البحث', () => {
  const rows = crm.searchCustomers(db, { limit: 50 }).rows;
  const by = {};
  rows.forEach((r) => { by[r.name] = r.tier; });
  assert.strictEqual(by['ذهبي'], 'gold');
  assert.strictEqual(by['مميز'], 'vip');
  assert.strictEqual(by['دائم'], 'regular');
  assert.strictEqual(by['جديد'], 'new');
});

ok('فلتر التصنيف بيرجع التصنيف بس', () => {
  const r = crm.searchCustomers(db, { limit: 50, tier: 'gold' });
  assert.strictEqual(r.total, 1);
  assert.strictEqual(r.rows[0].name, 'ذهبي');
  assert.ok(r.tierCounts.gold >= 1);
});

ok('عملاء بطلوا يجوا: اللي آخر فاتورة قديمة بس', () => {
  const old = Number(insC.run('قديم', '01000000009', 0).lastInsertRowid);
  insI.run('OLD-1', old, '2026-06-01', 300, 300, 100, 200);
  const recent = Number(insC.run('حديث', '01000000010', 0).lastInsertRowid);
  const today = new Date().toISOString().slice(0, 10);
  insI.run('NEW-1', recent, today, 100, 100, 100, 0);
  const r = crm.lapsedCustomers(db, { months: 3 });
  const names = r.rows.map((x) => x.name);
  assert.ok(names.includes('قديم'));
  assert.ok(!names.includes('حديث'));
  assert.ok(r.rows.find((x) => x.name === 'قديم').days_since > 90);
});

ok('أعمار الديون: الفواتير اللي ليها باقي بس، بالتوزيع الصح', () => {
  const a = Number(insC.run('مديون', '01000000011', 0).lastInsertRowid);
  const today = new Date();
  const ago = (d) => { const x = new Date(today.getTime() - d * 86400000); return x.toISOString().slice(0, 10); };
  insI.run('A-30', a, ago(10), 100, 100, 0, 100);
  insI.run('A-60', a, ago(45), 200, 200, 0, 200);
  insI.run('A-90', a, ago(75), 300, 300, 0, 300);
  insI.run('A-90P', a, ago(120), 400, 400, 0, 400);
  const rep = crm.agingReport(db);
  const row = rep.rows.find((x) => x.name === 'مديون');
  assert.strictEqual(row.d30, 100);
  assert.strictEqual(row.d60, 200);
  assert.strictEqual(row.d90, 300);
  assert.strictEqual(row.d90p, 400);
  assert.strictEqual(row.total, 1000);
  assert.ok(rep.totals.total >= 1000);
});

ok('الفواتير المدفوعة بالكامل مش بتظهر في أعمار الديون', () => {
  const rep = crm.agingReport(db);
  assert.ok(!rep.rows.some((x) => x.name === 'ذهبي'));
});

console.log('\n' + pass + ' / 6 passed');
process.exit(pass === 6 ? 0 : 1);
