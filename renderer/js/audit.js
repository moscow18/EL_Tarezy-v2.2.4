'use strict';

// سجل العمليات — قراءة فقط. الصفحة دي مفيهاش أي طريق للتعديل أو المسح،
// وقاعدة البيانات نفسها بترفض الاتنين لو حد حاول من مكان تاني.

const ACTION_LABELS = {
  apply_discount: 'خصم على فاتورة',
  open_shift: 'فتح شيفت',
  close_shift: 'قفل شيفت',
  change_price: 'تعديل سعر',
  create_user: 'إضافة مستخدم',
  toggle_user: 'تفعيل / تعطيل مستخدم',
  reset_password: 'تغيير كلمة مرور',
  change_role: 'تغيير صلاحية',
  update_settings: 'تعديل الإعدادات',
  pay_salary: 'صرف مرتب',
  reverse_salary: 'إلغاء صرف مرتب',
  reverse_payment: 'إرجاع دفعة',
  save_return: 'مرتجع',
  change_invoice_tailor: 'تغيير خياط فاتورة',
  update_tailor_change_pin: 'تغيير رمز الخياط',
  update_tailor_pin: 'تغيير رمز الخياط',
  db_run: 'تعديل مباشر',
  'db:run': 'تعديل مباشر',
  selective_reset: 'تصفير بيانات',
  create_invoice: 'إنشاء فاتورة',
  delete_invoice: 'حذف فاتورة',
  add_expense: 'تسجيل مصروف',
  delete_expense: 'حذف مصروف',
  add_revenue: 'تسجيل إيراد',
  add_advance: 'تسجيل سلفة',
  import_customers: 'استيراد عملاء',
  auto_backup: 'نسخة احتياطية تلقائية',
  restore_backup: 'استرجاع نسخة احتياطية',
  commission_percents: 'تعديل نسب العمولة',
  scan_invoice: 'مسح كود طلب',
  update_invoice_status: 'تغيير حالة فاتورة',
  change_invoice_tailor: 'تغيير خياط فاتورة',
  delete_customer: 'حذف عميل',
  edit_customer: 'تعديل عميل',
  create_customer: 'إضافة عميل',
  price_invoice: 'تسعير فاتورة',
  hold_invoice: 'تعليق فاتورة',
  recall_invoice: 'استرجاع فاتورة معلقة',
  collect_debt: 'تحصيل آجل',
  reverse_collection: 'إلغاء تحصيل',
  close_day: 'إقفال اليوم',
  pay_advance: 'خصم سلفة',
  delete_return: 'حذف مرتجع'
};

const MONEY_ACTIONS = { apply_discount: 1, reverse_payment: 1, pay_salary: 1, reverse_salary: 1, save_return: 1, change_price: 1 };

const ROLE_AR = { owner: 'مالك', admin: 'مالك', manager: 'مدير', cashier: 'كاشير', craftsman: 'خياط' };

function actionLabel(a) {
  if (!a) return '—';
  if (ACTION_LABELS[a]) return ACTION_LABELS[a];
  // مفتاح مش معروف: بنشيل الشرطات ونكبّر أول حرف بدل ما يطلع زي ما هو في الكود
  const t = String(a).replace(/[_:]+/g, ' ').trim();
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : '—';
}

function fmtWhen(v) {
  if (!v) return '—';
  // stored as 'YYYY-MM-DD HH:MM:SS' in local time
  const s = String(v).replace('T', ' ');
  // his rule: dates are dd/mm/yyyy, times 24-hour
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})[ ]?(\d{2}:\d{2})?/);
  if (!m) return s.slice(0, 16);
  // isolate each run so the RTL page does not reorder the numbers
  return `<span dir="ltr">${m[3]}/${m[2]}/${m[1]}</span>` + (m[4] ? `  <span dir="ltr">${m[4]}</span>` : '');
}

function detailText(oldV, newV) {
  const pick = (raw) => {
    if (!raw) return null;
    try { return JSON.parse(raw); } catch (e) { return raw; }
  };
  const nv = pick(newV);
  const ov = pick(oldV);
  const parts = [];
  const add = (obj, tag) => {
    if (!obj || typeof obj !== 'object') return;
    Object.keys(obj).forEach(k => {
      const v = obj[k];
      if (v === null || v === undefined || v === '') return;
      const label = {
        discount_amount: 'قيمة الخصم', discount_percent: 'نسبة الخصم', net_total: 'الصافي',
        opening_cash: 'عهدة افتتاحية', expected_cash: 'المتوقع كاش', actual_cash: 'الفعلي كاش',
        expected_vodafone: 'المتوقع فودافون', actual_vodafone: 'الفعلي فودافون',
        expected_instapay: 'المتوقع إنستا باي', actual_instapay: 'الفعلي إنستا باي',
        cash_difference: 'الفرق', role: 'الدور', username: 'المستخدم', is_active: 'مفعّل',
        sql: 'الأمر', amount: 'المبلغ', month: 'الشهر',
        status: 'الحالة', description: 'البيان', category: 'النوع', expense_type: 'نوع المصروف',
        employee_id: 'الموظف', customer_id: 'العميل', invoice_id: 'الفاتورة', phone: 'التليفون',
        name: 'الاسم', notes: 'ملاحظات', treasury_type: 'الخزنة', file_name: 'الملف',
        returned: 'المرتجع', reason: 'السبب', count: 'العدد', total: 'الإجمالي'
      }[k] || k;
      parts.push((tag ? tag + ' ' : '') + label + ': ' + String(v).slice(0, 120));
    });
  };
  if (ov) add(ov, 'قبل');
  if (nv) add(nv, 'بعد');
  if (!parts.length && typeof nv === 'string') parts.push(String(nv).slice(0, 200));
  return parts.join(' · ') || '—';
}

async function loadFacets() {
  try {
    const res = await window.audit.facets();
    if (!res || !res.success) return;
    const d = res.data;
    const person = document.getElementById('fPerson');
    person.innerHTML = '<option value="">الكل</option>' + (d.people || [])
      .map(p => `<option value="${p.id}">${(p.name || p.username || '')} — ${ROLE_AR[p.role] || p.role || ''}</option>`).join('');
    const act = document.getElementById('fAction');
    act.innerHTML = '<option value="">الكل</option>' + (d.actions || [])
      .map(a => `<option value="${a.action}">${actionLabel(a.action)} (${a.n})</option>`).join('');
  } catch (e) { /* the list stays empty and the table still works */ }
}

async function loadAudit() {
  const tbody = document.getElementById('auditBody');
  const filters = {
    from: document.getElementById('fFrom').value || null,
    to: document.getElementById('fTo').value || null,
    userId: document.getElementById('fPerson').value || null,
    action: document.getElementById('fAction').value || null,
    q: document.getElementById('fQ').value.trim() || null,
    limit: 500
  };
  tbody.innerHTML = '<tr><td colspan="6" class="empty">جاري التحميل...</td></tr>';
  const res = await window.audit.list(filters);
  if (!res || !res.success) {
    tbody.innerHTML = `<tr><td colspan="6" class="empty">${(res && res.error) || 'تعذر تحميل السجل'}</td></tr>`;
    document.getElementById('auditCount').textContent = '';
    return;
  }
  const rows = res.data.rows || [];
  document.getElementById('auditCount').textContent = rows.length
    ? `بيظهر ${rows.length} من ${res.data.total} حركة`
    : '';
  const setFoot = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
  setFoot('footShown', rows.length);
  setFoot('footTotal', res.data.total || 0);
  setFoot('footAt', new Date().toLocaleTimeString('ar-EG-u-nu-latn', { hour: '2-digit', minute: '2-digit' }));
  if (!rows.length) {
    tbody.innerHTML = '<tr><td colspan="6" class="empty">مفيش حركات في الفترة دي</td></tr>';
    return;
  }
  tbody.innerHTML = rows.map(r => {
    const money = MONEY_ACTIONS[r.action] ? ' act-money' : '';
    return `<tr>
      <td class="when">${fmtWhen(r.created_at)}</td>
      <td class="who">${r.actor || '—'}</td>
      <td><span class="role-tag">${ROLE_AR[r.role] || r.role || '—'}</span></td>
      <td class="act${money}">${actionLabel(r.action)}</td>
      <td class="det">${detailText(r.old_value, r.new_value)}</td>
      <td class="note">${r.note || ''}</td>
    </tr>`;
  }).join('');
}

function resetFilters() {
  document.getElementById('fFrom').value = '';
  document.getElementById('fTo').value = '';
  document.getElementById('fPerson').value = '';
  document.getElementById('fAction').value = '';
  document.getElementById('fQ').value = '';
  loadAudit();
}

function goBack() {
  if (typeof navigate === 'function') navigate('main-dashboard.html');
  else location.href = 'main-dashboard.html';
}

document.addEventListener('DOMContentLoaded', () => {
  // Last 7 days by default: the question is almost always "what happened lately".
  const today = new Date();
  const weekAgo = new Date(today.getTime() - 6 * 24 * 3600 * 1000);
  const iso = (d) => d.toISOString().slice(0, 10);
  document.getElementById('fFrom').value = iso(weekAgo);
  document.getElementById('fTo').value = iso(today);
  loadFacets();
  loadAudit();
  ['fFrom', 'fTo', 'fPerson', 'fAction'].forEach(id => {
    document.getElementById(id).addEventListener('change', loadAudit);
  });
  document.getElementById('fQ').addEventListener('keydown', (e) => { if (e.key === 'Enter') loadAudit(); });
});
