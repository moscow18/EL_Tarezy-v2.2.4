'use strict';
// Every column this build writes, table by table, taken from a database this
// build created itself.
//
// Why it exists: migrations run once, keyed by a version number. When a column
// is added to an older migration block later, a shop whose database already
// recorded that version never gets the column - and then saving an invoice dies
// with "table invoices has no column named pickup_at". So on every launch we
// compare what the code needs with what the shop's database has, and add what
// is missing.
//
// Additive only: ALTER TABLE ... ADD COLUMN. Nothing is dropped, renamed or
// rewritten, no row is touched, and running it again changes nothing.

const COLUMNS = {
  "advances": [
    ['employee_id', "INTEGER"],
    ['date', "TEXT DEFAULT date('now')"],
    ['notes', "TEXT"],
    ['paid_back', "INTEGER DEFAULT 0"],
    ['shift_id', "INTEGER"]
  ],
  "app_chat": [
    ['from_shop', "INTEGER DEFAULT 0"],
    ['created_at', "TEXT DEFAULT datetime('now')"],
    ['cloud_id', "TEXT"],
    ['client_id', "TEXT"]
  ],
  "app_config": [
    ['value', "TEXT"]
  ],
  "app_sessions": [
    ['employee_id', "INTEGER"],
    ['customer_id', "INTEGER"],
    ['created_at', "TEXT DEFAULT datetime('now')"],
    ['last_seen', "TEXT"]
  ],
  "attendance": [
    ['employee_id', "INTEGER"],
    ['check_in', "TEXT"],
    ['check_out', "TEXT"],
    ['date', "TEXT DEFAULT date('now')"],
    ['late_minutes', "REAL DEFAULT 0"],
    ['extra_minutes', "REAL DEFAULT 0"],
    ['shift_id', "INTEGER"]
  ],
  "audit_log": [
    ['user_id', "INTEGER"],
    ['action', "TEXT"],
    ['table_name', "TEXT"],
    ['record_id', "INTEGER"],
    ['old_value', "TEXT"],
    ['new_value', "TEXT"],
    ['created_at', "TEXT DEFAULT datetime('now')"],
    ['actor_name', "TEXT"],
    ['actor_role', "TEXT"],
    ['note', "TEXT"]
  ],
  "backups": [
    ['file_size_kb', "REAL"],
    ['backup_type', "TEXT DEFAULT '\u064a\u062f\u0648\u064a'"],
    ['created_at', "TEXT DEFAULT datetime('now')"],
    ['cloud_state', "TEXT"],
    ['cloud_error', "TEXT"]
  ],
  "company_settings": [
    ['company_name', "TEXT DEFAULT 'EL-Tarzy'"],
    ['address', "TEXT"],
    ['phone', "TEXT"],
    ['logo_path', "TEXT"],
    ['tax_number', "TEXT"],
    ['receipt_footer', "TEXT DEFAULT '\u0634\u0643\u0631\u0627\u064b \u0644\u0632\u064a\u0627\u0631\u062a\u0643\u0645'"],
    ['receipt_notes', "TEXT"],
    ['show_tailor_name', "INTEGER DEFAULT 1"],
    ['commission_percent_detail', "REAL DEFAULT 50"],
    ['commission_percent_repair', "REAL DEFAULT 33.334"],
    ['show_customer_phone', "INTEGER DEFAULT 1"],
    ['currency', "TEXT DEFAULT '\u062c\u0646\u064a\u0647'"],
    ['prevent_cashier_price_edit', "INTEGER DEFAULT 0"],
    ['cashier_hide_reports', "INTEGER DEFAULT 0"],
    ['cashier_hide_hr', "INTEGER DEFAULT 0"],
    ['cashier_prevent_returns', "INTEGER DEFAULT 0"],
    ['cashier_hide_finance', "INTEGER DEFAULT 0"],
    ['cashier_prevent_discount', "INTEGER DEFAULT 0"],
    ['cashier_prevent_settings', "INTEGER DEFAULT 0"],
    ['paper_width_mm', 'INTEGER DEFAULT 82'],
    ['print_width_mm', 'INTEGER DEFAULT 0'],
    ['wa_phone1', "TEXT DEFAULT ''"],
    ['wa_phone2', "TEXT DEFAULT ''"],
    ['wa_tpl_invoice_confirm', "TEXT DEFAULT ''"],
    ['wa_tpl_order_ready', "TEXT DEFAULT ''"],
    ['wa_tpl_delivered', "TEXT DEFAULT ''"],
    ['wa_tpl_full_payment', "TEXT DEFAULT ''"],
    ['wa_tpl_partial_payment', "TEXT DEFAULT ''"],
    ['admin_wa_phone', "TEXT DEFAULT ''"],
    ['report_save_path', "TEXT DEFAULT ''"],
    ['day_cutoff_hour', "INTEGER DEFAULT 0"],
    ['tailor_change_pin', "TEXT DEFAULT '123456'"],
    ['default_turnaround_hours', "INTEGER DEFAULT 48"],
    ['receipt_printer', "TEXT DEFAULT ''"],
    ['instapay_ipa', "TEXT DEFAULT ''"],
    ['wallet_number', "TEXT DEFAULT ''"],
    ['wallet_name', 'TEXT']
  ],
  "custody": [
    ['employee_id', "INTEGER"],
    ['item_name', "TEXT"],
    ['quantity', "INTEGER DEFAULT 1"],
    ['date_given', "TEXT DEFAULT date('now')"],
    ['date_returned', "TEXT"],
    ['notes', "TEXT"]
  ],
  "customer_accounts": [
    ['created_at', "TEXT DEFAULT datetime('now')"]
  ],
  "customer_notifications": [
    ['invoice_id', "INTEGER"],
    ['title', "TEXT"],
    ['body', "TEXT"],
    ['read', "INTEGER DEFAULT 0"],
    ['created_at', "TEXT DEFAULT datetime('now')"],
    ['cloud_id', "TEXT"]
  ],
  "customers": [
    ['address', "TEXT"],
    ['phone', "TEXT"],
    ['opening_balance', "REAL DEFAULT 0"],
    ['current_balance', "REAL DEFAULT 0"],
    ['created_at', "TEXT DEFAULT datetime('now')"],
    ['points_balance', "INTEGER DEFAULT 0"],
    ['cloud_id', "TEXT"],
    ['phone_norm', "TEXT"]
  ],
  "deductions": [
    ['employee_id', "INTEGER"],
    ['reason', "TEXT"],
    ['date', "TEXT DEFAULT date('now')"]
  ],
  "employees": [
    ['age', "INTEGER"],
    ['phone', "TEXT"],
    ['monthly_salary', "REAL DEFAULT 0"],
    ['work_hours_per_day', "REAL DEFAULT 8"],
    ['job_title', "TEXT"],
    ['hire_date', "TEXT"],
    ['employee_type', "TEXT DEFAULT '\u0645\u0648\u0638\u0641 \u0639\u0627\u062f\u064a'"],
    ['username', "TEXT"],
    ['password', "TEXT"],
    ['is_active', "INTEGER DEFAULT 1"],
    ['commission_percent', "REAL DEFAULT 0"],
    ['salary_type', "TEXT DEFAULT '\u062b\u0627\u0628\u062a'"],
    ['monthly_leave_days', "INTEGER DEFAULT 2"],
    ['created_at', "TEXT DEFAULT datetime('now')"],
    ['app_code', "TEXT"],
    ['app_pin_hash', "TEXT"],
    ['app_access', "INTEGER DEFAULT 0"],
    ['app_last_login', "TEXT"],
    ['app_device_id', "TEXT"],
    ['app_device_label', "TEXT"],
    ['merged_into', "INTEGER"],
    ['merged_at', "TEXT"]
  ],
  "expenses": [
    ['type_id', "INTEGER"],
    ['type_name', "TEXT"],
    ['description', "TEXT"],
    ['employee_id', "INTEGER"],
    ['payment_source', "TEXT DEFAULT '\u0627\u0644\u062e\u0632\u064a\u0646\u0629'"],
    ['date', "TEXT DEFAULT date('now')"],
    ['time', "TEXT DEFAULT time('now')"],
    ['shift_id', "INTEGER"]
  ],
  "incentives": [
    ['employee_id', "INTEGER"],
    ['reason', "TEXT"],
    ['date', "TEXT DEFAULT date('now')"]
  ],
  "invoice_items": [
    ['invoice_id', "INTEGER"],
    ['service_id', "INTEGER"],
    ['category_name', "TEXT"],
    ['service_name', "TEXT"],
    ['barcode', "TEXT"],
    ['sell_price', "REAL"],
    ['quantity', "INTEGER DEFAULT 1"],
    ['item_discount', "REAL DEFAULT 0"],
    ['total', "REAL"],
    ['cloud_id', "TEXT"]
  ],
  "invoice_sequence": [
    ['last_number', "INTEGER DEFAULT 0"],
    ['year', "INTEGER DEFAULT 2026"]
  ],
  "invoices": [
    ['invoice_number', "TEXT"],
    ['customer_id', "INTEGER"],
    ['employee_id', "INTEGER"],
    ['tailor_id', "INTEGER"],
    ['invoice_date', "TEXT DEFAULT date('now')"],
    ['payment_method', "TEXT DEFAULT '\u0646\u0642\u062f\u064a'"],
    ['invoice_type', "TEXT"],
    ['treasury_type', "TEXT DEFAULT '\u0627\u0644\u062e\u0632\u064a\u0646\u0629'"],
    ['subtotal', "REAL DEFAULT 0"],
    ['discount_percent', "REAL DEFAULT 0"],
    ['discount_amount', "REAL DEFAULT 0"],
    ['net_total', "REAL DEFAULT 0"],
    ['amount_paid', "REAL DEFAULT 0"],
    ['remaining', "REAL DEFAULT 0"],
    ['notes', "TEXT"],
    ['status', "TEXT DEFAULT '\u062a\u062d\u062a \u0627\u0644\u0634\u063a\u0644'"],
    ['is_returned', "INTEGER DEFAULT 0"],
    ['shift_id', "INTEGER"],
    ['created_at', "TEXT DEFAULT datetime('now')"],
    ['qr_token', "TEXT"],
    ['is_held', "INTEGER DEFAULT 0"],
    ['ready_at', "TEXT"],
    ['work_started_at', 'TEXT'],
    ['work_started_by', 'INTEGER'],
    ['work_at', "TEXT"],
    ['delivered_at', "TEXT"],
    ['points_earned', "INTEGER DEFAULT 0"],
    ['points_redeemed', "INTEGER DEFAULT 0"],
    ['loyalty_discount', "REAL DEFAULT 0"],
    ['source', "TEXT"],
    ['needs_pricing', "INTEGER DEFAULT 0"],
    ['pickup_at', "TEXT"],
    ['express_percent', "REAL DEFAULT 0"],
    ['express_amount', "REAL DEFAULT 0"],
    ['is_imported', "INTEGER DEFAULT 0"],
    ['tailor_commission_percent', "REAL"],
    ['commission_source', "TEXT"],
    ['import_batch', "TEXT"],
    ['imported_at', "TEXT"],
    ['cloud_id', "TEXT"]
  ],
  "leaves": [
    ['employee_id', "INTEGER"],
    ['leave_date', "TEXT"],
    ['reason', "TEXT"],
    ['approved_by', "INTEGER"],
    ['created_at', "TEXT DEFAULT datetime('now')"]
  ],
  "login_sessions": [
    ['user_id', "INTEGER"],
    ['login_time', "TEXT DEFAULT datetime('now')"],
    ['logout_time', "TEXT"],
    ['ip_or_device', "TEXT"]
  ],
  "loyalty_ledger": [
    ['invoice_id', "INTEGER"],
    ['note', "TEXT"],
    ['created_at', "TEXT DEFAULT datetime('now')"]
  ],
  "loyalty_settings": [
    ['enabled', "INTEGER DEFAULT 1"],
    ['egp_per_point', "REAL DEFAULT 10"],
    ['expiry_months', "INTEGER DEFAULT 12"],
    ['max_discount_percent', "REAL DEFAULT 30"]
  ],
  "partners": [
    ['share_percent', "REAL DEFAULT 0"],
    ['phone', "TEXT"],
    ['opening_balance', "REAL DEFAULT 0"],
    ['notes', "TEXT"]
  ],
  "purchase_items": [
    ['purchase_id', "INTEGER"],
    ['service_id', "INTEGER"],
    ['item_name', "TEXT"],
    ['quantity', "INTEGER"],
    ['unit_cost', "REAL"],
    ['total', "REAL"]
  ],
  "purchases": [
    ['supplier_id', "INTEGER"],
    ['employee_id', "INTEGER"],
    ['purchase_date', "TEXT DEFAULT date('now')"],
    ['total', "REAL DEFAULT 0"],
    ['amount_paid', "REAL DEFAULT 0"],
    ['remaining', "REAL DEFAULT 0"],
    ['notes', "TEXT"]
  ],
  "return_items": [
    ['return_id', "INTEGER"],
    ['invoice_item_id', "INTEGER"],
    ['product_name', "TEXT"],
    ['quantity_returned', "INTEGER DEFAULT 1"],
    ['price_before_discount', "REAL"],
    ['item_discount', "REAL DEFAULT 0"],
    ['price_after_discount', "REAL"],
    ['total', "REAL"]
  ],
  "returns": [
    ['original_invoice_id', "INTEGER"],
    ['employee_id', "INTEGER"],
    ['return_date', "TEXT DEFAULT date('now')"],
    ['total_returned', "REAL DEFAULT 0"],
    ['notes', "TEXT"],
    ['shift_id', "INTEGER"],
    ['created_at', "TEXT DEFAULT datetime('now')"]
  ],
  "revenues": [
    ['description', "TEXT"],
    ['amount', "REAL"],
    ['date', "TEXT DEFAULT date('now')"],
    ['employee_id', "INTEGER"]
  ],
  "salary_payments": [
    ['employee_id', "INTEGER"],
    ['month', "TEXT"],
    ['gross_salary', "REAL"],
    ['total_advances', "REAL DEFAULT 0"],
    ['deductions', "REAL DEFAULT 0"],
    ['incentives', "REAL DEFAULT 0"],
    ['net_salary', "REAL"],
    ['paid_date', "TEXT DEFAULT date('now')"],
    ['paid_by', "INTEGER"]
  ],
  "service_categories": [
    ['created_at', "TEXT DEFAULT datetime('now')"]
  ],
  "services": [
    ['category_id', "INTEGER"],
    ['barcode', "TEXT"],
    ['sell_price', "REAL DEFAULT 0"],
    ['cost_price', "REAL DEFAULT 0"],
    ['created_at', "TEXT DEFAULT datetime('now')"]
  ],
  "shifts": [
    ['employee_id', "INTEGER"],
    ['user_id', "INTEGER"],
    ['start_time', "TEXT DEFAULT datetime('now')"],
    ['opening_cash', "REAL DEFAULT 0"],
    ['end_time', "TEXT"],
    ['expected_cash', "REAL"],
    ['actual_cash_counted', "REAL"],
    ['cash_difference', "REAL"],
    ['vodafone_cash_expected', "REAL DEFAULT 0"],
    ['vodafone_cash_actual', "REAL DEFAULT 0"],
    ['total_sales', "REAL DEFAULT 0"],
    ['total_returns', "REAL DEFAULT 0"],
    ['total_expenses', "REAL DEFAULT 0"],
    ['invoice_count', "INTEGER DEFAULT 0"],
    ['status', "TEXT DEFAULT '\u0645\u0641\u062a\u0648\u062d'"],
    ['notes', "TEXT"],
    ['closed_by_user_id', "INTEGER"],
    ['instapay_cash_expected', "REAL DEFAULT 0"],
    ['instapay_cash_actual', "REAL DEFAULT 0"]
  ],
  "suppliers": [
    ['phone', "TEXT"],
    ['address', "TEXT"],
    ['opening_balance', "REAL DEFAULT 0"],
    ['current_balance', "REAL DEFAULT 0"],
    ['created_at', "TEXT DEFAULT datetime('now')"]
  ],
  "sync_config": [
    ['value', "TEXT"]
  ],
  "sync_guard": [
    ['suppress', "INTEGER DEFAULT 0"]
  ],
  "sync_queue": [
    ['created_at', "TEXT DEFAULT datetime('now')"]
  ],
  "sync_state": [
    ['last_pull_cursor', "INTEGER DEFAULT 0"],
    ['last_push_seq', "INTEGER DEFAULT 0"],
    ['last_sync_at', "TEXT"],
    ['last_error', "TEXT"],
    ['backfill_done', "INTEGER DEFAULT 0"]
  ],
  "treasury": [
    ['type', "TEXT"],
    ['description', "TEXT"],
    ['amount', "REAL"],
    ['balance_after', "REAL"],
    ['date', "TEXT DEFAULT date('now')"],
    ['time', "TEXT DEFAULT time('now')"],
    ['treasury_type', "TEXT DEFAULT '\u0627\u0644\u062e\u0632\u064a\u0646\u0629'"],
    ['shift_id', "INTEGER"]
  ],
  "users": [
    ['employee_id', "INTEGER"],
    ['role', "TEXT DEFAULT 'cashier'"],
    ['is_active', "INTEGER DEFAULT 1"],
    ['last_login', "TEXT"],
    ['created_at', "TEXT DEFAULT datetime('now')"]
  ],
  "whatsapp_messages": [
    ['wa_message_id', "TEXT"],
    ['sender_name', "TEXT"],
    ['message_type', "TEXT DEFAULT 'text'"],
    ['message_body', "TEXT"],
    ['media_url', "TEXT"],
    ['status', "TEXT DEFAULT 'received'"],
    ['is_read', "INTEGER DEFAULT 0"],
    ['created_at', "DATETIME DEFAULT CURRENT_TIMESTAMP"]
  ],
  "whatsapp_settings": [
    ['provider', "TEXT DEFAULT 'web_js'"],
    ['wa_phone_number_id', "TEXT"],
    ['wa_access_token', "TEXT"],
    ['wa_business_account_id', "TEXT"],
    ['wa_api_version', "TEXT DEFAULT 'v20.0'"],
    ['web_session_client_id', "TEXT DEFAULT 'el-tarzy-whatsapp'"],
    ['web_session_path', "TEXT"],
    ['is_active', "INTEGER DEFAULT 1"],
    ['updated_at', "DATETIME DEFAULT CURRENT_TIMESTAMP"],
    ['webhook_port', "INTEGER DEFAULT 3000"],
    ['webhook_verify_token', "TEXT DEFAULT 'eltarzy_wa_token'"],
    ['webhook_custom_url', "TEXT DEFAULT ''"],
    ['webhook_auto_tunnel', "INTEGER DEFAULT 1"]
  ],
  "whatsapp_template_map": [
    ['language_code', "TEXT DEFAULT 'ar'"]
  ]
};

function ensureColumns(db, log) {
  const added = [];
  const note = typeof log === 'function' ? log : function () {};
  for (const table of Object.keys(COLUMNS)) {
    let have;
    try { have = db.prepare('PRAGMA table_info(' + table + ')').all(); } catch (e) { continue; }
    if (!have || !have.length) continue;   // table missing entirely: CREATE TABLE owns that
    const names = new Set(have.map(function (c) { return c.name; }));
    for (const col of COLUMNS[table]) {
      if (names.has(col[0])) continue;
      try {
        db.exec('ALTER TABLE ' + table + ' ADD COLUMN ' + col[0] + ' ' + col[1]);
        added.push(table + '.' + col[0]);
        note('added missing column ' + table + '.' + col[0]);
      } catch (e) {
        note('could not add ' + table + '.' + col[0] + ': ' + e.message);
      }
    }
  }
  return added;
}

module.exports = { ensureColumns, COLUMNS };
