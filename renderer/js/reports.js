/* display-only: dd/mm/yyyy */
function dmy(v){ const m=String(v||'').match(/^(\d{4})-(\d{2})-(\d{2})/); return m? m[3]+'/'+m[2]+'/'+m[1] : (v||''); }

try { window.__sk14Hold && window.__sk14Hold(); } catch (e) {}

function fmt(n){ const v = Number(n); if(!Number.isFinite(v)) return '—'; return v.toLocaleString('en-US', {minimumFractionDigits:2, maximumFractionDigits:2}); }

// The one badge shape used for every invoice state on this screen and in the
// cashier's list: same box, same padding, one line, only the tone differs.
// inline-block + nowrap is what keeps the fill in one piece when the cell is
// narrow; a plain inline span splits across two lines and paints each fragment.
// The state reads as words, not as a coloured pill: the shop called the
// coloured badges AI-looking and asked for them gone from every page.
var STATUS_TAG_BASE = 'display:inline-block;white-space:nowrap;vertical-align:middle;padding:0;border-radius:0;font-weight:500;line-height:1.25;font-size:12px;color:var(--ink-2);';
var STATUS_TAG_TONE = {
  'استلام الطلب': 'color:var(--ink-2);',
  'تحت الشغل': 'color:var(--ink-2);',
  'في انتظار الاستلام': 'color:var(--ink);',
  'تم التسليم': 'color:var(--ok);'
};
function statusTagStyle(status) {
  return STATUS_TAG_BASE + (STATUS_TAG_TONE[String(status || '').trim()] || 'color:var(--ink-2);');
}

// ─── Live ────────────────────────────────────────────────────────────────────
// Whatever tab is open re-runs itself when the cloud says something changed.
if (window.onCloudChange) {
  window.onCloudChange(function () {
    var on = document.querySelector('.rpt-tab.active');
    var name = on ? (on.getAttribute('onclick') || '') : '';
    if (name.indexOf("'sales'") >= 0) loadSalesReport();
    else if (name.indexOf("'purchases'") >= 0) loadPurchasesReport();
    else if (name.indexOf("'shifts'") >= 0) loadShiftsReport();
  });
}

// ─── Tabs ────────────────────────────────────────────────────────────────────
function switchTab(tabId, btn) {
  document.querySelectorAll('.rpt-tab').forEach(t => t.classList.remove('active'));
  btn.classList.add('active');
  
  document.querySelectorAll('.rpt-section').forEach(s => s.classList.remove('active'));
  document.getElementById('sec-' + tabId).classList.add('active');
  
  if(tabId === 'sales') loadSalesReport();
  if(tabId === 'purchases') loadPurchasesReport();
  if(tabId === 'shifts') loadShiftsReport();
  if(tabId === 'income') loadIncomeStatement();
}

// ─── Date Init ────────────────────────────────────────────────────────────────
const today = getLocalISODate();
const firstDay = today.slice(0,7) + '-01';

document.getElementById('salesFrom').value = firstDay;
document.getElementById('salesTo').value = today;
document.getElementById('purFrom').value = firstDay;
document.getElementById('purTo').value = today;
document.getElementById('shiftFrom').value = firstDay;
document.getElementById('shiftTo').value = today;
document.getElementById('incomeMonth').value = today.slice(0,7);

// ─── Tailors Dropdown ──────────────────────────────────────────────────────────
// Who counts as a خياط: the same rule the rest of the program uses (app access or
// a tailor job title), plus anyone an invoice is already assigned to so an old
// invoice can still be filtered. It used to be "every active employee", which is
// why the manager and the cashier were sitting in the tailor list.
// who counts as a tailor: someone with app access or a tailor job title while
// still active, plus anyone an old invoice is already assigned to. Deactivated
// staff with no invoices drop out, so the picker never shows a stale name.
// the same rule the app already uses for its craftsman list (db: v14:tailorAccessList),
// plus anyone an old invoice is already assigned to, so history stays reachable.
// Deactivated staff with no invoices drop out, so the picker never shows a stale name.
const TAILOR_SQL = `SELECT id, name FROM employees
  WHERE (is_active = 1 AND (employee_type IN ('ترزي','خياط') OR job_title LIKE '%خياط%' OR job_title LIKE '%ترزي%' OR job_title LIKE '%صنايعي%'))
     OR id IN (SELECT DISTINCT tailor_id FROM invoices WHERE tailor_id IS NOT NULL)
  ORDER BY name`;
async function loadTailorsDropdown() {
  const select = document.getElementById('salesTailorFilter');
  if(!select) return;
  const res = await window.db.query(TAILOR_SQL);
  if(res.success && res.data) {
    let options = '<option value="">الكل</option>';
    res.data.forEach(t => options += `<option value="${t.id}">${t.name}</option>`);
    select.innerHTML = options;
  }
}

// نوع الشغل المخزّن على الفاتورة وقت التسعير (تفصيل ٥٠٪ / تصليح ٣٣٪)
function workTypeBadge(r) {
  const wt = String((r && r.commission_work_type) || '');
  if (wt === 'detail') return '<span class="rpt-status static" title="نسبة العمولة ٥٠٪">تفصيل</span>';
  if (wt === 'repair') return '<span class="rpt-status static" title="نسبة العمولة ٣٣٪">تصليح</span>';
  return '<span style="color:var(--ink-3);">—</span>';
}

// ─── Sales Report ─────────────────────────────────────────────────────────────
async function loadSalesReport() {
  const from = document.getElementById('salesFrom').value;
  const to = document.getElementById('salesTo').value;
  const search = document.getElementById('salesSearch').value.trim();
  const statusFilter = document.getElementById('salesStatusFilter')?.value || '';
  const tailorFilter = document.getElementById('salesTailorFilter')?.value || '';
  
  let sql = `SELECT i.*, 
                    c.name as customer_name,
                    e.name as emp_name,
                    t.name as tailor_name,
                    (i.net_total - COALESCE(rr.total_returned, 0)) as dynamic_net_total
             FROM invoices i 
             LEFT JOIN customers c ON i.customer_id = c.id 
             LEFT JOIN employees e ON i.employee_id = e.id
             LEFT JOIN employees t ON i.tailor_id = t.id
             LEFT JOIN (SELECT original_invoice_id, SUM(total_returned) as total_returned FROM returns GROUP BY original_invoice_id) rr ON rr.original_invoice_id = i.id
             WHERE 1=1`;
  const params = [];

  // ─── منطق البحث + التاريخ ──────────────────────────────────────────────────
  // لو البحث برقم فاتورة (أرقام أو يبدأ بحرف/رقم) → ابحث في كل الفواتير بدون قيد التاريخ
  // لو البحث باسم عميل فقط → خلي شرط التاريخ شغال
  const isInvoiceNumberSearch = search && (search.toLowerCase().includes('inv') || /\d/.test(search)); // يحتوي على أرقام أو كلمة inv

  if(search) {
    sql += ` AND (i.invoice_number LIKE ? OR c.name LIKE ?)`;
    params.push(`%${search}%`, `%${search}%`);
  }

  // شرط التاريخ: يُطبَّق دائماً إلا لو كان البحث برقم فاتورة
  if(!isInvoiceNumberSearch) {
    sql += ` AND i.invoice_date BETWEEN ? AND ?`;
    params.push(from || '2000-01-01', to || '2099-12-31');
  }
  
  if(statusFilter === 'غير مسددة') {
    sql += ` AND i.remaining > 0`;
  } else if(statusFilter) {
    sql += ` AND i.status = ?`;
    params.push(statusFilter);
  }

  if(tailorFilter) {
    sql += ` AND i.tailor_id = ?`;
    params.push(tailorFilter);
  }

  sql += ' ORDER BY i.id DESC';
  
  const res = await window.db.query(sql, params);
  const tbody = document.getElementById('salesTableBody');
  
  if(!res.success || !res.data.length) {
    tbody.innerHTML = '<tr><td colspan="15" class="table-empty">لا توجد مبيعات تطابق البحث</td></tr>';
    document.getElementById('salesTotal').textContent = '0.00';
    document.getElementById('salesPaid').textContent = '0.00';
    document.getElementById('salesDelivered').textContent = '0';
    document.getElementById('salesInProgress').textContent = '0';
    document.getElementById('salesAwaiting').textContent = '0';
    if (document.getElementById('salesReceived')) document.getElementById('salesReceived').textContent = '0';
    document.getElementById('salesUnpaidAmount').textContent = '0.00';
    const footEmpty = document.getElementById('salesTotalsFoot');
    if (footEmpty) footEmpty.style.display = 'none';
    try { window.__sk14Ready && window.__sk14Ready(); } catch (e) {}
    return;
  }
  
  const totals = res.data.reduce((s, r) => {
    return {
      t: s.t + (r.dynamic_net_total || 0),
      p: s.p + (r.amount_paid || 0),
      rem: s.rem + (r.remaining || 0),
      delivered: s.delivered + (r.status === 'تم التسليم' ? 1 : 0),
      received: s.received + (r.status === 'استلام الطلب' ? 1 : 0),
      inProgress: s.inProgress + (r.status === 'تحت الشغل' ? 1 : 0),
      awaiting: s.awaiting + (r.status === 'في انتظار الاستلام' ? 1 : 0),
      unpaidAmt: s.unpaidAmt + (r.remaining > 0 ? r.remaining : 0)
    };
  }, { t: 0, p: 0, rem: 0, delivered: 0, received: 0, inProgress: 0, awaiting: 0, unpaidAmt: 0 });
  
  tbody.innerHTML = res.data.map(r => {
    // One badge shape for every state, in the same box: same padding, same
    // height, one line each. Only the tone changes - new work from a craftsman
    // is warm, the two workshop states are quiet, delivered is green.
    const statusBadge = r.is_returned
      ? `<span class="rpt-status static" title="فاتورة مرتجعة - لا يمكن تغيير الحالة">${r.status || 'مرتجع'}</span>`
      : `<span class="rpt-status" onclick="changeInvoiceStatus(${r.id}, '${r.status}', ${r.remaining || 0})"><bdi>${r.status || 'تحت الشغل'}</bdi></span>`;
    return `
      <tr class="${r.is_returned?'is-returned':''}">
        <td class="num" style="font-weight:600;">${r.invoice_number} ${r.is_returned?'<span style="color:var(--ink-3);font-size:11px;">مرتجع</span>':''}</td>
        <td>${dmy(r.invoice_date)}</td>
        <td style="white-space:nowrap;">${r.pickup_at ? fmtPickup(r.pickup_at) : '—'}</td>
        <td>${r.customer_name || 'عميل نقدي'}</td>
        <td><button type="button" class="tailor-chip${r.tailor_name ? '' : ' empty'}" onclick="promptChangeInvoiceTailor(${r.id}, ${r.tailor_id || 'null'}, '${escapeHtml(r.tailor_name || '')}', '${escapeHtml(r.invoice_number)}', ${r.dynamic_net_total || 0})" title="تغيير الخياط المسندة إليه هذه الفاتورة">${r.tailor_name || 'غير محدد'}</button></td>
        <td style="white-space:nowrap;">${workTypeBadge(r)}</td>
        <td>${r.emp_name || '—'}</td>
        <td style="white-space:nowrap;">${statusBadge}</td>
        <td style="color:var(--ink-2);">${r.payment_method}</td>
        <td class="num">${fmt(r.subtotal)}</td>
        <td class="num" style="color:var(--ink-2);">${fmt((r.discount_amount||0) + ((r.subtotal||0)*(r.discount_percent||0)/100))}${Number(r.express_percent) > 0 ? ` <span style="color:var(--ink-3);">+${r.express_percent}%</span>` : ''}</td>
        <td class="num" style="font-weight:600;">${fmt(r.dynamic_net_total)}</td>
        <td class="num"><span>${fmt(r.amount_paid)}</span> <span style="color:var(--ink-3);">/ ${fmt(r.remaining)}</span></td>
        <td><div class="rpt-actions">
          ${r.remaining > 0 && !r.is_returned ? `<button class="rpt-link" onclick="payInvoiceDebt(${r.id}, ${r.remaining})">تسديد</button>` : ''}
          ${(r.amount_paid > 0 && ((typeof hasPerm === 'function' && hasPerm('invoice.return')) || sessionStorage.getItem('elTarzy_role') === 'owner' || sessionStorage.getItem('elTarzy_role') === 'admin')) ? `<button class="rpt-link" onclick="reversePaymentPrompt(${r.id}, ${r.amount_paid})">إرجاع</button>` : ''}
          <button class="rpt-ico" title="طباعة الفاتورة" aria-label="طباعة" onclick='reprintPastInvoice(${JSON.stringify(r).replace(/\\x27/g,"&apos;")})'><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 6 2 18 2 18 9"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="8"/></svg></button>
        </div></td>
      </tr>
    `;
  }).join('');
  
  document.getElementById('salesTotal').textContent = fmt(totals.t);
  document.getElementById('salesPaid').textContent = fmt(totals.p);
  document.getElementById('salesDelivered').textContent = totals.delivered;
  document.getElementById('salesInProgress').textContent = totals.inProgress;
  document.getElementById('salesAwaiting').textContent = totals.awaiting;
  if (document.getElementById('salesReceived')) document.getElementById('salesReceived').textContent = totals.received;
  document.getElementById('salesUnpaidAmount').textContent = fmt(totals.unpaidAmt);
  // صف المجموع تحت الجدول (ثابت، مش بيتوه وسط الصفوف)
  try {
    const foot = document.getElementById('salesTotalsFoot');
    if (foot) {
      const sub = res.data.reduce((a, r) => a + (r.subtotal || 0), 0);
      const disc = res.data.reduce((a, r) => a + (r.discount_amount || 0) + ((r.subtotal || 0) * (r.discount_percent || 0) / 100), 0);
      const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
      set('footSubtotal', fmt(sub));
      set('footDiscount', fmt(disc));
      set('footNet', fmt(totals.t));
      set('footPaidRemaining', fmt(totals.p) + ' / ' + fmt(totals.rem));
      foot.style.display = '';
    }
  } catch (e) {}
  try { window.__sk14Ready && window.__sk14Ready(); } catch (e) {}
}

async function changeInvoiceStatus(id, currentStatus, remainingAmount) {
  const { value: newStatus } = await Swal.fire({
    title: 'تغيير حالة الفاتورة',
    input: 'select',
    inputOptions: {
      'استلام الطلب': 'استلام الطلب',
      'تحت الشغل': 'تحت الشغل',
      'في انتظار الاستلام': 'في انتظار الاستلام',
      'تم التسليم': 'تم التسليم'
    },
    inputValue: currentStatus || 'تحت الشغل',
    showCancelButton: true,
    confirmButtonText: 'تغيير',
    cancelButtonText: 'إلغاء',
    inputPlaceholder: 'اختر الحالة'
  });

  if (!newStatus || newStatus === currentStatus) return;

  // لو اختار "تم التسليم" وفيه مبلغ متبقي → اسأله عن الخزنة وسدد أولاً وابعت رسالة واحدة
  if (newStatus === 'تم التسليم' && remainingAmount > 0) {
    const { value: safeType } = await Swal.fire({
      title: `تسديد الباقي (${fmt(remainingAmount)} جنيه)`,
      text: 'يوجد مبلغ متبقي على هذه الفاتورة، اختر خزنة الاستلام:',
      input: 'select',
      inputOptions: {
        'الخزينة': 'الخزنة النقدية',
        'فودافون كاش': 'فودافون كاش',
        'إنستا باي': 'إنستا باي'
      },
      inputValue: 'الخزينة',
      showCancelButton: true,
      confirmButtonText: 'تسديد وتسليم',
      cancelButtonText: 'إلغاء'
    });
    if (!safeType) return; // ألغى
    const payRes = await window.db.payInvoiceRemaining(id, remainingAmount, safeType);
    if (!payRes.success) {
      showToast('خطأ في تسديد المبلغ: ' + payRes.error, 'error');
      return;
    }
    
    // غيّر الحالة
    const res = await window.db.updateInvoiceStatus(id, newStatus);
    if (!res.success) {
      showToast('حدث خطأ: ' + res.error, 'error');
      return;
    }

    showToast('تم التسديد والتسليم بنجاح', 'success');
    loadSalesReport();

    // رسالة مدمجة
    const invRes = await window.db.queryOne(
      `SELECT i.invoice_number, i.amount_paid, c.name as customer_name, c.phone as customer_phone
       FROM invoices i LEFT JOIN customers c ON i.customer_id = c.id WHERE i.id = ?`,
      [id]
    );
    if (invRes.success && invRes.data && invRes.data.customer_phone && invRes.data.customer_phone.trim() !== '' && invRes.data.customer_phone !== 'null') {
      const inv = invRes.data;
      const waStatus = await window.whatsapp.getStatus();
      if (waStatus.ready) {
        const waRes = await window.whatsapp.sendDelivered({
          phone: inv.customer_phone,
          customerName: inv.customer_name || 'عميلنا العزيز',
          invoiceNumber: inv.invoice_number,
        });
        if (!waRes.success) {
          showToast('فشل إرسال واتساب: ' + waRes.error, 'warning');
          console.error('[WhatsApp]', waRes.error);
        }
      }
    }
    return; // خروج لعدم إرسال رسائل أخرى
  }

  // الحالات العادية أو تم التسليم بدون باقي
  const res = await window.db.updateInvoiceStatus(id, newStatus);
  if (!res.success) {
    showToast('حدث خطأ: ' + res.error, 'error');
    return;
  }

  showToast('تم تغيير الحالة بنجاح', 'success');

  // إرسال واتساب حسب الحالة المختارة
  if (newStatus === 'في انتظار الاستلام') {
    await sendReadyWhatsApp(id);
  } else if (newStatus === 'تم التسليم') {
    await sendDeliveredWhatsApp(id);
  }

  loadSalesReport();
}

async function reversePaymentPrompt(invoiceId, amountPaid) {
  const res = await Swal.fire({
    title: 'إرجاع التسديد',
    text: `المبلغ المسدد الحالي هو ${amountPaid} جنيه. ما هو المبلغ الذي تريد إرجاعه؟`,
    input: 'number',
    inputAttributes: { min: 1, max: amountPaid, step: 0.5 },
    inputValue: amountPaid,
    showCancelButton: true,
    confirmButtonText: 'إرجاع',
    cancelButtonText: 'إلغاء'
  });
  if (res.isConfirmed && res.value) {
    const amt = parseFloat(res.value);
    if (amt > 0 && amt <= amountPaid) {
      const dbRes = await window.db.reversePayment(invoiceId, amt);
      if (dbRes.success) {
        showToast('تم إرجاع التسديد بنجاح', 'success');
        loadSalesReport(); // refresh
      } else {
        showToast('خطأ: ' + dbRes.error, 'error');
      }
    } else {
      showToast('مبلغ غير صحيح', 'error');
    }
  }
}

// رسالة "جاهز للاستلام"
async function sendReadyWhatsApp(invoiceId) {
  const invRes = await window.db.queryOne(
    `SELECT i.invoice_number, c.name as customer_name, c.phone as customer_phone
     FROM invoices i LEFT JOIN customers c ON i.customer_id = c.id WHERE i.id = ?`,
    [invoiceId]
  );
  if (!invRes.success || !invRes.data) return;
  const inv = invRes.data;
  if (!inv.customer_phone || inv.customer_phone.trim() === '' || inv.customer_phone === 'null') {
    showToast('العميل ليس لديه رقم تليفون - لم يتم إرسال واتساب', 'warning'); return;
  }
  const waStatus = await window.whatsapp.getStatus();
  if (!waStatus.ready) {
    showToast('واتساب غير متصل — تحقق من الإعدادات', 'warning'); return;
  }
  const res = await window.whatsapp.sendOrderReady({
    phone: inv.customer_phone,
    customerName: inv.customer_name,
    invoiceNumber: inv.invoice_number,
  });
  if (!res.success) showToast('فشل الإرسال: ' + res.error, 'warning');
}

// رسالة "تم التسليم"
async function sendDeliveredWhatsApp(invoiceId) {
  const invRes = await window.db.queryOne(
    `SELECT i.invoice_number, c.name as customer_name, c.phone as customer_phone
     FROM invoices i LEFT JOIN customers c ON i.customer_id = c.id WHERE i.id = ?`,
    [invoiceId]
  );
  if (!invRes.success || !invRes.data) return;
  const inv = invRes.data;
  if (!inv.customer_phone || inv.customer_phone.trim() === '' || inv.customer_phone === 'null') return;
  const waStatus = await window.whatsapp.getStatus();
  if (!waStatus.ready) return;
  const res = await window.whatsapp.sendDelivered({
    phone: inv.customer_phone,
    customerName: inv.customer_name,
    invoiceNumber: inv.invoice_number,
  });
  if (!res.success) {
    showToast('فشل إرسال واتساب: ' + res.error, 'warning');
    console.error('[WhatsApp]', res.error);
  }
}

async function payInvoiceDebt(id, maxAmount) {
  const { value: formValues } = await Swal.fire({
    title: 'سداد مديونية الفاتورة',
    html: `
      <div class="form-group" style="text-align:right;">
        <label>المبلغ المتبقي: ${maxAmount} جنيه</label>
        <input id="swal-amount" type="number" class="swal2-input" style="margin: 10px 0; width: 90%;" value="${maxAmount}" max="${maxAmount}" min="0.01" step="0.01">
      </div>
      <div class="form-group" style="text-align:right;">
        <label>إيداع في</label>
        <select id="swal-safe" class="swal2-select" style="display: flex; margin: 10px 0; width: 90%;">
          <option value="الخزينة">الخزنة النقدية</option>
          <option value="فودافون كاش">فودافون كاش</option>
          <option value="إنستا باي">إنستا باي</option>
        </select>
      </div>
    `,
    showCancelButton: true,
    confirmButtonText: 'تسديد',
    cancelButtonText: 'إلغاء',
    preConfirm: () => {
      const amount = document.getElementById('swal-amount').value;
      const safeType = document.getElementById('swal-safe').value;
      if (!amount || amount <= 0) {
        Swal.showValidationMessage('الرجاء إدخال مبلغ صحيح');
        return false;
      }
      if (parseFloat(amount) > maxAmount) {
        Swal.showValidationMessage('المبلغ المدخل أكبر من المتبقي');
        return false;
      }
      return { amount: parseFloat(amount), safeType };
    }
  });

  if (!formValues) return;

  const res = await window.db.payInvoiceRemaining(id, formValues.amount, formValues.safeType);
  if (!res.success) {
    Swal.fire('خطأ', res.error, 'error');
    return;
  }

  // جيب بيانات الفاتورة بعد التسديد لإرسال واتساب
  const invRes = await window.db.queryOne(
    `SELECT i.invoice_number, i.net_total, i.amount_paid, i.remaining,
            c.name as customer_name, c.phone as customer_phone
     FROM invoices i LEFT JOIN customers c ON i.customer_id = c.id WHERE i.id = ?`,
    [id]
  );

  loadSalesReport();

  // إرسال واتساب للعميل
  if (invRes.success && invRes.data && invRes.data.customer_phone &&
      invRes.data.customer_phone !== 'null' && invRes.data.customer_phone.trim() !== '') {

    const inv = invRes.data;
    let waPhone = inv.customer_phone.replace(/\s+/g, '');
    if (waPhone.startsWith('01')) waPhone = '2' + waPhone;
    let cName = inv.customer_name || 'عميلنا العزيز';
    if (cName !== 'عميلنا العزيز' && !cName.startsWith('أ/')) {
      cName = 'أ/ ' + cName;
    }
    const invNum = inv.invoice_number || '—';
    const paidNow = fmt(formValues.amount);
    const totalPaid = fmt(inv.amount_paid);
    const remaining = parseFloat(inv.remaining) || 0;
    const customerMethod = formValues.safeType === 'الخزينة' ? 'نقدي' : 'تحويل';

    const waStatus = await window.whatsapp.getStatus();
    if (waStatus.ready) {
      if (remaining <= 0) {
        await window.whatsapp.sendFullPayment({
          phone: inv.customer_phone,
          customerName: inv.customer_name,
          invoiceNumber: inv.invoice_number,
          paidNow: paidNow,
          paymentMethod: formValues.safeType,
        });
      } else {
        await window.whatsapp.sendPartialPayment({
          phone: inv.customer_phone,
          customerName: inv.customer_name,
          invoiceNumber: inv.invoice_number,
          paidNow: paidNow,
          totalPaid: totalPaid,
          remaining: fmt(remaining),
          paymentMethod: formValues.safeType,
        });
      }
    }
  } else {
    Swal.fire('تم السداد', 'تم تسديد المبلغ بنجاح', 'success');
  }
}


// ─── Purchases Report ─────────────────────────────────────────────────────────
async function loadPurchasesReport() {
  const from = document.getElementById('purFrom').value;
  const to = document.getElementById('purTo').value;
  
  const res = await window.db.query(`
    SELECT p.*, s.name as supplier_name 
    FROM purchases p 
    LEFT JOIN suppliers s ON p.supplier_id = s.id
    WHERE p.purchase_date BETWEEN ? AND ?
    ORDER BY p.id DESC
  `, [from || '2000-01-01', to || '2099-12-31']);
  
  const tbody = document.getElementById('purchasesTableBody');
  
  if(!res.success || !res.data.length) {
    tbody.innerHTML = '<tr><td colspan="6" class="table-empty">لا توجد مشتريات في هذه الفترة</td></tr>';
    document.getElementById('purTotal').textContent = '0.00';
    document.getElementById('purPaid').textContent = '0.00';
    document.getElementById('purRemaining').textContent = '0.00';
    return;
  }
  
  let total = 0, paid = 0, rem = 0;
  
  tbody.innerHTML = res.data.map(r => {
    total += (r.total || 0); paid += (r.amount_paid || 0); rem += (r.remaining || 0);
    return `
      <tr style="border-bottom:1px solid var(--border);">
        <td style="font-weight:700;">${dmy(r.purchase_date)}</td>
        <td>${r.supplier_name || '—'}</td>
        <td style="color:var(--accent); font-weight:700;">${fmt(r.total)}</td>
        <td style="color:var(--success);">${fmt(r.amount_paid)}</td>
        <td style="color:var(--danger);">${fmt(r.remaining)}</td>
        <td>${r.notes || '—'}</td>
      </tr>
    `;
  }).join('');
  
  document.getElementById('purTotal').textContent = fmt(total);
  document.getElementById('purPaid').textContent = fmt(paid);
  document.getElementById('purRemaining').textContent = fmt(rem);
}

// ─── Shifts Report ────────────────────────────────────────────────────────────
async function loadShiftsReport() {
  const from = document.getElementById('shiftFrom').value;
  const to = document.getElementById('shiftTo').value;
  
  const res = await window.db.query(`
    SELECT s.*, e.name as emp_name, date(s.start_time) as shift_date
    FROM shifts s 
    LEFT JOIN employees e ON s.employee_id = e.id
    WHERE date(s.start_time) BETWEEN ? AND ?
    ORDER BY s.id DESC
  `, [from || '2000-01-01', to || '2099-12-31']);
  
  const tbody = document.getElementById('shiftsTableBody');
  if(!res.success || !res.data.length) {
    tbody.innerHTML = '<tr><td colspan="7" class="table-empty">لا توجد شيفتات في هذه الفترة</td></tr>';
    return;
  }
  
  tbody.innerHTML = res.data.map(r => `
    <tr>
      <td style="font-weight:700;">#${r.id}</td>
      <td>${r.shift_date || '—'}</td>
      <td>${r.emp_name || '—'}</td>
      <td>${r.start_time ? r.start_time.split('T').pop()?.split(' ').pop()?.slice(0,5) || r.start_time.slice(11,16) : '—'}</td>
      <td>${r.end_time ? r.end_time.split('T').pop()?.split(' ').pop()?.slice(0,5) || r.end_time.slice(11,16) : '<span style="color:var(--ok);">مفتوح</span>'}</td>
      <td style="color:var(--success);font-weight:700;">${fmt(r.total_sales)}</td>
      <td style="color:var(--danger);font-weight:700;">${fmt(r.total_expenses)}</td>
    </tr>
  `).join('');
}

// ─── Income Statement ─────────────────────────────────────────────────────────
async function loadIncomeStatement() {
  const month = document.getElementById('incomeMonth').value; // YYYY-MM
  if(!month) return;
  
  const startDate = `${month}-01`;
  const endDate = `${month}-31`; // sqlite between handles invalid days gracefully
  
  // Sales
  const salesRes = await window.db.queryOne(`SELECT COALESCE(SUM(net_total),0) as t FROM invoices WHERE invoice_date BETWEEN ? AND ?`, [startDate, endDate]);
  const sales = salesRes.data?.t || 0;
  
  // Other Rev
  const revRes = await window.db.queryOne(`SELECT COALESCE(SUM(amount),0) as t FROM revenues WHERE date BETWEEN ? AND ?`, [startDate, endDate]);
  const otherRev = revRes.data?.t || 0;
  
  // Returns
  const retRes = await window.db.queryOne(`SELECT COALESCE(SUM(total_returned),0) as t FROM returns WHERE return_date BETWEEN ? AND ?`, [startDate, endDate]);
  const returns = retRes.data?.t || 0;
  
  // Expenses and the payroll line. The main process adds the payroll into the
  // expenses total for anyone who may not see pay, so the statement still adds
  // up without showing what anyone earns.
  const costRes = await window.db.costTotals(startDate, endDate, month);
  const expenses = costRes?.data?.expenses || 0;
  const salaries = costRes?.data?.salaries;   // null when pay is not this account's
  
  // COGS (Approximate via items for the period)
  const cogsRes = await window.db.queryOne(`
    SELECT COALESCE(SUM(ii.quantity * s.cost_price),0) as t 
    FROM invoice_items ii 
    JOIN invoices i ON ii.invoice_id = i.id 
    LEFT JOIN services s ON ii.service_id = s.id
    WHERE i.invoice_date BETWEEN ? AND ?
  `, [startDate, endDate]);
  const cogs = cogsRes.data?.t || 0;
  
  const totalRev = sales + otherRev;
  // salaries comes back null for an account that may not see pay (the payroll is
  // already folded into expenses there), and null in a sum turns the whole
  // statement into NaN - which printed as 0.00 and swallowed the net income.
  const totalExp = cogs + returns + expenses + (Number(salaries) || 0);
  const netIncome = totalRev - totalExp;
  
  document.getElementById('inc_sales').textContent = fmt(sales);
  document.getElementById('inc_other_rev').textContent = fmt(otherRev);
  document.getElementById('inc_total_rev').textContent = fmt(totalRev);
  
  document.getElementById('inc_cogs').textContent = fmt(cogs);
  document.getElementById('inc_returns').textContent = fmt(returns);
  document.getElementById('inc_expenses').textContent = fmt(expenses);
  const salEl = document.getElementById('inc_salaries');
  if (salEl) {
    const salRow = salEl.closest('.flex') || salEl.parentElement;
    if (salaries == null) { if (salRow) salRow.style.display = 'none'; }
    else { if (salRow) salRow.style.display = ''; salEl.textContent = fmt(salaries); }
  }
  document.getElementById('inc_total_exp').textContent = fmt(totalExp);
  
  const netEl = document.getElementById('inc_net_income');
  netEl.textContent = fmt(netIncome);
  netEl.style.fontFamily = 'var(--f-fig)';
}

// ─── Cleanup Functions ────────────────────────────────────────────────────────
async function truncateInvoices() {
  const { value: text } = await Swal.fire({
    title: 'حذف الفواتير نهائياً',
    text: 'اكتب كلمة "تأكيد" في المربع أدناه للمتابعة:',
    input: 'text',
    showCancelButton: true,
    confirmButtonColor: '#d33',
    cancelButtonColor: '#111111',
    confirmButtonText: 'تأكيد الحذف',
    cancelButtonText: 'إلغاء'
  });
  if (text !== 'تأكيد') {
    showToast('تم إلغاء العملية','info'); return;
  }
  await window.db.run('DELETE FROM invoice_items',[]);
  await window.db.run('DELETE FROM return_items',[]);
  await window.db.run('DELETE FROM returns',[]);
  await window.db.run('DELETE FROM invoices',[]);
  await window.db.run('UPDATE invoice_sequence SET last_number=0',[]);
  showToast('تم حذف الفواتير وتصفير العداد','success');
}

async function truncateFinance() {
  const { value: text } = await Swal.fire({
    title: 'حذف المالية نهائياً',
    text: 'اكتب كلمة "تأكيد" في المربع أدناه للمتابعة:',
    input: 'text',
    showCancelButton: true,
    confirmButtonColor: '#d33',
    cancelButtonColor: '#111111',
    confirmButtonText: 'تأكيد الحذف',
    cancelButtonText: 'إلغاء'
  });
  if (text !== 'تأكيد') {
    showToast('تم إلغاء العملية','info'); return;
  }
  await window.db.run('DELETE FROM expenses',[]);
  await window.db.run('DELETE FROM revenues',[]);
  await window.db.run('DELETE FROM treasury',[]);
  await window.db.run('DELETE FROM salary_payments',[]);
  // add default treasury back
  await window.db.run(`INSERT INTO treasury (type, description, amount, balance_after, treasury_type) VALUES ('إيراد', 'رصيد افتتاحي', 0, 0, 'الخزينة')`,[]);
  showToast('تم مسح سجلات الخزينة والمصروفات','success');
}

async function reprintPastInvoice(inv) {
  try {
    const itemsRes = await window.db.query('SELECT * FROM invoice_items WHERE invoice_id = ?', [inv.id]);
    inv.items = itemsRes.data || [];
    const settingsRes = await window.db.getSettings();
    const settings = settingsRes.success ? settingsRes.data : {};
    
    // جلب أحدث بيانات الفاتورة للتأكد من الخياط والكاشير
    let tailorName = inv.tailor_name || '';
    let cashierName = inv.emp_name || '';
    if (inv.id) {
      const freshInv = await window.db.queryOne(
        `SELECT i.*, c.name as customer_name, c.phone as customer_phone,
                e.name as cashier_name, t.name as tailor_name
         FROM invoices i
         LEFT JOIN customers c ON i.customer_id = c.id
         LEFT JOIN employees e ON i.employee_id = e.id
         LEFT JOIN employees t ON i.tailor_id = t.id
         WHERE i.id = ?`,
        [inv.id]
      );
      if (freshInv.success && freshInv.data) {
        inv = Object.assign({}, inv, freshInv.data);
        tailorName = freshInv.data.tailor_name || '';
        cashierName = freshInv.data.cashier_name || '';
      }
    }
    
    const itemsRows = inv.items.map((item, i) => `
      <tr style="border-bottom:1px dotted #555;">
        <td style="padding:2px 1px;font-weight:700;">${i + 1}</td>
        <td style="padding:2px 2px;font-weight:700;word-break:break-word;">${item.service_name}</td>
        <td style="text-align:center;padding:2px 1px;font-weight:700;">${item.quantity}</td>
        <td style="text-align:center;padding:2px 1px;font-weight:600;">${fmt(item.sell_price)}</td>
        <td style="text-align:center;padding:2px 1px;font-weight:700;">${fmt(item.total)}</td>
      </tr>
    `).join('');

    const invNum = inv.invoice_number;
    const date = inv.invoice_date;
    const pickupHTML = inv.pickup_at ? `<div style="display:flex;justify-content:space-between;margin-bottom:1px;"><span>الاستلام:</span><span style="font-weight:700;">${typeof fmtPickup === 'function' ? fmtPickup(inv.pickup_at) : inv.pickup_at}</span></div>` : '';
    const expressLabel = Number(inv.express_percent || 0) > 0
      ? `<div style="text-align:center;font-size:11px;font-weight:600;letter-spacing:2px;direction:ltr;margin:2px 0;">EXPRESS</div>` : '';
    const subtotalNum = Number(inv.subtotal || 0);
    const discountNum = Number(inv.discount_amount || 0) + Number(inv.loyalty_discount || 0);
    const subtotal = fmt(subtotalNum);
    const discount = fmt(discountNum);
    const net = fmt(inv.net_total || 0);
    const paid = fmt(inv.amount_paid || 0);
    const remaining = fmt(inv.remaining || 0);
    const cur = settings.currency || 'ج.م';
    const totalQty = inv.items.reduce((s, i) => s + Number(i.quantity || 1), 0);

    const safeLogo = settings.logo_path ? 'file:///' + settings.logo_path.replace(/\\/g, '/') : '';
    // No uploaded logo: the app ships his own traced signboard, so the printed
    // invoice carries the shop's mark instead of a blank line.
    const logoSrc = safeLogo || new URL('assets/el-tarzy-logo.svg', document.baseURI).href;
    const logoHTML = `<div style="text-align:center;margin-bottom:2px;"><img src="${logoSrc}" style="max-width:${safeLogo ? '75%' : '46mm'};max-height:${safeLogo ? '50px' : 'none'};object-fit:contain;"></div>`;
    const contactParts = [settings.address, settings.phone].filter(Boolean);
    const contactHTML = contactParts.length ? `<div style="text-align:center;font-size:9.5px;font-weight:600;line-height:1.25;margin-bottom:2px;">${contactParts.join(' · ')}</div>` : '';

    const hasTailor = tailorName && tailorName.trim() !== '' && tailorName !== 'اختر الخياط...' && tailorName !== 'بدون خياط' && !tailorName.includes('--');
    const tailorHTML = (settings.show_tailor_name && hasTailor) ? `<div style="display:flex;justify-content:space-between;margin-bottom:1px;"><span>الخياط:</span><span style="font-weight:700;">${tailorName}</span></div>` : '';

    let custPhone = inv.customer_phone || '';
    if (!custPhone && inv.customer_id) {
      const custRes = await window.db.queryOne('SELECT phone FROM customers WHERE id=?', [inv.customer_id]);
      custPhone = custRes.data?.phone || '';
    }
    const custLineHTML = `<div style="display:flex;justify-content:space-between;margin-bottom:1px;"><span>العميل: <b>${inv.customer_name || 'عميل نقدي'}</b></span>${custPhone ? `<span dir="ltr" style="font-weight:600;">${custPhone}</span>` : ''}</div>`;

    let qrDataUrl = null;
    try {
      if (inv.id && window.db && window.db.qrDataUrl) {
        const qrRes = await window.db.qrDataUrl(inv.id);
        if (qrRes && qrRes.success) qrDataUrl = qrRes.data;
      }
    } catch (e) {}

    const notesStr = inv.notes || '';
    const invoiceNotesHTML = notesStr ? `<div style="margin-top:3px;font-size:10px;font-weight:600;border:1px dashed #000;padding:2px 4px;line-height:1.25;">ملاحظات: ${notesStr}</div>` : '';
    const settingsNotesHTML = settings.receipt_notes ? `<div style="text-align:center;font-size:9.5px;margin-top:1px;font-weight:600;">${settings.receipt_notes}</div>` : '';
    const discountRowHTML = discountNum > 0
      ? `<div style="display:flex;justify-content:space-between;margin-bottom:1px;"><span>الإجمالي: ${subtotal}</span><span>الخصم: -${discount}</span></div>`
      : '';

    const receiptHTML = `
      <div class="receipt" style="
        width:100%;
        max-width:var(--print-w, 70mm);
        box-sizing:border-box;
        font-family:'IBM Plex Sans Arabic','Tahoma',Arial,sans-serif;
        font-size:10.5px;
        font-weight:600;
        line-height:1.25;
        color:#000;
        direction:rtl;
        padding:0 1mm;
        margin:0;
      ">
        ${logoHTML}
        <div style="text-align:center;font-size:15px;font-weight:700;line-height:1.15;margin-bottom:1px;">${settings.company_name || 'EL-Tarzy'}</div>
        ${expressLabel}
        ${contactHTML}
        <div style="border-top:1px dashed #000;margin:3px 0;"></div>
        <div style="display:flex;justify-content:space-between;margin-bottom:1px;"><span>فاتورة: <b dir="ltr">${invNum}</b></span><span>${date}</span></div>
        ${pickupHTML}
        ${custLineHTML}
        ${tailorHTML}
        <div style="border-top:1px dashed #000;margin:3px 0;"></div>
        <table style="width:100%;border-collapse:collapse;font-size:10px;font-weight:600;table-layout:fixed;line-height:1.22;">
          <colgroup>
            <col style="width:8%;">
            <col style="width:42%;">
            <col style="width:11%;">
            <col style="width:18%;">
            <col style="width:21%;">
          </colgroup>
          <thead><tr style="border-bottom:1.5px solid #000;">
            <th style="text-align:right;padding:2px 1px;font-weight:700;background:#fff !important;color:#000 !important;">#</th>
            <th style="text-align:right;padding:2px 2px;font-weight:700;background:#fff !important;color:#000 !important;">الصنف</th>
            <th style="text-align:center;padding:2px 1px;font-weight:700;background:#fff !important;color:#000 !important;">ك</th>
            <th style="text-align:center;padding:2px 1px;font-weight:700;background:#fff !important;color:#000 !important;">سعر</th>
            <th style="text-align:center;padding:2px 1px;font-weight:700;background:#fff !important;color:#000 !important;">إجمالي</th>
          </tr></thead>
          <tbody>${itemsRows}</tbody>
        </table>
        <div style="border-top:1px dashed #000;margin:3px 0;"></div>
        ${discountRowHTML}
        <div style="display:flex;justify-content:space-between;align-items:center;font-weight:700;font-size:13.5px;border-top:1px solid #000;border-bottom:1px solid #000;padding:2px 0;margin:2px 0;">
          <span>الصافي (${totalQty} ق):</span><span>${net} ${cur}</span>
        </div>
        <div style="display:flex;justify-content:space-between;margin-bottom:1px;"><span>المدفوع: <b>${paid}</b></span><span>الباقي: <b>${remaining} ${cur}</b></span></div>
        ${invoiceNotesHTML}
        ${qrDataUrl ? `<div style="text-align:center;margin:3px 0 2px;"><img src="${qrDataUrl}" style="width:64px;height:64px;display:block;margin:0 auto;"></div>` : ''}
        <div style="border-top:1px dashed #000;margin:3px 0 2px;"></div>
        <div style="text-align:center;font-weight:700;font-size:10.5px;">${settings.receipt_footer || 'شكراً لزيارتكم'}</div>
        ${settingsNotesHTML}
      </div>`;

    Swal.fire({
      title: 'معاينة الطباعة',
      html: `<div style="display:flex;justify-content:center;max-height:400px;overflow-y:auto;background:#fff;padding:10px;border:1px solid #ddd;border-radius:8px;width:100%;max-width:80mm;margin:0 auto;">${receiptHTML}</div>`,
      showCancelButton: true,
      confirmButtonText: 'طباعة الآن',
      cancelButtonText: 'إلغاء',
      confirmButtonColor: '#111111',
      cancelButtonColor: '#d33',
      width: 'auto'
    }).then(async (result) => {
      if (result.isConfirmed) {
        const pw = parseInt(settings.paper_width_mm, 10) || 80;
        const printW = parseInt(settings.print_width_mm, 10) || 0;
        const deviceName = settings.receipt_printer || '';
        if (window.electron && typeof window.electron.printReceipt === 'function') {
          await window.electron.printReceipt({ html: receiptHTML, paperWidthMM: pw, printWidthMM: printW, deviceName });
        } else {
          document.documentElement.style.setProperty('--print-w', (pw <= 58 ? 48 : 70) + 'mm');
          document.getElementById('receiptPrint').innerHTML = receiptHTML;
          await new Promise(r => setTimeout(r, 120));
          await window.electron.print();
          await new Promise(r => setTimeout(r, 500));
        }
      }
    });
  } catch (err) {
    alert('خطأ في الطباعة: ' + err.message);
  }
}

async function factoryReset() {
  const { value: text } = await Swal.fire({
    title: 'تحذير شديد!',
    text: 'هذا سيمسح النظام بالكامل. اكتب "مسح النظام بالكامل" للتأكيد:',
    input: 'text',
    icon: 'warning',
    showCancelButton: true,
    confirmButtonColor: '#d33',
    cancelButtonColor: '#111111',
    confirmButtonText: 'حذف كل شيء',
    cancelButtonText: 'إلغاء'
  });
  if (text !== 'مسح النظام بالكامل') {
    showToast('تم إلغاء العملية','info'); return;
  }
  
  const tables = ['invoice_items','invoices','return_items','returns','attendance','leaves','advances',
    'deductions','incentives','salary_payments','custody','shifts','expenses','revenues','treasury',
    'purchase_items','purchases','customers','suppliers','partners','employees','services'];
    
  for(let t of tables) await window.db.run(`DELETE FROM ${t}`,[]);
  
  await window.db.run('UPDATE invoice_sequence SET last_number=0',[]);
  await window.db.run(`INSERT INTO treasury (type, description, amount, balance_after, treasury_type) VALUES ('إيراد', 'رصيد افتتاحي', 0, 0, 'الخزينة')`,[]);
  
  showToast('تم ضبط المصنع بنجاح','success');
  setTimeout(()=>goBack(), 2000);
}

// ─── Role Check & Quit ────────────────────────────────────────────────────────
async function applyRoleVisibility() {
  const role = sessionStorage.getItem('elTarzy_role');
  const canReset = (typeof hasPerm === 'function' && hasPerm('reset.factory')) || role === 'owner' || role === 'admin';
  if (!canReset) {
    const cleanupTab = document.getElementById('cleanupTab');
    if(cleanupTab) cleanupTab.style.display = 'none';
  }
}

window.electron.onConfirmBackupBeforeQuit(() => {
  Swal.fire({
    title: 'إغلاق البرنامج',
    html: `
      <p style="font-size:14px;font-weight:600;margin-bottom:8px;">هل تريد إنشاء نسخة احتياطية قبل الخروج؟</p>
      <div style="display:flex; flex-direction:column; gap:8px; margin-top:16px;">
        <button class="btn btn-primary" onclick="Swal.close(); sendDailyReportAndQuit();">إرسال التقرير وإنهاء</button>
        <button class="btn btn-success" onclick="Swal.close(); window.electron.quitWithBackup();">نسخ وخروج</button>
        <button class="btn btn-danger" onclick="Swal.close(); window.electron.quitWithoutBackup();">خروج بدون نسخة</button>
        <button class="btn btn-outline" onclick="Swal.close(); window.electron.cancelQuit();">إلغاء</button>
      </div>
    `,
    showConfirmButton: false,
    allowOutsideClick: false
  });
});

function escapeHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

async function promptChangeInvoiceTailor(invoiceId, currentTailorId, currentTailorName, invoiceNumber, netTotal) {
  try {
    const tailorsRes = await window.db.query(TAILOR_SQL);
    const tailors = tailorsRes.success ? tailorsRes.data : [];

    let optionsHtml = `<option value="">-- بدون خياط --</option>`;
    tailors.forEach(t => {
      const selected = (currentTailorId && Number(currentTailorId) === Number(t.id)) ? 'selected' : '';
      optionsHtml += `<option value="${t.id}" ${selected}>${escapeHtml(t.name)}</option>`;
    });

    const displayCurrent = currentTailorName && currentTailorName.trim() !== '' ? currentTailorName : 'بدون خياط';

    const { value: formValues } = await Swal.fire({
      title: 'تغيير خياط الفاتورة',
      html: `
        <div style="text-align:right;font-size:13px;line-height:1.7;color:#333;margin-bottom:12px;">
          <div style="background:#f8fafc;padding:10px 14px;border-radius:8px;border:1px solid #e2e8f0;margin-bottom:12px;">
            <div><strong>رقم الفاتورة:</strong> <span style="color:var(--primary);font-weight:700;">${escapeHtml(invoiceNumber)}</span></div>
            <div><strong>الخياط الحالي:</strong> <span style="font-weight:700;color:#e11d48;">${escapeHtml(displayCurrent)}</span></div>
            <div><strong>صافي الفاتورة:</strong> <span style="font-weight:700;color:#111111;">${fmt(netTotal)} ج.م</span></div>
          </div>
          <div style="background:#f1f1f1;border-right:4px solid #f59e0b;padding:8px 12px;border-radius:4px;font-size:12px;color:#111111;margin-bottom:14px;">
            <strong>تنبيه مالي:</strong> عند تغيير الخياط، سيتم نقل قيمة الفاتورة وحساب عمولتها تلقائياً من مرتب الخياط السابق وإضافتها لمرتب الخياط الجديد في جميع كشوفات المرتبات والتقارير.
          </div>
          <label style="display:block;font-weight:700;margin-bottom:4px;">اختر الخياط الجديد:</label>
          <select id="swalNewTailor" class="swal2-select" style="width:100%;margin:0 0 14px 0;padding:8px;border-radius:6px;border:1px solid #cbd5e1;font-size:14px;">
            ${optionsHtml}
          </select>
          <label style="display:block;font-weight:700;margin-bottom:4px;">رمز الأمان (PIN المكون من 6 أرقام):</label>
          <input id="swalTailorPin" type="password" maxlength="6" class="swal2-input" placeholder="أدخل 6 أرقام (افتراضي 123456)" style="width:100%;margin:0;padding:8px;box-sizing:border-box;border-radius:6px;border:1px solid #cbd5e1;text-align:center;font-size:18px;letter-spacing:4px;" autocomplete="off" />
        </div>
      `,
      focusConfirm: false,
      showCancelButton: true,
      confirmButtonText: 'حفظ وتحديث الحسابات',
      cancelButtonText: 'إلغاء',
      confirmButtonColor: '#111111',
      preConfirm: () => {
        const newTailor = document.getElementById('swalNewTailor').value;
        const pin = document.getElementById('swalTailorPin').value.trim();
        if (!pin) {
          Swal.showValidationMessage('يرجى إدخال رمز الأمان المكون من 6 أرقام');
          return false;
        }
        if (pin.length !== 6 || !/^\d{6}$/.test(pin)) {
          Swal.showValidationMessage('رمز الأمان يجب أن يتكون من 6 أرقام بالضبط');
          return false;
        }
        return {
          newTailorId: newTailor ? parseInt(newTailor, 10) : null,
          pin: pin
        };
      }
    });

    if (formValues) {
      const res = await window.db.updateInvoiceTailor({
        invoiceId: invoiceId,
        newTailorId: formValues.newTailorId,
        pin: formValues.pin
      });

      if (res && res.success) {
        await Swal.fire({
          icon: 'success',
          title: 'تم التعديل بنجاح',
          text: res.message || 'تم تحديث خياط الفاتورة وإعادة ضبط كشوفات الحسابات والمرتبات فوراً',
          timer: 2000,
          showConfirmButton: false
        });
        loadSalesReport();
      } else {
        await Swal.fire({
          icon: 'error',
          title: 'فشل التعديل',
          text: (res && res.error) ? res.error : 'رمز الأمان غير صحيح أو حدث خطأ أثناء التحديث'
        });
      }
    }
  } catch (err) {
    console.error('Error changing invoice tailor:', err);
    showToast('حدث خطأ غير متوقع: ' + err.message, 'error');
  }
}

// Init first tab
applyRoleVisibility();
loadTailorsDropdown().then(() => {
  loadSalesReport();
});