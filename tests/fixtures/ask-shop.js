// محل تجريبي كامل لاختبار «اسأل نظامك»: كل جدول فيه بيانات فيه هنا، والأرقام
// متظبطة عشان كل إجابة تتحسب بالإيد في الاختبار.
'use strict';

const fs = require('fs');
const path = require('path');

const TODAY = '2026-12-21';
const YEST = '2026-12-20';
const D2 = '2026-12-19';
const D3 = '2026-12-18';
const MONTH_START = '2026-12-01';
const LAST_MONTH = '2026-11-15';

function build(Database, root) {
  const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'elt-ask-fx-'));
  const db = new Database(path.join(dir, 'el-tarzy.db'));
  db.pragma('foreign_keys = ON');
  db.exec(fs.readFileSync(path.join(root, 'database/schema.sql'), 'utf8'));
  require(path.join(root, 'database/ensure-columns.js')).ensureColumns(db, () => {});
  // جداول V14 (شات العملاء، النقاط) بتتعمل في migrate مش في schema.sql
  const runSafe = (sql) => { try { db.exec(sql); } catch (e) {} };
  require(path.join(root, 'database/redesign-v14.js')).migrate(db, runSafe);

  db.prepare("INSERT INTO company_settings (id, company_name) VALUES (1, 'محل الترزي')").run();

  const cust = (name, phone, created) => db.prepare('INSERT INTO customers (name, phone, created_at, points_balance) VALUES (?,?,?,?)')
    .run(name, phone, created || '2026-12-01 10:00:00', 0).lastInsertRowid;
  const A = cust('أحمد سامي', '01001234567');
  const B = cust('محمود عبد العال', '01123456789');
  const C = cust('مصطفى كامل', '01234567890', '2026-12-05 10:00:00');
  const D = cust('هشام الشريف', '01098765432', '2026-09-01 10:00:00');
  db.prepare('UPDATE customers SET points_balance = 250 WHERE id = ?').run(A);
  db.prepare('UPDATE customers SET points_balance = 400 WHERE id = ?').run(B);

  const emp = (name, type, salary, active) => db.prepare('INSERT INTO employees (name, job_title, employee_type, is_active, monthly_salary) VALUES (?,?,?,?,?)')
    .run(name, type === 'خياط' ? 'خياط' : type, type, active === undefined ? 1 : active, salary).lastInsertRowid;
  const T1 = emp('عم صابر', 'خياط', 4000);
  const T2 = emp('محمد عبد الرحمن', 'خياط', 3500);
  const E3 = emp('سيد إبراهيم', 'موظف عادي', 3000);

  const cat = db.prepare('INSERT INTO service_categories (name) VALUES (?)').run('تعديلات').lastInsertRowid;
  const svc = (name, price, cost) => db.prepare('INSERT INTO services (category_id, name, sell_price, cost_price) VALUES (?,?,?,?)')
    .run(cat, name, price, cost).lastInsertRowid;
  svc('تعديل بدلة', 280, 60);
  const S2 = svc('قميص', 480, 120);
  svc('بدلة كاملة', 2600, 900);

  const inv = (o) => {
    const id = db.prepare(`INSERT INTO invoices
      (invoice_number, customer_id, tailor_id, invoice_date, net_total, amount_paid, remaining,
       status, is_returned, is_held, needs_pricing, ready_at, delivered_at, pickup_at, express_percent)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      o.num, o.customer_id, o.tailor_id || null, o.date, o.net_total, o.paid, o.remaining,
      o.status, o.returned || 0, o.held || 0, o.pricing || 0,
      o.ready_at || null, o.delivered_at || null, o.pickup_at || null, o.express || 0).lastInsertRowid;
    db.prepare('INSERT INTO invoice_items (invoice_id, service_id, service_name, sell_price, quantity, total) VALUES (?,?,?,?,1,?)')
      .run(id, o.service_id || S2, o.item || 'قميص', o.net_total, o.net_total);
    return id;
  };

  // النهاردة
  inv({ num: 'INV-1', customer_id: A, tailor_id: T1, date: TODAY, net_total: 1000, paid: 1000, remaining: 0, status: 'تم التسليم', delivered_at: TODAY + ' 12:00:00', item: 'بدلة كاملة', service_id: S2 });
  inv({ num: 'INV-2', customer_id: B, tailor_id: T2, date: TODAY, net_total: 500, paid: 200, remaining: 300, status: 'تحت الشغل', pickup_at: TODAY + ' 18:00:00' });
  inv({ num: 'INV-3', customer_id: C, date: TODAY, net_total: 0, paid: 0, remaining: 0, status: 'تحت الشغل', held: 1, pricing: 1, item: 'قميص' });
  inv({ num: 'INV-4', customer_id: C, date: TODAY, net_total: 900, paid: 900, remaining: 0, status: 'تم التسليم', returned: 1, delivered_at: TODAY + ' 09:00:00' });
  // امبارح: جاهز للاستلام
  inv({ num: 'INV-5', customer_id: A, tailor_id: T1, date: YEST, net_total: 800, paid: 800, remaining: 0, status: 'في انتظار الاستلام', ready_at: YEST + ' 09:00:00', pickup_at: YEST + ' 10:00:00' });
  // من 3 أيام: متأخر
  inv({ num: 'INV-6', customer_id: B, tailor_id: T2, date: D3, net_total: 700, paid: 0, remaining: 700, status: 'تحت الشغل', pickup_at: D2 + ' 17:00:00', express: 20 });
  // الشهر اللي فات
  inv({ num: 'INV-7', customer_id: D, tailor_id: T1, date: LAST_MONTH, net_total: 1500, paid: 1500, remaining: 0, status: 'تم التسليم', delivered_at: LAST_MONTH + ' 12:00:00' });

  const exp = (type, amount, date) => db.prepare('INSERT INTO expenses (type_name, amount, date) VALUES (?,?,?)').run(type, amount, date);
  exp('قماش', 300, TODAY);
  exp('بوفيه', 100, TODAY);
  exp('كهرباء', 250, YEST);
  db.prepare('INSERT INTO revenues (description, amount, date) VALUES (?,?,?)').run('بيع قماش قديم', 200, TODAY);

  db.prepare('INSERT INTO advances (employee_id, amount, date) VALUES (?,?,?)').run(T1, 500, TODAY);
  db.prepare('INSERT INTO advances (employee_id, amount, date) VALUES (?,?,?)').run(T2, 300, LAST_MONTH);
  db.prepare('INSERT INTO deductions (employee_id, amount, reason, date) VALUES (?,?,?,?)').run(E3, 100, 'تأخير', TODAY);
  db.prepare('INSERT INTO incentives (employee_id, amount, reason, date) VALUES (?,?,?,?)').run(T1, 250, 'شغل زيادة', TODAY);
  db.prepare('INSERT INTO salary_payments (employee_id, month, gross_salary, net_salary, paid_date) VALUES (?,?,?,?,?)').run(T2, '2026-12', 3500, 3200, TODAY);

  db.prepare('INSERT INTO attendance (employee_id, check_in, date, late_minutes) VALUES (?,?,?,?)').run(T1, TODAY + ' 09:00', TODAY, 0);
  db.prepare('INSERT INTO attendance (employee_id, check_in, date, late_minutes) VALUES (?,?,?,?)').run(T2, TODAY + ' 10:20', TODAY, 50);
  db.prepare('INSERT INTO leaves (employee_id, leave_date, reason) VALUES (?,?,?)').run(E3, TODAY, 'ظروف');
  db.prepare('INSERT INTO custody (employee_id, item_name, quantity, date_given) VALUES (?,?,?,?)').run(T1, 'ماكينة أوفر', 1, D3);

  const sup = db.prepare('INSERT INTO suppliers (name, phone, current_balance) VALUES (?,?,?)').run('مورد القماش', '01000000000', 1200).lastInsertRowid;
  db.prepare('INSERT INTO purchases (supplier_id, purchase_date, total, amount_paid, remaining) VALUES (?,?,?,?,?)').run(sup, TODAY, 2000, 800, 1200);

  db.prepare("INSERT INTO treasury (type, description, amount, date, treasury_type) VALUES ('إيراد','مبيعات',500,?,'الخزينة')").run(TODAY);
  db.prepare("INSERT INTO treasury (type, description, amount, date, treasury_type) VALUES ('مصروف','بوفيه',100,?,'الخزينة')").run(TODAY);
  db.prepare("INSERT INTO treasury (type, description, amount, date, treasury_type) VALUES ('إيراد','فودافون',300,?,'فودافون كاش')").run(TODAY);

  db.prepare("INSERT INTO shifts (start_time, status, opening_cash, expected_cash, actual_cash_counted, cash_difference, total_sales, invoice_count) VALUES (?,?,?,?,?,?,?,?)")
    .run(TODAY + ' 09:00:00', 'مغلق', 500, 900, 850, -50, 1200, 4);

  db.prepare("INSERT INTO audit_log (action, table_name, actor_name, created_at) VALUES (?,?,?,?)").run('تعديل فاتورة', 'invoices', 'مدير النظام', TODAY + ' 11:00:00');
  db.prepare("INSERT INTO backups (file_name, file_path, file_size_kb, backup_type, created_at) VALUES (?,?,?,?,?)").run('el-tarzy-2026-12-21.db', 'C:/b', 512, 'تلقائي', TODAY + ' 02:00:00');

  db.prepare("INSERT INTO app_chat (customer_id, from_shop, body, created_at) VALUES (?,?,?,?)").run(A, 0, 'الطلب جاهز؟', TODAY + ' 10:00:00');
  db.prepare("INSERT INTO app_chat (customer_id, from_shop, body, created_at) VALUES (?,?,?,?)").run(A, 1, 'لسه شغل', TODAY + ' 10:05:00');
  db.prepare("INSERT INTO app_chat (customer_id, from_shop, body, created_at) VALUES (?,?,?,?)").run(A, 0, 'طيب امتى؟', TODAY + ' 10:10:00');

  db.prepare('INSERT INTO returns (original_invoice_id, return_date, total_returned) VALUES (?,?,?)')
    .run(db.prepare("SELECT id FROM invoices WHERE invoice_number='INV-4'").get().id, TODAY, 900);

  return { db, ids: { A, B, C, D, T1, T2, E3, S2, sup } };
}

module.exports = { build, TODAY, YEST, D2, D3, MONTH_START, LAST_MONTH };
