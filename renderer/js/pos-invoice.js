
try { window.__sk14Hold && window.__sk14Hold(); } catch (e) {}
let posAllInvoices = [];

// Live: while the history modal is open, a change from the customer app or the
// craftsman's phone redraws the rows in place. The search box is untouched.
if (window.onCloudChange) {
  window.onCloudChange(function () {
    try {
      if (!window.__posHistoryRows) return;
      var modal = document.getElementById('historyModal');
      if (!modal || modal.hidden || getComputedStyle(modal).display === 'none') return;
      filterPosHistory();
    } catch (e) {}
  });
}

function renderPosHistory(invoices) {
  const tbody = document.getElementById('historyTableBody');
  if (!invoices || invoices.length === 0) {
    tbody.innerHTML = '<tr><td colspan="7" style="padding:20px; text-align:center; color:var(--text-muted);">لا توجد فواتير مطابقة</td></tr>';
  } else {
    tbody.innerHTML = invoices.map(inv => `
      <tr data-id="${inv.id}" data-invnum="${(inv.invoice_number||'').toLowerCase()}" data-custname="${(inv.customer_name||'').toLowerCase()}" data-custphone="${(inv.customer_phone||'').toLowerCase()}" data-tailorid="${inv.tailor_id||''}" style="border-bottom:1px solid var(--border);">
        <td style="padding:12px; font-weight:bold; color:var(--primary);">${inv.invoice_number}</td>
        <td style="padding:12px;">${inv.customer_name || 'عميل نقدي'}</td>
        <td style="padding:12px; font-size:12px; color:var(--text-secondary);">${inv.tailor_name || '—'}</td>
        <td style="padding:12px; font-size:12px; white-space:nowrap;">${(() => {
          const st = String(inv.status || 'تحت الشغل');
          // Same badge shape as the reports screen; only the tone differs.
          const tone = st === 'استلام الطلب' ? 'background:#FFF1E8;color:#C2410C;font-weight:800;'
            : st === 'في انتظار الاستلام' ? 'background:#EDF1F6;color:#24476B;'
            : st === 'تم التسليم' ? 'background:#EAF5EE;color:#1B6B3A;'
            : 'background:#F1F2F4;color:#3F3F46;';
          return `<span style="display:inline-block;white-space:nowrap;vertical-align:middle;padding:4px 10px;border-radius:8px;font-weight:700;line-height:1.25;font-size:12px;${tone}">${st}</span>`;
        })()}</td>
        <td style="padding:12px; font-weight:bold; color:var(--success);">${fmt(inv.dynamic_net_total)}</td>
        <td style="padding:12px; font-size:12px; color:var(--text-muted);">${inv.invoice_date}</td>
        <td style="padding:12px; text-align:center;">
          <div style="display:flex;gap:4px;justify-content:center;">
            <button style="background:var(--accent);border:none;color:#fff;padding:6px 12px;border-radius:4px;cursor:pointer;font-size:11px;font-weight:bold;" onclick='reprintPastInvoice(${JSON.stringify(inv).replace(/\x27/g,"&apos;")})'>عرض وطباعة</button>
            <button style="background:#111111;border:none;color:#fff;padding:6px 8px;border-radius:4px;cursor:pointer;display:flex;align-items:center;justify-content:center;" onclick='sendWhatsAppFromHistory(${JSON.stringify(inv).replace(/\x27/g,"&apos;")})' title="واتساب">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 0 1-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 0 1-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 0 1 2.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0 0 12.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 0 0 5.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 0 0-3.48-8.413Z"/></svg>
            </button>
            ${(inv.amount_paid > 0 && ((typeof hasPerm === 'function' && hasPerm('invoice.return')) || sessionStorage.getItem('elTarzy_role') === 'owner' || sessionStorage.getItem('elTarzy_role') === 'admin')) ? 
            `<button style="background:var(--danger);border:none;color:#fff;padding:6px 8px;border-radius:4px;cursor:pointer;font-size:11px;font-weight:bold;" onclick='reversePaymentPrompt(${inv.id}, ${inv.amount_paid})' title="إرجاع تسديد">إرجاع تسديد</button>` : ''}
          </div>
        </td>
      </tr>
    `).join('');
  }
}

// debounce لتأخير البحث حتى لا يعلق الجهاز بكل ضغطة
let _filterTimer = null;
function filterPosHistory() {
  clearTimeout(_filterTimer);
  _filterTimer = setTimeout(_doFilter, 300);
}
function _doFilter() {
  const query    = (document.getElementById('posHistorySearch').value || '').toLowerCase();
  const phone    = (document.getElementById('posHistoryPhone').value || '').toLowerCase();
  const tailorId = document.getElementById('posHistoryTailor')?.value || '';

  if (!query && !phone && !tailorId) {
    renderPosHistory(posAllInvoices.slice(0, 30));
    return;
  }

  const filtered = posAllInvoices.filter(inv => {
    const invNum           = (inv.invoice_number || '').toLowerCase();
    const custName         = (inv.customer_name  || '').toLowerCase();
    const custPhone        = (inv.customer_phone || '').toLowerCase();
    const rowTailor        = (inv.tailor_id      || '').toString();
    const dynamicNetTotal  = (inv.dynamic_net_total || 0).toString();

    const matchQuery  = !query    || invNum.includes(query) || custName.includes(query) || dynamicNetTotal.includes(query);
    const matchPhone  = !phone    || custPhone.includes(phone);
    const matchTailor = !tailorId || rowTailor === tailorId;
    return matchQuery && matchPhone && matchTailor;
  });

  renderPosHistory(filtered);
}

// ─── Suspended Invoices Functions (Unified: POS + Craftsman Phone Orders) ────
let _cachedCraftsmanInvoices = [];

async function loadSuspendedCount() {
  const suspended = JSON.parse(localStorage.getItem('suspendedInvoices') || '[]');
  let craftList = [];
  try {
    if (window.db && typeof window.db.craftsmanList === 'function') {
      const r = await window.db.craftsmanList();
      if (r && r.success && Array.isArray(r.data)) craftList = r.data;
    }
  } catch (e) {}
  _cachedCraftsmanInvoices = craftList;
  const badge = document.getElementById('suspendedCountBadge');
  if (badge) badge.textContent = suspended.length + craftList.length;
}

function suspendInvoice() {
  if (!invoiceItems.length) { showToast('لا توجد أصناف لتعليق الفاتورة', 'error'); return; }
  const suspended = JSON.parse(localStorage.getItem('suspendedInvoices') || '[]');
  
  const customerInput = document.getElementById('customerSearchInput').value;
  const customerId = document.getElementById('customerSelect').value;
  
  const invData = {
    id: Date.now(),
    date: new Date().toLocaleTimeString('ar-EG-u-nu-latn'),
    customerInput,
    customerId,
    invoiceNumber: currentInvoiceNumber, // Fix 1: save original number
    items: JSON.parse(JSON.stringify(invoiceItems)),
    discountPercent: document.getElementById('discountPercent').value,
    discountAmount: document.getElementById('discountAmount').value,
    amountPaid: document.getElementById('amountPaid').value,
    notes: document.getElementById('invoiceNotes').value,
    expressPercent: expressPercent,
    pickupDate: document.getElementById('pickupDate') ? document.getElementById('pickupDate').value : '',
    pickupTime: document.getElementById('pickupTime') ? document.getElementById('pickupTime').value : ''
  };
  
  suspended.push(invData);
  localStorage.setItem('suspendedInvoices', JSON.stringify(suspended));
  
  showToast('تم تعليق الفاتورة بنجاح', 'success');
  newInvoice();
  loadSuspendedCount();
}

async function openSuspendedModal() {
  const suspended = JSON.parse(localStorage.getItem('suspendedInvoices') || '[]');
  let craftList = [];
  try {
    const r = await window.db.craftsmanList();
    if (r && r.success && Array.isArray(r.data)) craftList = r.data;
  } catch (e) {}
  _cachedCraftsmanInvoices = craftList;
  const badge = document.getElementById('suspendedCountBadge');
  if (badge) badge.textContent = suspended.length + craftList.length;

  const tbody = document.getElementById('suspendedTableBody');
  if (!suspended.length && !craftList.length) {
    tbody.innerHTML = '<tr><td colspan="5" class="table-empty">لا توجد فواتير معلقة</td></tr>';
  } else {
    const craftRows = craftList.map(inv => {
      const subtotal = (inv.items || []).reduce((s, i) => s + ((Number(i.sell_price) || 0) * (Number(i.quantity) || 1)), 0);
      const timeStr = inv.pickup_at ? fmtPickup(inv.pickup_at) : (inv.invoice_date || '');
      const expBadge = Number(inv.express_percent || 0) > 0
        ? `<span style="background:#f26b3a;color:#fff;font-size:10px;font-weight:800;padding:1px 6px;border-radius:999px;margin-right:4px;">⚡ +${inv.express_percent}%</span>`
        : '';
      const itemsPreview = (inv.items || []).map(it => `${esc(it.service_name)} ×${it.quantity}`).join('، ');
      return { ts: String(inv.created_at || inv.invoice_date || ''), html: '<tr style="border-bottom:1px solid var(--border);background:#fffaf7;">' +
        '<td style="padding:10px 12px; font-size:11.5px;">' +
          '<div style="font-weight:700;color:#111;">' + esc(inv.invoice_number || '') + '</div>' +
          '<div style="color:#6b7280;font-size:11px;">' + esc(timeStr) + '</div>' +
        '</td>' +
        '<td style="padding:10px 12px;">' +
          '<div style="font-weight:800;color:#c2410c;">✂️ الخياط: ' + esc(inv.tailor_name || 'صنايعي') + expBadge + '</div>' +
          '<div style="font-size:11px;color:#6b7280;margin-top:2px;">' + (inv.customer_name ? esc(inv.customer_name) : 'اكمل بيانات العميل في البيع') + '</div>' +
        '</td>' +
        '<td style="padding:10px 12px; font-size:11.5px; max-width:200px;">' +
          '<div style="font-weight:700;white-space:nowrap;">' + (inv.items || []).length + ' صنف</div>' +
          '<div style="color:#6b7280;font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;" title="' + itemsPreview + '">' + itemsPreview + '</div>' +
        '</td>' +
        '<td style="padding:10px 12px; color:var(--primary); font-weight:800; white-space:nowrap;">' + (subtotal > 0 ? fmt(subtotal) : 'يُحدد بالبيع') + '</td>' +
        '<td style="padding:10px 12px; text-align:center; white-space:nowrap;">' +
          '<button class="btn btn-sm btn-success" onclick="openCraftsmanInPos(' + inv.id + ')">استكمال</button> ' +
          '<button class="btn btn-sm btn-danger" onclick="deleteCraftsmanSuspended(' + inv.id + ')">حذف</button>' +
        '</td>' +
      '</tr>' };
    });

    const localRows = suspended.map(inv => {
      const subtotal = inv.items.reduce((s,i) => s + (i.sell_price * i.quantity), 0);
      return { ts: new Date(Number(inv.id) || 0).toISOString(), html: '<tr style="border-bottom:1px solid var(--border);">' +
        '<td style="padding:10px 12px; font-size:12px;">' + esc(inv.date) + '</td>' +
        '<td style="padding:10px 12px; font-weight:600;">' + esc(inv.customerInput || 'بدون اسم') + '</td>' +
        '<td style="padding:10px 12px;">' + inv.items.length + '</td>' +
        '<td style="padding:10px 12px; color:var(--primary); font-weight:700;">' + fmt(subtotal) + '</td>' +
        '<td style="padding:10px 12px; text-align:center; white-space:nowrap;">' +
          '<button class="btn btn-sm btn-success" onclick="resumeSuspended(' + inv.id + ')">استكمال</button> ' +
          '<button class="btn btn-sm btn-danger" onclick="deleteSuspended(' + inv.id + ')">حذف</button>' +
        '</td>' +
      '</tr>' };
    });

    // Newest on top, oldest below - the one just sent is the one he is looking at.
    tbody.innerHTML = craftRows.concat(localRows)
      .sort((a, b) => String(b.ts || '').localeCompare(String(a.ts || '')))
      .map(r => r.html).join('');
  }
  openModal('suspendedModal');
}

async function deleteCraftsmanSuspended(id) {
  const r = await Swal.fire({
    title: 'حذف فاتورة الصنايعي المعلقة',
    text: 'هل تريد حذف هذه الفاتورة المعلقة نهائياً؟',
    icon: 'warning',
    showCancelButton: true,
    confirmButtonColor: '#E05252',
    cancelButtonColor: '#94A3B8',
    confirmButtonText: 'نعم، احذف',
    cancelButtonText: 'إلغاء'
  });
  if (!r.isConfirmed) return;
  const res = await window.db.craftsmanDelete(id);
  if (res && res.success) {
    showToast('تم حذف الفاتورة المعلقة', 'success');
    await openSuspendedModal();
  } else {
    showToast('تعذر الحذف: ' + (res?.error || ''), 'error');
  }
}


async function resumeSuspended(id) {
  const suspended = JSON.parse(localStorage.getItem('suspendedInvoices') || '[]');
  const invIndex = suspended.findIndex(i => i.id === id);
  if (invIndex === -1) return;
  
  const inv = suspended[invIndex];
  
  if (invoiceItems.length > 0) {
    const res = await Swal.fire({
      title: 'فاتورة حالية موجودة',
      text: 'الفاتورة الحالية بها أصناف. هل تريد استبدالها بالفاتورة المعلقة؟ سيتم فقدان الأصناف الحالية.',
      icon: 'warning',
      showCancelButton: true,
      confirmButtonColor: '#E05252',
      cancelButtonColor: '#94A3B8',
      confirmButtonText: 'نعم، استكمل المعلقة',
      cancelButtonText: 'إلغاء'
    });
    if (!res.isConfirmed) return;
  }
  
  lastSavedInvoice = null;
  
  document.getElementById('customerSearchInput').value = inv.customerInput;
  document.getElementById('customerSelect').value = inv.customerId;
  invoiceItems = inv.items;
  
  document.getElementById('discountPercent').value = inv.discountPercent || '0';
  document.getElementById('discountAmount').value = inv.discountAmount || '0';
  document.getElementById('amountPaid').value = inv.amountPaid || '0';
  document.getElementById('invoiceNotes').value = inv.notes || '';
  if (document.getElementById('pickupDate')) document.getElementById('pickupDate').value = inv.pickupDate || '';
  if (document.getElementById('pickupTime')) document.getElementById('pickupTime').value = inv.pickupTime || '';
  setExpress(Number(inv.expressPercent) || 0);
  
  // Fix: Restore original invoice number only if it doesn't already exist in the DB
  if (inv.invoiceNumber) {
    // Check if this number was already used (saved) in the database
    const checkRes = await window.db.queryOne('SELECT id FROM invoices WHERE invoice_number = ?', [inv.invoiceNumber]);
    if (checkRes.data) {
      // Number already saved → get a fresh number
      const freshRes = await window.db.generateInvoiceNumber();
      const freshNum = freshRes.success ? freshRes.data : inv.invoiceNumber;
      window._resumedInvoiceNumber = null;
      currentInvoiceNumber = freshNum;
      document.getElementById('invoiceNumberDisplay').textContent = freshNum;
    } else {
      // Number not used → restore it safely
      window._resumedInvoiceNumber = inv.invoiceNumber;
      currentInvoiceNumber = inv.invoiceNumber;
      document.getElementById('invoiceNumberDisplay').textContent = inv.invoiceNumber;
    }
  }
  
  renderItemsTable();
  recalcTotals();
  
  suspended.splice(invIndex, 1);
  localStorage.setItem('suspendedInvoices', JSON.stringify(suspended));
  
  closeModal('suspendedModal');
  loadSuspendedCount();
  showToast('تم استكمال الفاتورة المعلقة', 'success');
}

async function deleteSuspended(id) {
  const r = await Swal.fire({
    title: 'حذف الفاتورة المعلقة',
    text: 'هل تريد حذف هذه الفاتورة المعلقة نهائياً؟',
    icon: 'warning',
    showCancelButton: true,
    confirmButtonColor: '#E05252',
    cancelButtonColor: '#94A3B8',
    confirmButtonText: 'نعم، احذف',
    cancelButtonText: 'إلغاء'
  });
  if (!r.isConfirmed) return;
  let suspended = JSON.parse(localStorage.getItem('suspendedInvoices') || '[]');
  suspended = suspended.filter(i => i.id !== id);
  localStorage.setItem('suspendedInvoices', JSON.stringify(suspended));
  openSuspendedModal();
  loadSuspendedCount();
}

// ─── State ────────────────────────────────────────────────────────────────────
let invoiceItems = [];
let categories = [];
let allServices = [];
let currentInvoiceNumber = '';
let lastSavedInvoice = null;
let sessionRole = null;
let settings = { company_name: 'EL-Tarzy', currency: 'جنيه', receipt_footer: 'شكراً لزيارتكم' };

// ─── Init ─────────────────────────────────────────────────────────────────────────────
async function init() {
  sessionRole = sessionStorage.getItem('elTarzy_role');
  
  // Date default
  document.getElementById('invoiceDate').value = getLocalISODate();

  // جلب جميع البيانات بشكل متوازٍ (Promise.all) لتسريع التحميل
  const [
    invRes,
    setRes,
    catRes,
    srvRes,
    custRes,
    empRes,
    loyRes,
  ] = await Promise.all([
    window.db.generateInvoiceNumber(),
    window.db.getSettings(),
    window.db.query('SELECT * FROM service_categories ORDER BY id', []),
    window.db.query('SELECT s.*, sc.name as cat_name FROM services s LEFT JOIN service_categories sc ON s.category_id=sc.id ORDER BY s.name', []),
    window.db.query('SELECT id,name,phone,COALESCE(points_balance,0) AS points_balance FROM customers ORDER BY name', []),
    window.db.query('SELECT id,name,job_title,employee_type FROM employees WHERE is_active=1 ORDER BY name', []),
    window.db.loyaltyGet().catch(() => ({ success: false })),
  ]);
  if (loyRes && loyRes.success && loyRes.data) window._loyaltySettings = loyRes.data;

  // Invoice number
  if (invRes.success) { currentInvoiceNumber = invRes.data; document.getElementById('invoiceNumberDisplay').textContent = invRes.data; }

  // Settings
  if (setRes.success && setRes.data) {
    settings = {...settings, ...setRes.data};
    if (settings.logo_path) {
      const safeLogo = 'file:///' + settings.logo_path.replace(/\\/g, '/');
      document.getElementById('posLogoIcon').innerHTML = `<img src="${safeLogo}" style="width:100%;height:100%;object-fit:contain;border-radius:12px;" />`;
    }
    if (settings.company_name) {
      document.querySelector('#posLogoContainer .logo-text').textContent = settings.company_name;
    }
    if (sessionRole === 'cashier') {
      if (Number(settings.prevent_cashier_price_edit) === 1) {
        document.getElementById('itemPrice').disabled = true;
      }
      if (Number(settings.cashier_prevent_discount) === 1) {
        document.getElementById('discountPercent').disabled = true;
        document.getElementById('discountAmount').disabled = true;
        document.getElementById('itemDiscount').disabled = true;
      }
    }
  }

  // Pickup appointment default (internal)
  if (document.getElementById('pickupDate') && !document.getElementById('pickupDate').value) setPickupDefault();

  // Categories
  if (catRes.success) { categories = catRes.data; renderCategoryBtns(); populateCategorySelect(); }

  // Make categories scrollable with mouse wheel
  const catListElem = document.getElementById('categoryBtns');
  if (catListElem) {
    catListElem.addEventListener('wheel', (e) => {
      if (e.deltaY !== 0) { e.preventDefault(); catListElem.scrollLeft += e.deltaY; }
    });
  }

  // Services
  if (srvRes.success) {
    allServices = srvRes.data;
    populateServiceSelect(allServices);
    renderServiceGrid(allServices);
  }

  // Customers
  const cList = document.getElementById('customersList');
  if (custRes.success) {
    window.allCustomers = custRes.data;
    let custHtml = '';
    custRes.data.forEach(c => {
      custHtml += `<option value="${c.name} - ${c.phone||""}" data-id="${c.id}" data-phone="${c.phone||""}"></option>`;
    });
    cList.innerHTML = custHtml;
  }

  // Employees
  const empSel  = document.getElementById('employeeSelect');
  const tailorSel = document.getElementById('tailorSelect');
  if (empRes.success) {
    window.allEmployees = empRes.data;
    let empHtml = '<option value="">اختر الكاشير</option>';
    let tailorHtml = '<option value="">-- اختر الصنايعي / الخياط --</option>';
    empRes.data.forEach(e => {
      empHtml += `<option value="${e.id}">${e.name}</option>`;
      tailorHtml += `<option value="${e.id}">${e.name}</option>`;
    });
    if (empSel) empSel.innerHTML = empHtml;
    if (tailorSel) tailorSel.innerHTML = tailorHtml;
    const checkoutTailorSel = document.getElementById('checkoutTailorSelect');
    if (checkoutTailorSel) checkoutTailorSel.innerHTML = tailorHtml;
  } else {
    if (empSel) empSel.innerHTML = '<option value="">اختر الكاشير</option>';
    if (tailorSel) tailorSel.innerHTML = '<option value="">بدون خياط</option>';
  }

  // Auto-select current employee as cashier
  const empIdSession = sessionStorage.getItem('elTarzy_employeeId');
  if (empIdSession && empSel.querySelector(`option[value="${empIdSession}"]`)) {
    empSel.value = empIdSession;
  }

  loadSuspendedCount();
  if (window.db && typeof window.db.onCraftsmanInvoice === 'function') {
    window.db.onCraftsmanInvoice((info) => {
      loadSuspendedCount();
      const who = (info && info.tailorName) ? info.tailorName : 'الصنايعي';
      showToast(`✂️ فاتورة معلقة جديدة من الخياط: ${who}`, 'info');
    });
  }
  setInterval(loadSuspendedCount, 15000);
}

function normEgPhone(v) {
  // Arabic-Indic and Persian digits arrive from an Arabic keyboard, and a phone
  // typed that way used to normalise to nothing: the box found no one.
  let d = String(v || '')
    .replace(/[\u0660-\u0669]/g, ch => String(ch.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, ch => String(ch.charCodeAt(0) - 0x06F0))
    .replace(/\D/g, '');
  if (!d) return '';
  if (d.startsWith('0020') && d.length >= 13) d = '0' + d.slice(4);
  else if (d.startsWith('20') && d.length === 12) d = '0' + d.slice(2);
  else if (d.length === 10 && d.startsWith('1')) d = '0' + d;
  return d;
}

function handleCustomerSelect() {
  const searchVal = document.getElementById('customerSearchInput').value.trim();
  const hiddenInput = document.getElementById('customerSelect');
  if (!searchVal) {
    hiddenInput.value = '';
    window._loyaltyDisc = 0; window._redeemPoints = null;
    updatePointsStrip();
    return;
  }
  
  if (window.allCustomers) {
    const searchNorm = normEgPhone(searchVal);
    let match = window.allCustomers.find(c => (c.name + ' - ' + (c.phone||'')) === searchVal);
    if (!match) match = window.allCustomers.find(c => (c.name || '').trim() === searchVal);
    if (!match && searchNorm && searchNorm.length >= 10) {
      match = window.allCustomers.find(c => normEgPhone(c.phone) === searchNorm);
    }
    if (match) {
      hiddenInput.value = match.id;
    } else {
      hiddenInput.value = '';
    }
  }
  window._loyaltyDisc = 0; window._redeemPoints = null;
  updatePointsStrip();
}

// ── The customer box ──────────────────────────────────────────────────────────
// It used to be a datalist of whole "name - phone" strings, so a phone typed on
// its own matched nothing, the box looked empty, and the invoice was saved with
// no customer: nothing for the app to show and no number to send to. The box now
// searches the shop's own customer list as the name or the number is typed.
let _custResults = [];
let _custIdx = -1;
let _custPickedId = null;

function custDisplay(c) { return (c.name || '') + (c.phone ? ' - ' + c.phone : ''); }

async function refreshCustomerCache() {
  try {
    const r = await window.db.query('SELECT id,name,phone,COALESCE(points_balance,0) AS points_balance FROM customers ORDER BY name', []);
    if (r && r.success && Array.isArray(r.data)) window.allCustomers = r.data;
  } catch (e) {}
}

function customerMatches(q) {
  const raw = String(q || '').trim().toLowerCase();
  const norm = normEgPhone(q);
  const out = [];
  if (!raw) return out;
  (window.allCustomers || []).forEach(c => {
    const name = String(c.name || '').trim().toLowerCase();
    const pnorm = normEgPhone(c.phone);
    let score = -1;
    if (norm && norm.length >= 6 && pnorm && pnorm === norm) score = 0;
    else if (name && name === raw) score = 0;
    else if (name && name.startsWith(raw)) score = 1;
    else if (name && name.includes(raw)) score = 2;
    else if (norm && norm.length >= 3 && pnorm && pnorm.includes(norm)) score = 3;
    if (score >= 0) out.push({ c, score });
  });
  out.sort((a, b) => a.score - b.score || String(a.c.name || '').localeCompare(String(b.c.name || '')));
  return out.slice(0, 8).map(x => x.c);
}

function renderCustomerResults(list) {
  const box = document.getElementById('customerResults');
  if (!box) return;
  _custResults = list;
  _custIdx = -1;
  if (!list.length) {
    box.innerHTML = '<div class="pos2-cust-none">مفيش عميل بالاسم أو الرقم ده — تقدر تضيفه من زر + عميل</div>';
    box.hidden = false;
    return;
  }
  box.innerHTML = list.map((c, i) =>
    '<div class="pos2-cust-row" data-i="' + i + '" onmousedown="pickCustomer(' + c.id + ');return false;">' +
      '<b>' + esc(c.name || 'بدون اسم') + '</b>' +
      '<span>' + esc(c.phone || '') + '</span>' +
    '</div>').join('');
  box.hidden = false;
}

function hideCustomerResults() {
  const box = document.getElementById('customerResults');
  if (box) { box.hidden = true; box.innerHTML = ''; }
  _custResults = [];
  _custIdx = -1;
}

function onCustomerSearchInput(forceRefresh) {
  const input = document.getElementById('customerSearchInput');
  if (!input) return;
  const val = (input.value || '').trim();
  const hidden = document.getElementById('customerSelect');
  if (forceRefresh) {
    // A customer added in the Customers tab shows up here without leaving the page.
    refreshCustomerCache().then(() => { if ((input.value || '').trim() === val) onCustomerSearchInput(); });
  }
  if (_custPickedId) {
    const picked = (window.allCustomers || []).find(x => x.id === _custPickedId);
    if (!picked || val !== custDisplay(picked)) {
      _custPickedId = null;
      if (hidden) hidden.value = '';
      input.classList.remove('pos2-cust-picked');
      updatePointsStrip();
    }
  }
  if (!val) { hideCustomerResults(); handleCustomerSelect(); return; }
  const list = customerMatches(val);
  const norm = normEgPhone(val);
  const exact = list.filter(c => (norm && norm.length >= 8 && normEgPhone(c.phone) === norm) ||
                                 String(c.name || '').trim().toLowerCase() === val.toLowerCase());
  if (exact.length === 1) { pickCustomer(exact[0].id); return; }
  renderCustomerResults(list);
}

function pickCustomer(id) {
  const c = (window.allCustomers || []).find(x => x.id === id);
  if (!c) return;
  _custPickedId = id;
  const input = document.getElementById('customerSearchInput');
  const hidden = document.getElementById('customerSelect');
  if (input) { input.value = custDisplay(c); input.classList.add('pos2-cust-picked'); }
  if (hidden) hidden.value = c.id;
  hideCustomerResults();
  handleCustomerSelect();
  updatePointsStrip();
}

function clearCustomerPick() {
  _custPickedId = null;
  const input = document.getElementById('customerSearchInput');
  const hidden = document.getElementById('customerSelect');
  if (input) { input.value = ''; input.classList.remove('pos2-cust-picked'); }
  if (hidden) hidden.value = '';
  hideCustomerResults();
  handleCustomerSelect();
  updatePointsStrip();
}

function onCustomerSearchKey(e) {
  if (!_custResults.length) return;
  if (e.key === 'ArrowDown') { e.preventDefault(); _custIdx = Math.min(_custIdx + 1, _custResults.length - 1); paintCustIdx(); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); _custIdx = Math.max(_custIdx - 1, 0); paintCustIdx(); }
  else if (e.key === 'Enter') { if (_custIdx >= 0) { e.preventDefault(); pickCustomer(_custResults[_custIdx].id); } }
  else if (e.key === 'Escape') { hideCustomerResults(); }
}

function paintCustIdx() {
  const box = document.getElementById('customerResults');
  if (!box) return;
  Array.prototype.forEach.call(box.querySelectorAll('.pos2-cust-row'), (el, i) => el.classList.toggle('active', i === _custIdx));
}

async function openWorkerAppQrModal() {
  try {
    const [urlRes, qrRes, apkRes] = await Promise.all([
      window.db.appUrl(),
      window.db.appQr('worker'),
      (window.electron && window.electron.apkInfo) ? window.electron.apkInfo().catch(() => ({ available: false })) : Promise.resolve({ available: false })
    ]);
    const baseUrl = (urlRes && urlRes.success ? urlRes.data : 'http://localhost:3737');
    const workerUrl = baseUrl + '/worker.html';
    const apkUrl = baseUrl + '/app.apk';
    const qrSrc = (qrRes && qrRes.success && qrRes.data) ? qrRes.data : '';
    const hasApk = !!(apkRes && apkRes.available);
    Swal.fire({
      title: 'تطبيق الصنايعي للموبايل',
      html: `
        <div style="text-align:center;direction:rtl;">
          ${qrSrc ? `<img src="${qrSrc}" style="width:180px;height:180px;border:1px solid #ececec;border-radius:14px;padding:8px;background:#fff;margin:4px auto 8px;display:block;">` : ''}
          <div style="font-size:12px;color:#555;margin-bottom:6px;">افتح الرابط من موبايل الصنايعي على نفس شبكة الواي فاي:</div>
          <div dir="ltr" style="background:#f6f6f6;border:1px solid #ececec;border-radius:10px;padding:7px 10px;font-family:monospace;font-size:12.5px;font-weight:700;user-select:all;margin-bottom:8px;">${workerUrl}</div>
          <div style="background:${hasApk ? '#f0fdf4' : '#fff7ed'};border:1px solid ${hasApk ? '#bbf7d0' : '#fed7aa'};border-radius:10px;padding:8px 10px;font-size:11.5px;color:${hasApk ? '#166534' : '#9a3412'};margin-bottom:10px;">
            ${hasApk
              ? `✅ ملف APK جاهز للتحميل المباشر من جوه اللينك:<br><b dir="ltr">${apkUrl}</b>`
              : `📱 التطبيق يعمل مباشرة من المتصفح (ويمكن تثبيته على الشاشة الرئيسية + السكان شغال بالكاميرا). ولو عندك ملف <b>El-Tarzy-Craftsman.apk</b> ارفعه هنا عشان ينزل مباشرة من جوه اللينك.`
            }
          </div>
          <div style="display:flex;gap:6px;justify-content:center;flex-wrap:wrap;">
            <button type="button" class="btn btn-sm btn-primary" onclick="navigator.clipboard&&navigator.clipboard.writeText('${workerUrl}');showToast('تم نسخ الرابط','success');">نسخ الرابط</button>
            <button type="button" class="btn btn-sm btn-outline" onclick="handleImportCraftsmanApk()">${hasApk ? 'تحديث ملف APK' : 'رفع ملف APK'}</button>
            <button type="button" class="btn btn-sm btn-outline" onclick="Swal.close();navigate('hr.html');">أكواد الصنايعية</button>
            <button type="button" class="btn btn-sm btn-outline" onclick="Swal.close();navigate('settings.html');">إعدادات الشبكة</button>
          </div>
        </div>
      `,
      showConfirmButton: false,
      showCloseButton: true
    });
  } catch (e) {
    showToast('تعذر فتح رابط تطبيق الصنايعي: ' + e.message, 'error');
  }
}

async function handleImportCraftsmanApk() {
  if (!window.electron || !window.electron.importApk) return;
  const r = await window.electron.importApk();
  if (r && r.success) {
    showToast('✅ تم ربط ملف APK — الصنايعية يقدروا ينزلوه مباشرة من جوه اللينك الآن', 'success');
    Swal.close();
    openWorkerAppQrModal();
  } else if (r && !r.canceled) {
    showToast('تعذر رفع الملف: ' + (r.error || ''), 'error');
  }
}

// ─── V14 craftsman invoices — unified into Suspended Invoices & POS ───────────
async function openCraftsmanModal() {
  await openSuspendedModal();
}
async function openCraftsmanInPos(id) {
  const r = await window.db.craftsmanList();
  const inv = (r.data || []).find(x => x.id === id);
  if (!inv) return;
  if (invoiceItems.length) {
    const res = await Swal.fire({
      title: 'فاتورة حالية موجودة',
      text: 'الفاتورة الحالية بها أصناف. هل تريد استبدالها بفاتورة الصنايعي المعلقة؟',
      icon: 'warning',
      showCancelButton: true,
      confirmButtonColor: '#111111',
      cancelButtonColor: '#94A3B8',
      confirmButtonText: 'نعم، افتح فاتورة الصنايعي',
      cancelButtonText: 'إلغاء'
    });
    if (!res.isConfirmed) return;
  }
  lastSavedInvoice = null;
  invoiceItems.length = 0;
  (inv.items || []).forEach(it => {
    const qty = Math.max(1, Number(it.quantity) || 1);
    const matchedSvc = (allServices || []).find(s => (it.service_id && s.id === it.service_id) || (s.name && s.name.trim() === String(it.service_name || '').trim()));
    const price = Number(it.sell_price) > 0 ? Number(it.sell_price) : (matchedSvc ? Number(matchedSvc.sell_price) || 0 : 0);
    invoiceItems.push({
      service_id: it.service_id || (matchedSvc ? matchedSvc.id : null),
      category_name: it.category_name || (matchedSvc ? matchedSvc.cat_name : 'عام') || 'عام',
      service_name: it.service_name,
      barcode: matchedSvc ? (matchedSvc.barcode || null) : null,
      sell_price: price,
      quantity: qty,
      item_discount: 0,
      total: price * qty
    });
  });
  const c = (window.allCustomers || []).find(x => x.id === inv.customer_id);
  if (c) {
    document.getElementById('customerSearchInput').value = c.name + (c.phone ? ' - ' + c.phone : '');
    handleCustomerSelect();
  } else {
    document.getElementById('customerSearchInput').value = '';
    document.getElementById('customerSelect').value = '';
    updatePointsStrip();
  }
  window._fromCraftsman = inv.id;
  window._craftsmanTailor = inv.tailor_id;
  if (document.getElementById('invoiceNotes')) document.getElementById('invoiceNotes').value = inv.notes || '';
  if (inv.pickup_at) {
    const m = String(inv.pickup_at).match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})/);
    if (m) {
      if (document.getElementById('pickupDate')) document.getElementById('pickupDate').value = m[1];
      if (document.getElementById('pickupTime')) document.getElementById('pickupTime').value = m[2];
    }
  }
  setExpress(Number(inv.express_percent) || 0);
  renderItemsTable();
  recalcTotals();
  closeModal('suspendedModal');
  closeModal('craftsmanModal');
  showToast(`تم فتح فاتورة الخياط (${inv.tailor_name || 'صنايعي'}) — اكملها كفاتورة عادية`, 'success');
}

// ─── V14 loyalty points ──────────────────────────────────────────────────────
function currentCustomer() {
  const id = parseInt(document.getElementById('customerSelect').value) || 0;
  return (window.allCustomers || []).find(c => c.id === id) || null;
}
async function updatePointsStrip() {
  const el = document.getElementById('pointsStrip'); if (!el) return;
  const c = currentCustomer();
  if (!c) { el.innerHTML = ''; return; }
  let loy = window._loyaltySettings;
  if (!loy) {
    const r = await window.db.loyaltyGet().catch(() => null);
    if (r && r.success && r.data) { loy = r.data; window._loyaltySettings = loy; }
  }
  const per = (loy && Number(loy.egp_per_point) > 0) ? Number(loy.egp_per_point) : 10;
  const enabled = loy ? !!loy.enabled : true;
  const netNow = parseFloat(document.getElementById('netTotalDisplay').textContent) || 0;
  const earn = enabled ? Math.floor(Math.max(0, netNow) / per) : 0;
  const bal = Number(c.points_balance) || 0;
  const tiers = (loy && loy.tiers) ? loy.tiers.slice().sort((a,b)=>a.points_required-b.points_required) : [];
  const got = tiers.filter(t => bal >= t.points_required).pop();
  const nxt = tiers.find(t => bal < t.points_required);
  const tierTxt = got ? `يستحق خصم ${got.discount_percent}%` : (nxt ? `باقي ${nxt.points_required - bal} نقطة لخصم ${nxt.discount_percent}%` : '');
  const lvl = bal >= 1000 ? ' · عميل ذهبي' : (bal >= 500 ? ' · عميل مميز' : '');
  el.innerHTML = `<div class="pts-bal"><span>نقاط العميل${lvl}</span><b>${bal}</b></div>` + (tierTxt ? `<div class="pts-sub">${tierTxt}</div>` : '') + (earn > 0 ? `<div class="pts-sub" style="color:#f26b3a;font-weight:700;">هذه الفاتورة تكسب +${earn} نقطة</div>` : '');
}
function updateCheckoutEarnPreview(balOverride) {
  const pill = document.getElementById('checkoutEarnPreview');
  const earnEl = document.getElementById('checkoutEarnText');
  const balEl = document.getElementById('checkoutBalText');
  if (!pill || !earnEl) return;
  const c = currentCustomer();
  const typedName = (document.getElementById('customerSearchInput')?.value || '').trim();
  const loy = window._loyaltySettings;
  if ((!c && !typedName) || (loy && !loy.enabled)) { pill.style.display = 'none'; return; }
  const per = (loy && Number(loy.egp_per_point) > 0) ? Number(loy.egp_per_point) : 10;
  const net = parseFloat(document.getElementById('netTotalDisplay').textContent) || 0;
  const earn = Math.floor(Math.max(0, net) / per);
  const bal = balOverride != null ? Number(balOverride) : (c ? (Number(c.points_balance) || 0) : 0);
  const redeemed = Number(window._redeemPoints) || 0;
  const afterBal = Math.max(0, bal - redeemed) + earn;
  pill.style.display = 'flex';
  earnEl.textContent = earn > 0 ? `⭐ سيكسب العميل +${earn} نقطة من هذه الفاتورة` : `⭐ كل ${per} جنيه = نقطة واحدة`;
  if (balEl) balEl.textContent = `الرصيد بعد الفاتورة: ${afterBal} نقطة`;
}
async function renderCheckoutPoints() {
  const box = document.getElementById('checkoutPointsBox'), sel = document.getElementById('checkoutRedeemSelect');
  if (!box || !sel) return;
  const r = await window.db.loyaltyGet().catch(() => null);
  if (r && r.success && r.data) window._loyaltySettings = r.data;
  const loy = window._loyaltySettings;
  const c = currentCustomer();
  if (!loy || !loy.enabled) {
    box.style.display = 'none';
    updateCheckoutEarnPreview(0);
    return;
  }
  if (!c) {
    box.style.display = 'none';
    updateCheckoutEarnPreview(0);
    return;
  }
  // Always read fresh balance from SQLite so consecutive invoices stay accurate.
  let freshBal = Number(c.points_balance) || 0;
  try {
    const q = await window.db.queryOne('SELECT COALESCE(points_balance,0) AS points_balance FROM customers WHERE id = ?', [c.id]);
    if (q && q.success && q.data) {
      freshBal = Number(q.data.points_balance) || 0;
      c.points_balance = freshBal;
    }
  } catch (e) {}
  const tiers = (loy.tiers || []).slice().sort((a, b) => a.points_required - b.points_required);
  const ok = tiers.filter(t => freshBal >= t.points_required);
  const nxt = tiers.find(t => freshBal < t.points_required);
  box.style.display = '';
  document.getElementById('checkoutPointsBal').textContent = `(الرصيد الحالي: ${freshBal} نقطة${nxt && !ok.length ? ` — متبقي ${nxt.points_required - freshBal} نقطة لخصم ${nxt.discount_percent}%` : ''})`;
  // His ladder, applied by itself: 10% then 20% then 30% then back to 10%, one
  // rung per use, and the points are never spent. The first rung still needs its
  // points. The cashier can switch it off for this invoice.
  const ladRes = await window.db.loyaltyLadder(c.id).catch(() => null);
  const lad = ladRes && ladRes.success ? ladRes.data : null;
  if (lad && lad.eligible) {
    sel.disabled = false;
    // The option's value is the tier's own points_required: that is what the
    // main process advances the ladder with. It used to be the word "ladder",
    // so the server never saw a redemption and every customer stayed on 10%.
    sel.innerHTML = `<option value="${lad.points_required}" data-pct="${lad.discount_percent}">خصم ولاء ${lad.discount_percent}% (استخدام ${lad.rung} من ${lad.of})</option>`
      + '<option value="">بدون خصم على الفاتورة دي</option>';
    if (!window._ladderOff) { sel.value = String(lad.points_required); }
    else { sel.value = ''; }
    // Every checkout, not only the first in this window: opening the checkout
    // clears the discount, so it has to be put back on the total each time.
    onRedeemChange();
  } else {
    sel.disabled = true;
    sel.innerHTML = `<option value="">${lad ? `الرصيد لا يكفي لبدء خصم الولاء (${freshBal} نقطة)` : 'خصم الولاء مش مفعّل'}</option>`;
    if (window._redeemPoints) { window._loyaltyDisc = 0; window._redeemPoints = null; recalcTotals(); }
  }
  updateCheckoutEarnPreview(freshBal);
}
function onRedeemChange() {
  const sel = document.getElementById('checkoutRedeemSelect'), opt = sel.selectedOptions[0];
  window._ladderOff = !sel.value;
  window._loyaltyDisc = 0; window._redeemPoints = null; recalcTotals();
  if (sel.value && opt && opt.dataset.pct) {
    const base = parseFloat(document.getElementById('netTotalDisplay').textContent) || 0;
    window._loyaltyDisc = Math.round(base * (parseFloat(opt.dataset.pct) / 100) * 100) / 100;
    window._redeemPoints = parseInt(sel.value, 10);
  }
  recalcTotals();
  const net = parseFloat(document.getElementById('netTotalDisplay').textContent) || 0;
  document.getElementById('checkoutNetTotal').textContent = fmt(net) + ' جنيه';
  const curPaid = parseFloat(document.getElementById('checkoutAmountPaid').value) || 0;
  if (curPaid > net) document.getElementById('checkoutAmountPaid').value = fmt(net);
  onCheckoutPaidChange();
  updateCheckoutEarnPreview();
}

// ─── Visual Studio Product & Category Image Matching ──────────────────────────
const POS_IMG_RULES = [
  [/تقصير|تعديل طول|ثني|رجل|كم|اوفر|برم|shorten|hem/i, 'cat-shorten.jpg'],
  [/سوست|سست|زرار|أزرار|ازرار|كباسين|كبسول|جرار|بادج|عراوي|zipper|button/i, 'cat-zipper.jpg'],
  [/بلوز|شميز|blouse|تونيك|توب/i, 'cat-blouse.jpg'],
  [/فستان|سواري|جامب|جامت|دريس|تنور|جيب|dress|skirt/i, 'cat-dress.jpg'],
  [/جلاب|عباي|إسدال|اسدال|طرح|galab|abaya/i, 'cat-galabeya.jpg'],
  [/بنطلون|بناطيل|جينز|شورت|trousers|pants|jeans/i, 'cat-trousers.jpg'],
  [/بدل|فست|سوت|suit/i, 'cat-suit.jpg'],
  [/جاكيت|جاكت|بليزر|هودي|بلوفر|معطف|بالطو|jacket|blazer|coat/i, 'cat-jacket.jpg'],
  [/تيشرت|تيشيرت|تى ?شيرت|مايو|بولو|t-?shirt|polo/i, 'cat-tshirt.jpg'],
  [/قميص|قمصان|shirt/i, 'cat-shirt.jpg'],
  [/كي|مكوا|بخار|تنظيف|دراي|غسيل|iron|clean|wash|steam/i, 'cat-iron.jpg'],
];

function getPosImage(primaryName, fallbackCatName) {
  const p = String(primaryName || '').trim();
  const c = String(fallbackCatName || '').trim();
  // Prefer specific garment/operation match in primary name first
  for (const [re, file] of POS_IMG_RULES) {
    if (re.test(p)) return 'apps/img/' + file;
  }
  // Then match category name
  for (const [re, file] of POS_IMG_RULES) {
    if (re.test(c)) return 'apps/img/' + file;
  }
  return 'apps/img/cat-tailor.jpg';
}

let currentVisibleServices = [];
let activeCategoryId = 0;

// ─── Categories & Services Grid ─────────────────────────────────────────────
function renderCategoryBtns() {
  const container = document.getElementById('categoryBtns');
  if (!container) return;
  let html = `<button type="button" class="pos2-cat-pill cat-btn ${activeCategoryId === 0 ? 'active' : ''}" onclick="selectCategory(0,this)">الكل</button>`;
  categories.forEach(c => {
    const isOn = activeCategoryId === c.id ? 'active' : '';
    html += `<button type="button" class="pos2-cat-pill cat-btn ${isOn}" onclick="selectCategory(${c.id},this)">${esc(c.name)}</button>`;
  });
  container.innerHTML = html;
}

function selectCategory(catId, btn) {
  activeCategoryId = catId;
  document.querySelectorAll('.cat-btn').forEach(b => b.classList.remove('active'));
  if (btn) btn.classList.add('active');
  const filtered = catId === 0 ? allServices : allServices.filter(s => s.category_id === catId);
  populateServiceSelect(filtered);
  renderServiceGrid(filtered);
  document.getElementById('itemCategory').value = catId || '';
  document.getElementById('itemService').value = '';
  document.getElementById('itemPrice').value = '';
  document.getElementById('itemBarcode').value = '';
  const svcSearch = document.getElementById('svcSearchInput');
  if (svcSearch) svcSearch.value = '';
}

function filterServicesBySearch(query) {
  const q = (query || '').trim().toLowerCase();
  if (!q) {
    const filtered = activeCategoryId === 0 ? allServices : allServices.filter(s => s.category_id === activeCategoryId);
    renderServiceGrid(filtered);
    return;
  }
  const filtered = allServices.filter(s =>
    (s.name && s.name.toLowerCase().includes(q)) ||
    (s.cat_name && s.cat_name.toLowerCase().includes(q)) ||
    (s.barcode && s.barcode.toLowerCase().includes(q))
  );
  renderServiceGrid(filtered);
}

function getCartQtyMap() {
  const map = {};
  invoiceItems.forEach(it => {
    if (it.service_id) map[it.service_id] = (map[it.service_id] || 0) + Number(it.quantity || 1);
  });
  return map;
}

function renderServiceGrid(services) {
  currentVisibleServices = services || [];
  const grid = document.getElementById('servicesGrid');
  if (!grid) return;
  if (!currentVisibleServices.length) {
    grid.innerHTML = '<div style="grid-column:1/-1;text-align:center;padding:36px 16px;color:#9ca3af;font-size:15px;font-weight:700;">لا توجد خدمات مطابقة للبحث</div>';
    return;
  }
  const qtyMap = getCartQtyMap();
  const cur = settings.currency || 'ج.م';
  grid.innerHTML = currentVisibleServices.map(s => {
    const qty = qtyMap[s.id] || 0;
    return `
      <div class="pos2-card${qty > 0 ? ' in-cart' : ''}" onclick="addServiceFromGrid(${s.id})" title="${esc(s.name)}">
        ${qty > 0 ? `<div class="pos2-card-qty">×${qty}</div>` : ''}
        <div class="pos2-card-title">${esc(s.name)}</div>
        <div class="pos2-card-foot">
          <span class="pos2-card-price">${s.sell_price} ${cur}</span>
        </div>
      </div>
    `;
  }).join('');
}

function refreshServiceGridBadges() {
  if (currentVisibleServices && currentVisibleServices.length) {
    renderServiceGrid(currentVisibleServices);
  }
}

function addServiceFromGrid(svcId) {
  const svc = allServices.find(s => s.id === svcId);
  if(!svc) return;
  
  const exist = invoiceItems.find(i=>i.service_id===svc.id && i.sell_price===svc.sell_price && parseFloat(i.item_discount)===0);
  if(exist) {
    exist.quantity++;
    exist.total = exist.quantity * exist.sell_price;
  } else {
    invoiceItems.push({
      service_id: svc.id,
      category_name: svc.cat_name || 'بدون قسم',
      service_name: svc.name,
      barcode: svc.barcode,
      sell_price: svc.sell_price,
      quantity: 1,
      item_discount: 0,
      total: svc.sell_price
    });
  }
  renderItemsTable();
  recalcTotals();
}

function populateCategorySelect() {
  const sel = document.getElementById('itemCategory');
  sel.innerHTML = '<option value="">الكل</option>';
  categories.forEach(c=>{ sel.innerHTML+=`<option value="${c.id}">${c.name}</option>`; });
}

function populateServiceSelect(services) {
  const sel = document.getElementById('itemService');
  sel.innerHTML = '<option value="">اختر الخدمة</option>';
  services.forEach(s=>{ sel.innerHTML+=`<option value="${s.id}" data-price="${s.sell_price}" data-barcode="${s.barcode||''}" data-cat="${s.cat_name||''}">${s.name}</option>`; });
}

function loadCategoryServices() {
  const catId = parseInt(document.getElementById('itemCategory').value) || 0;
  const filtered = catId===0 ? allServices : allServices.filter(s=>s.category_id===catId);
  populateServiceSelect(filtered);
  renderServiceGrid(filtered);
}

function onServiceSelect() {
  const sel = document.getElementById('itemService');
  const opt = sel.options[sel.selectedIndex];
  if(!opt || !opt.value) return;
  document.getElementById('itemPrice').value = opt.dataset.price || '0';
  document.getElementById('itemBarcode').value = opt.dataset.barcode || '';
}

function lookupBarcode() {
  const bc = document.getElementById('itemBarcode').value.trim();
  if(!bc) return;
  const svc = allServices.find(s=>s.barcode===bc);
  if(!svc){ showToast('لم يتم العثور على الباركود','warning'); return; }
  document.getElementById('itemService').value = svc.id;
  document.getElementById('itemPrice').value = svc.sell_price;
  addItemToInvoice();
}

// ─── Add Item ─────────────────────────────────────────────────────────────────
function addItemToInvoice() {
  const svcSel = document.getElementById('itemService');
  const opt = svcSel.options[svcSel.selectedIndex];
  const price = parseFloat(document.getElementById('itemPrice').value)||0;
  const qty = parseInt(document.getElementById('itemQty').value)||1;
  const discount = parseFloat(document.getElementById('itemDiscount').value)||0;
  const barcode = document.getElementById('itemBarcode').value.trim();

  let svcId = null, svcName = 'خدمة يدوية', catName = '';
  if(opt && opt.value){
    svcId = parseInt(opt.value);
    svcName = opt.text;
    catName = opt.dataset.cat || '';
  }
  if(price<=0){ showToast('يرجى إدخال السعر','error'); return; }

  const priceAfterDiscount = price - discount;
  const total = (priceAfterDiscount * qty);

  invoiceItems.push({ service_id:svcId, category_name:catName, service_name:svcName,
    barcode, sell_price:price, quantity:qty, item_discount:discount, total });

  renderItemsTable();
  recalcTotals();
  // Reset entry fields
  document.getElementById('itemService').value='';
  document.getElementById('itemPrice').value='';
  document.getElementById('itemQty').value='1';
  document.getElementById('itemDiscount').value='0';
  document.getElementById('itemBarcode').value='';
  document.getElementById('itemService').focus();
}

// ─── Render Table ─────────────────────────────────────────────────────────────
function renderItemsTable() {
  const tbody = document.getElementById('invoiceItemsBody');
  const isSaved = lastSavedInvoice !== null;
  const isPriceEditDisabled = isSaved || (Number(settings.prevent_cashier_price_edit) === 1 && sessionRole === 'cashier');
  const isDiscountEditDisabled = isSaved || (Number(settings.cashier_prevent_discount) === 1 && sessionRole === 'cashier');

  if (!invoiceItems.length) {
    tbody.innerHTML = `<tr id="emptyRow"><td colspan="7" class="pos2-empty">اختر الخدمات من القائمة لإضافتها للفاتورة</td></tr>`;
    refreshServiceGridBadges();
    return;
  }
  tbody.innerHTML = invoiceItems.map((item, i) => `
    <tr>
      <td style="text-align:center;color:#9ca3af;font-size:11px;font-weight:700;">${i + 1}</td>
      <td>
        <div style="font-weight:800;color:#111;font-size:12px;line-height:1.25;">${esc(item.service_name)}</div>
        <div style="font-size:10px;color:#9ca3af;margin-top:1px;">${esc(item.category_name || 'عام')}</div>
      </td>
      <td style="text-align:center;">
        <input type="number" class="pos2-num-input" value="${item.sell_price}" min="0" step="0.5"
          onchange="updateItemPrice(${i}, this.value)" ${isPriceEditDisabled ? 'disabled' : ''} />
      </td>
      <td style="text-align:center;">
        <div class="pos2-qty-ctrl">
          <button type="button" onclick="stepQty(${i}, -1)" ${isSaved ? 'disabled' : ''}>−</button>
          <input type="number" value="${item.quantity}" min="1" onchange="updateQty(${i}, this.value)" ${isSaved ? 'disabled' : ''} />
          <button type="button" onclick="stepQty(${i}, 1)" ${isSaved ? 'disabled' : ''}>+</button>
        </div>
      </td>
      <td style="text-align:center;">
        <input type="number" class="pos2-num-input" value="${item.item_discount}" min="0"
          onchange="updateItemDiscount(${i}, this.value)" ${isDiscountEditDisabled ? 'disabled' : ''} />
      </td>
      <td style="text-align:center;font-weight:900;color:#111;font-size:12.5px;">${fmt(item.total)}</td>
      <td style="text-align:center;">${isSaved ? '—' : `<button type="button" class="pos2-del-btn" onclick="removeItem(${i})" title="حذف">✕</button>`}</td>
    </tr>
  `).join('');
  refreshServiceGridBadges();
}

function stepQty(idx, delta) {
  const item = invoiceItems[idx];
  if (!item) return;
  const next = Number(item.quantity || 1) + delta;
  if (next < 1) {
    removeItem(idx);
    return;
  }
  updateQty(idx, next);
}

function updateQty(idx, val) {
  const qty = parseInt(val)||1;
  const item = invoiceItems[idx];
  item.quantity = qty;
  item.total = (item.sell_price - item.item_discount) * qty;
  renderItemsTable();
  recalcTotals();
}

function updateItemDiscount(index, val) {
  const d = parseFloat(val)||0;
  invoiceItems[index].item_discount = d;
  invoiceItems[index].total = (invoiceItems[index].sell_price - d) * invoiceItems[index].quantity;
  renderItemsTable();
  recalcTotals();
}

function updateItemPrice(index, val) {
  const p = parseFloat(val)||0;
  invoiceItems[index].sell_price = p;
  invoiceItems[index].total = (p - invoiceItems[index].item_discount) * invoiceItems[index].quantity;
  renderItemsTable();
  recalcTotals();
}

function removeItem(idx) {
  invoiceItems.splice(idx,1);
  renderItemsTable();
  recalcTotals();
}

// ─── Pickup appointment (internal) ───────────────────────────────────────────
// Printed on the receipt for the shop staff. Never sent to the customer app.
function defaultPickup() {
  const hours = Number(settings.default_turnaround_hours) > 0 ? Number(settings.default_turnaround_hours) : 48;
  const d = new Date(Date.now() + hours * 3600 * 1000);
  const pad = n => String(n).padStart(2, '0');
  return { date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
           time: `${pad(d.getHours())}:${pad(d.getMinutes())}` };
}

function setPickupDefault() {
  const p = defaultPickup();
  const dEl = document.getElementById('pickupDate');
  const tEl = document.getElementById('pickupTime');
  if (dEl) dEl.value = p.date;
  if (tEl) tEl.value = p.time;
}

function readPickupAt() {
  const dEl = document.getElementById('pickupDate');
  const tEl = document.getElementById('pickupTime');
  const d = dEl ? dEl.value : '';
  if (!d) return null;
  const t = (tEl && tEl.value) ? tEl.value : '00:00';
  return d + ' ' + t;
}

// ─── Express (مستعجل) ────────────────────────────────────────────────────────
// Surcharge is chosen per invoice: 0, 50 or 100 percent, applied to the amount
// after discounts. Nothing is added unless the button is picked.
let expressPercent = 0;

function setExpress(pct) {
  expressPercent = Number(pct) || 0;
  document.querySelectorAll('#expressSeg button').forEach(b => {
    const on = Number(b.dataset.pct) === expressPercent;
    b.classList.toggle('is-on', on);
  });
  recalcTotals();
}

function expressAmountFor(base) {
  if (!(expressPercent > 0)) return 0;
  return Math.round(base * expressPercent) / 100;
}

// ─── Totals ───────────────────────────────────────────────────────────────────
function recalcTotals() {
  const subtotal = invoiceItems.reduce((s,i)=>s+(i.sell_price*i.quantity),0);
  const itemDiscounts = invoiceItems.reduce((s,i)=>s+(i.item_discount*i.quantity),0);

  let discountAmt = parseFloat(document.getElementById('discountAmount').value)||0;
  const discountPct = parseFloat(document.getElementById('discountPercent').value)||0;

  // Business rule: % first, then override with fixed if > 0
  let totalDiscount = itemDiscounts;
  if(discountPct>0) {
    totalDiscount = itemDiscounts + ((subtotal-itemDiscounts) * discountPct/100);
    // sync amount field
    document.getElementById('discountAmount').value = fmt((subtotal-itemDiscounts)*discountPct/100);
  }
  if(discountAmt>0 && discountPct===0) {
    totalDiscount = itemDiscounts + discountAmt;
  }

  const baseAfterDiscount = Math.max(0, subtotal - totalDiscount);
  const expressAmt = expressAmountFor(baseAfterDiscount);
  window._expressAmt = expressAmt;
  totalDiscount += (window._loyaltyDisc || 0);
  const netTotal = Math.max(0, subtotal - totalDiscount + expressAmt);
  const paid = parseFloat(document.getElementById('amountPaid').value)||0;
  const remaining = Math.max(0, netTotal - paid);
  const totalQty = invoiceItems.reduce((s,i)=>s+i.quantity,0);

  document.getElementById('totalQtyDisplay').textContent = totalQty;
  document.getElementById('subtotalDisplay').textContent = fmt(subtotal);
  document.getElementById('discountDisplay').textContent = fmt(totalDiscount);
  document.getElementById('netTotalDisplay').textContent = fmt(netTotal);
  const exItem = document.getElementById('expressItem'), exSep = document.getElementById('expressSep'), exVal = document.getElementById('expressDisplay');
  if (exItem) { exItem.style.display = expressPercent > 0 ? '' : 'none'; exVal.textContent = fmt(expressAmt); }
  if (exSep) exSep.style.display = expressPercent > 0 ? '' : 'none';
  document.getElementById('paidDisplay').textContent = fmt(paid);
  document.getElementById('remainingDisplay').textContent = fmt(remaining);
  if (currentCustomer()) updatePointsStrip();
}

function payFull() {
  const net = parseFloat(document.getElementById('netTotalDisplay').textContent)||0;
  document.getElementById('amountPaid').value = fmt(net);
  recalcTotals();
}

// ─── Payment & Checkout Modal Flow ──────────────────────────────────────────
let pendingAction = null; // 'save' | 'saveAndPrint' | 'savePrintAndWhatsApp'

function selectPaymentMethodCard(method) {
  document.getElementById('selectedPaymentMethod').value = method;
  
  // Update card active classes
  const cards = {
    'نقدي': 'methodCard-cash',
    'فودافون كاش': 'methodCard-vodafone',
    'إنستا باي': 'methodCard-instapay'
  };
  Object.keys(cards).forEach(key => {
    const el = document.getElementById(cards[key]);
    if (el) {
      if (key === method) el.classList.add('active');
      else el.classList.remove('active');
    }
  });
}

function setCheckoutPaid(amount) {
  document.getElementById('checkoutAmountPaid').value = Number(amount).toFixed(2);
  onCheckoutPaidChange();
}

function setCheckoutPaidFull() {
  const netTotal = parseFloat(document.getElementById('netTotalDisplay').textContent) || 0;
  document.getElementById('checkoutAmountPaid').value = fmt(netTotal);
  onCheckoutPaidChange();
}

function onCheckoutPaidChange() {
  const netTotal = parseFloat(document.getElementById('netTotalDisplay').textContent) || 0;
  const paid = parseFloat(document.getElementById('checkoutAmountPaid').value) || 0;
  const rem = Math.max(0, netTotal - paid);
  document.getElementById('checkoutRemaining').textContent = fmt(rem) + ' جنيه';
}

function showCheckoutError(msg) {
  const box = document.getElementById('checkoutErrorBox');
  if (!box) return;
  if (!msg) { box.style.display = 'none'; box.textContent = ''; return; }
  box.textContent = msg;
  box.style.display = 'block';
  box.scrollIntoView({ block: 'nearest' });
}

let _checkoutSaving = false;

async function openCheckoutModal(action) {
  if (!invoiceItems.length) {
    showToast('لا توجد أصناف في الفاتورة', 'error');
    return;
  }

  handleCustomerSelect();
  showCheckoutError('');
  window._loyaltyDisc = 0;
  window._redeemPoints = null;
  window._ladderOff = false;
  window._ladderInit = false;
  recalcTotals();

  pendingAction = action;
  const netTotal = parseFloat(document.getElementById('netTotalDisplay').textContent) || 0;

  document.getElementById('checkoutNetTotal').textContent = fmt(netTotal) + ' جنيه';
  document.getElementById('checkoutAmountPaid').value = '0';
  document.getElementById('checkoutRemaining').textContent = fmt(netTotal) + ' جنيه';

  // Default tailor smartly: craftsman's tailor -> last used -> logged-in employee -> first tailor -> first employee
  const tailorSel = document.getElementById('checkoutTailorSelect');
  if (tailorSel) {
    const opts = Array.prototype.slice.call(tailorSel.options).filter(o => o.value);
    let want = window._craftsmanTailor ? String(window._craftsmanTailor) : '';
    if (!want) { try { want = localStorage.getItem('elTarzy_lastTailor') || ''; } catch (e) {} }
    if (!want) {
      const emp = sessionStorage.getItem('elTarzy_employeeId') || '';
      if (emp && opts.some(o => o.value === String(emp))) want = String(emp);
    }
    if (!want && window.allEmployees) {
      const firstTailor = window.allEmployees.find(e => e.employee_type === 'ترزي' || /خياط|ترزي|صنايعي/.test(e.job_title || ''));
      if (firstTailor && opts.some(o => o.value === String(firstTailor.id))) want = String(firstTailor.id);
    }
    if (!want && opts.length === 1) want = opts[0].value;
    if (!want || !opts.some(o => o.value === want)) want = '';
    tailorSel.value = want;
  }

  // Default payment method: Cash
  selectPaymentMethodCard('نقدي');

  openModal('checkoutModal');
  await renderCheckoutPoints();
}

async function executeConfirmedCheckout() {
  if (_checkoutSaving) return;
  showCheckoutError('');

  const tailorSel = document.getElementById('checkoutTailorSelect');
  const tailorId = tailorSel ? tailorSel.value : '';
  if (!tailorId) {
    showCheckoutError('يرجى اختيار الخياط / الصنايعي المنفذ أولاً لإتمام الفاتورة');
    if (tailorSel) tailorSel.focus();
    return;
  }

  const paidInput = document.getElementById('checkoutAmountPaid');
  const paidVal = paidInput ? paidInput.value : '';
  if (paidVal === '' || isNaN(parseFloat(paidVal)) || parseFloat(paidVal) < 0) {
    showCheckoutError('يرجى إدخال المبلغ المدفوع بشكل صحيح (أو 0 في حالة الآجل)');
    if (paidInput) paidInput.focus();
    return;
  }

  const paid = parseFloat(paidVal);
  const method = document.getElementById('selectedPaymentMethod').value || 'نقدي';

  // Sync hidden fields on main page
  document.getElementById('amountPaid').value = paid;

  // Determine treasury_type
  let treasuryType = 'الخزينة';
  if (method === 'فودافون كاش') treasuryType = 'فودافون كاش';
  else if (method === 'إنستا باي') treasuryType = 'إنستا باي';

  const confirmBtn = document.getElementById('btnConfirmCheckout');
  _checkoutSaving = true;
  if (confirmBtn) confirmBtn.disabled = true;

  const action = pendingAction;
  try {
    const success = await doSaveInvoice({
      tailor_id: parseInt(tailorId, 10),
      payment_method: method,
      treasury_type: treasuryType,
      amount_paid: paid
    }, action !== 'save');

    if (success) {
      pendingAction = null;
      closeModal('checkoutModal');
      if (action === 'saveAndPrint') {
        printReceipt(false);
      } else if (action === 'savePrintAndWhatsApp') {
        printReceipt(true);
      }
    }
  } finally {
    _checkoutSaving = false;
    if (confirmBtn) confirmBtn.disabled = false;
  }
}

// ─── Button Interceptors ──────────────────────────────────────────────────────
function saveInvoice() {
  openCheckoutModal('save');
}

function saveAndPrint() {
  openCheckoutModal('saveAndPrint');
}

function savePrintAndWhatsApp() {
  openCheckoutModal('savePrintAndWhatsApp');
}

// ─── Actual Save Invoice ──────────────────────────────────────────────────────
async function doSaveInvoice(checkoutData, isPrint = false) {
  const subtotal = parseFloat(document.getElementById('subtotalDisplay').textContent)||0;
  const discountAmt = parseFloat(document.getElementById('discountAmount').value)||0;
  const discountPct = parseFloat(document.getElementById('discountPercent').value)||0;
  const netTotal = parseFloat(document.getElementById('netTotalDisplay').textContent)||0;
  const amtPaid = checkoutData.amount_paid;
  const remaining = Math.max(0, netTotal - amtPaid);

  // A name typed into the customer box but never picked from the list used to be
  // dropped silently: the invoice saved with no customer, no WhatsApp number and
  // nothing for the customer app to show. Save the customer instead.
  let custId = parseInt(document.getElementById('customerSelect').value) || null;
  if (!custId) {
    const typed = (document.getElementById('customerSearchInput').value || '').trim();
    if (typed) {
      // A number typed on its own is the customer's key. Find the row before
      // making a second one with the same phone: two rows for one person is how
      // an invoice ends up on an account the app never shows.
      const typedNorm = normEgPhone(typed);
      const phoneOnly = typedNorm && typedNorm.length >= 8 && !/[^\d\s+()-]/.test(typed);
      let found = null;
      if (phoneOnly) {
        found = (window.allCustomers || []).find(c => normEgPhone(c.phone) === typedNorm) || null;
        if (!found) {
          const rows = await window.db.query('SELECT id, name, phone FROM customers', []);
          if (rows && rows.success && Array.isArray(rows.data)) {
            found = rows.data.find(c => normEgPhone(c.phone) === typedNorm) || null;
          }
        }
      }
      let nameOnly = '', phonePart = '';
      if (found) {
        nameOnly = found.name || '';
        phonePart = found.phone || '';
        custId = found.id;
      } else {
        const parts = typed.split(' - ');
        nameOnly = (parts[0] || '').trim();
        phonePart = parts.length > 1 ? parts.slice(1).join(' - ').trim() : '';
      }
      if (!custId && nameOnly) {
        let byName = (window.allCustomers || []).find(c => c.name === nameOnly && ((c.phone || '') === phonePart));
        if (!byName && phonePart) {
          const wantPhone = normEgPhone(phonePart);
          const rows = await window.db.query('SELECT id, name, phone FROM customers', []);
          if (rows && rows.success && Array.isArray(rows.data)) {
            byName = rows.data.find(c => normEgPhone(c.phone) === wantPhone) || null;
          }
        }
        if (byName) {
          custId = byName.id;
        } else {
          const ins = await window.db.run('INSERT INTO customers (name, phone, opening_balance, current_balance) VALUES (?,?,0,0)', [nameOnly, phonePart]);
          if (ins && ins.success && ins.lastInsertRowid) {
            custId = ins.lastInsertRowid;
            if (!window.allCustomers) window.allCustomers = [];
            window.allCustomers.push({ id: custId, name: nameOnly, phone: phonePart });
            const dl = document.getElementById('customersList');
            if (dl) dl.innerHTML += '<option value="' + nameOnly + ' - ' + phonePart + '"></option>';
          }
        }
      }
      if (custId) document.getElementById('customerSelect').value = custId;
    }
  }

  const invoiceData = {
    customer_id: custId,
    employee_id: parseInt(document.getElementById('employeeSelect')?.value)||null,
    tailor_id: checkoutData.tailor_id || null,
    invoice_date: document.getElementById('invoiceDate').value,
    invoiceNumber: window._resumedInvoiceNumber || null,
    payment_method: checkoutData.payment_method || 'نقدي',
    invoice_type: null,
    treasury_type: checkoutData.treasury_type || 'الخزينة',
    subtotal, discount_percent:discountPct, discount_amount:discountAmt,
    net_total:netTotal, amount_paid:amtPaid, remaining,
    notes: document.getElementById('invoiceNotes').value,
    pickup_at: readPickupAt(),
    express_percent: expressPercent,
    express_amount: window._expressAmt || 0,
    loyalty_discount: window._loyaltyDisc || 0,
    redeem_points: window._redeemPoints || null,
    from_craftsman_id: window._fromCraftsman || null
  };
  window._resumedInvoiceNumber = null;

  const res = await window.db.saveInvoice(invoiceData, invoiceItems);
  if(res.success){
    const earnedPts = Number(res.data.pointsEarned) || 0;
    const redeemedPts = Number(res.data.pointsRedeemed) || 0;
    if (custId && window.allCustomers) {
      const custObj = window.allCustomers.find(c => c.id === custId);
      if (custObj) {
        custObj.points_balance = Math.max(0, (Number(custObj.points_balance) || 0) - redeemedPts + earnedPts);
      }
    }
    window._fromCraftsman = null; window._craftsmanTailor = null; window._loyaltyDisc = 0; window._redeemPoints = null;
    loadSuspendedCount();
    if (invoiceData.tailor_id) { try { localStorage.setItem('elTarzy_lastTailor', String(invoiceData.tailor_id)); } catch (e) {} }
    lastSavedInvoice = { ...invoiceData, items:[...invoiceItems], invoiceNumber:res.data.invoiceNumber, invoiceId:res.data.invoiceId, points_earned: earnedPts };
    try { const q = await window.db.qrDataUrl(res.data.invoiceId); if (q.success) lastSavedInvoice.qrDataUrl = q.data; } catch (e) {}
    // The invoice is finished: clear the screen now, while the success window
    // holds the finished invoice for printing and WhatsApp. Before this, the
    // invoice stayed on the sales screen with its number, customer and points
    // until he cleared it by hand, so the next customer started on the last
    // customer's points.
    const savedCust = custId ? (window.allCustomers || []).find(c => c.id === custId) : null;
    lastSavedInvoice.customer_phone = savedCust ? (savedCust.phone || null) : null;
    lastSavedInvoice.customer_name = savedCust ? (savedCust.name || null) : null;
    lastSavedInvoice.points_earned = earnedPts;
    resetInvoiceForm();
    refreshInvoiceNumber();
    // Push invoice & points to cloud immediately in background so customer phone updates fast.
    if (window.cloudSync && typeof window.cloudSync.now === 'function') {
      window.cloudSync.now().catch(() => {});
    }

    // ── عرض نافذة النجاح (فقط إذا كان الإجراء حفظ فقط بدون طباعة) ──
    if (!isPrint) {
      document.getElementById('savedInvNum').textContent = `فاتورة رقم: ${res.data.invoiceNumber}`;
      const ptsNote = earnedPts > 0 ? ` | ⭐ +${earnedPts} نقطة` : '';
      document.getElementById('savedInvTotal').textContent = `الإجمالي: ${fmt(netTotal)} جنيه | المدفوع: ${fmt(amtPaid)} | المتبقي: ${fmt(remaining)}${ptsNote}`;
      
      const customerPhone = getSelectedCustomerPhone();
      const waBtn = document.getElementById('savedModalWaBtn');
      if (waBtn) {
        waBtn.style.display = customerPhone ? 'inline-flex' : 'none';
      }
      
      openModal('savedModal');
    }
    showToast(earnedPts > 0 ? `تم حفظ الفاتورة بنجاح (+${earnedPts} نقطة للعميل)` : 'تم حفظ الفاتورة بنجاح', 'success');
    return true;
  } else {
    showCheckoutError('خطأ في الحفظ: ' + res.error);
    showToast('خطأ في الحفظ: '+res.error,'error');
    return false;
  }
}

// ── مساعد: جلب رقم هاتف العميل المختار ──────────────────────────────────────
function getSelectedCustomerPhone() {
  const custId = document.getElementById('customerSelect').value;
  // The screen is cleared as soon as the invoice saves, so the finished
  // invoice's customer is the one to message, not whoever is selected now.
  if (!custId) return (lastSavedInvoice && lastSavedInvoice.customer_phone) || null;
  if (!window.allCustomers) return null;
  const cust = window.allCustomers.find(c => c.id === parseInt(custId));
  return cust?.phone || null;
}

function getSelectedCustomerName() {
  const custId = document.getElementById('customerSelect').value;
  if (!custId) return (lastSavedInvoice && lastSavedInvoice.customer_name) || 'عميلنا العزيز';
  if (!window.allCustomers) return 'عميلنا العزيز';
  const cust = window.allCustomers.find(c => c.id === parseInt(custId));
  return cust?.name || 'عميلنا العزيز';
}

// ── إرسال واتساب من نافذة النجاح (بعد حفظ الفاتورة) ──────────────────────────
async function sendWhatsApp() {
  if (!lastSavedInvoice) { showToast('لا توجد فاتورة محفوظة', 'error'); return; }

  const phone = getSelectedCustomerPhone();
  if (!phone) { showToast('العميل ليس لديه رقم هاتف مسجل', 'warning'); return; }

  const status = await window.whatsapp.getStatus();
  if (!status.ready) {
    showToast('واتساب غير متصل — تحقق من الإعدادات', 'warning');
    return;
  }

  const shopName = settings.company_name || 'الترزي';
  const customerName = getSelectedCustomerName();
  
  const tailorSelect = document.getElementById('checkoutTailorSelect') || document.getElementById('tailorSelect');
  let tailorName = 'غير محدد';
  if (lastSavedInvoice?.tailor_id && window.allEmployees) {
    const t = window.allEmployees.find(e => e.id === parseInt(lastSavedInvoice.tailor_id));
    if (t) tailorName = t.name;
  } else if (tailorSelect && tailorSelect.selectedIndex >= 0) {
    tailorName = tailorSelect.options[tailorSelect.selectedIndex]?.text || 'غير محدد';
  }
  if (!tailorName || tailorName === 'بدون خياط' || tailorName.includes('--')) tailorName = 'غير محدد';
  const now = new Date();
  const timeStr = now.toLocaleTimeString('ar-EG-u-nu-latn', { hour: '2-digit', minute:'2-digit' });

  const res = await window.whatsapp.sendInvoiceConfirm({
    phone,
    customerName,
    invoiceNumber: lastSavedInvoice.invoiceNumber,
    total: fmt(lastSavedInvoice.net_total || 0),
    paid: fmt(lastSavedInvoice.amount_paid || 0),
    remaining: fmt(lastSavedInvoice.remaining || 0),
    shopName,
    tailorName: tailorName,
    date: lastSavedInvoice.invoice_date,
    time: timeStr
  });

  if (res.success) {
    showToast('✅ تم إرسال واتساب للعميل!', 'success');
  } else {
    showToast(`❌ فشل الإرسال: ${res.error}`, 'error');
  }
}

// ── إرسال واتساب من سجل الفواتير ───────────────────────────────────────────────
async function sendWhatsAppFromHistory(inv) {
  const phone = inv.customer_phone;
  if (!phone) { showToast('العميل ليس لديه رقم هاتف مسجل', 'warning'); return; }

  const status = await window.whatsapp.getStatus();
  if (!status.ready) {
    showToast('واتساب غير متصل — تحقق من الإعدادات', 'warning');
    return;
  }

  const shopName = settings.company_name || 'الترزي';
  const customerName = inv.customer_name || 'عميلنا العزيز';

  const res = await window.whatsapp.sendInvoiceConfirm({
    phone, 
    customerName,
    invoiceNumber: inv.invoice_number,
    total: fmt(inv.net_total || 0),
    paid: fmt(inv.amount_paid || 0),
    remaining: fmt(inv.remaining || 0),
    shopName,
    tailorName: inv.tailor_name || 'غير محدد',
    date: inv.invoice_date || '',
    time: ''
  });

  if (res && res.success) {
    showToast('✅ تم إرسال واتساب للعميل!', 'success');
  } else {
    showToast(`❌ فشل الإرسال: ${res?.error || 'خطأ غير معروف'}`, 'error');
  }
}

// ─── Print Receipt ────────────────────────────────────────────────────────────
function buildReceiptHTML(inv) {
  const cur = settings.currency || 'جنيه';
  const items = inv.items || invoiceItems || [];
  const totalQty = items.reduce((s, it) => s + (Number(it.quantity) || 0), 0);
  const itemsRows = items.map((item, i) => `
    <tr>
      <td style="border-bottom:1px dotted #000;text-align:center;padding:2.5px 1px;font-weight:400;">${i + 1}</td>
      <td style="border-bottom:1px dotted #000;padding:2.5px 2px;font-weight:400;word-break:break-word;">${item.service_name}</td>
      <td style="border-bottom:1px dotted #000;text-align:center;padding:2.5px 2px;font-weight:400;">${item.quantity}</td>
      <td style="border-bottom:1px dotted #000;text-align:center;padding:2.5px 2px;font-weight:400;">${fmt(item.sell_price)}</td>
      <td style="border-bottom:1px dotted #000;text-align:center;padding:2.5px 2px;font-weight:500;">${fmt(item.total)}</td>
    </tr>`).join('');

  const invNum = inv.invoiceNumber || inv.invoice_number || currentInvoiceNumber;
  const rawDate = inv.invoice_date || inv.created_at || new Date().toISOString();
  const d = new Date(String(rawDate).length <= 10 ? rawDate + 'T' + (inv.invoice_time || '00:00') : rawDate);
  // his rule: dd/mm/yyyy and 24-hour times everywhere
  const ddmm = (x) => String(x.getDate()).padStart(2, '0') + '/' + String(x.getMonth() + 1).padStart(2, '0') + '/' + x.getFullYear();
  const hhmm = (x) => String(x.getHours()).padStart(2, '0') + ':' + String(x.getMinutes()).padStart(2, '0') + ':' + String(x.getSeconds()).padStart(2, '0');
  const date = isNaN(d) ? String(rawDate) : ddmm(d);
  // the printed time is the invoice's own time; a date with no time source
  // must not print 00:00:00
  const createdTime = (String(inv.created_at || '').match(/\d{2}:\d{2}(:\d{2})?/) || [])[0];
  const time = inv.invoice_time || createdTime || '';
  const pickupAt = inv.pickup_at || (typeof readPickupAt === 'function' ? readPickupAt() : null);

  // One field per line, label on the right and value on the left, in his order.
  const row = (label, value, strong) => `<div style="display:flex;justify-content:space-between;align-items:baseline;gap:4px;margin-bottom:2.5px;"><span style="white-space:nowrap;font-weight:400;">${label}</span><span style="font-weight:${strong ? '600' : '500'};text-align:left;word-break:break-word;">${value}</span></div>`;

  // his rule: the slip carries the word EXPRESS in English and nothing else -
  // no percentage, no surcharge line, no Arabic, no box
  const expressLabel = Number(inv.express_percent || 0) > 0
    ? `<div style="text-align:center;margin:3px 0;font-size:11px;font-weight:600;letter-spacing:2px;direction:ltr;">EXPRESS</div>` : '';

  const safeLogo = settings.logo_path ? 'file:///' + settings.logo_path.replace(/\\/g, '/') : '';
  // His own artwork ships with the app, so the slip carries the shop's mark on a
  // fresh install with no logo path set. A logo he picks in settings still wins.
  // Absolute file:// URL: the receipt prints from a temp document, so a relative
  // path would resolve against the temp folder and show a broken image.
  const logoSrc = safeLogo || new URL('assets/el-tarzy-logo.jpg', document.baseURI).href;
  const logoHTML = `<div style="text-align:center;margin-bottom:2px;"><img src="${logoSrc}" style="width:${safeLogo ? '70%' : '100%'};max-height:${safeLogo ? '40px' : '30mm'};object-fit:contain;display:block;margin:0 auto;"></div>`;

  const shopTitle = (settings.company_name && String(settings.company_name).trim()) ? String(settings.company_name).trim() : 'الترزي';
  const phones = [...new Set([settings.phone, settings.wa_phone1, settings.wa_phone2].map(x => (x || '').trim()).filter(Boolean))];
  const addrHTML = settings.address ? `<div style="text-align:center;font-size:9.5px;font-weight:400;line-height:1.35;word-break:break-word;">العنوان: ${settings.address}</div>` : '';
  const phoneHTML = phones.length ? `<div style="text-align:center;font-size:9.5px;font-weight:400;line-height:1.35;direction:rtl;">تليفون: <span dir="ltr">${phones.join(' - ')}</span></div>` : '';

  const tailorSelect = document.getElementById('checkoutTailorSelect') || document.getElementById('tailorSelect');
  const custSelect = document.getElementById('customerSelect');
  let tailorName = inv.tailor_name || inv.tailorName;
  if (!tailorName && inv.tailor_id && window.allEmployees) {
    const tEmp = window.allEmployees.find(e => e.id === parseInt(inv.tailor_id));
    if (tEmp) tailorName = tEmp.name;
  }
  if (!tailorName && tailorSelect && tailorSelect.selectedIndex >= 0) {
    tailorName = tailorSelect.options[tailorSelect.selectedIndex]?.text;
  }
  const tailorHTML = (settings.show_tailor_name && tailorName && tailorName !== 'اختر الخياط...' && tailorName !== 'بدون خياط' && !tailorName.includes('--'))
    ? row('الخياط:', tailorName) : '';

  let custName = 'عميل نقدي';
  let custPhone = '';
  if (inv.customer_name) {
    custName = inv.customer_name;
    custPhone = inv.customer_phone;
  } else if (inv.customer_id && window.allCustomers) {
    const c = window.allCustomers.find(x => x.id == inv.customer_id);
    if (c) { custName = c.name; custPhone = c.phone || ''; }
  } else if (custSelect && custSelect.value && window.allCustomers) {
    const c = window.allCustomers.find(x => x.id == custSelect.value);
    if (c) { custName = c.name; custPhone = c.phone || ''; }
  }
  const hasPhone = settings.show_customer_phone !== 0 && custPhone && custPhone !== 'null' && String(custPhone).trim() !== '';
  const custPhoneHTML = hasPhone ? row('ت.العميل:', custPhone) : '';

  const notesStr = inv.notes || (document.getElementById('invoiceNotes') ? document.getElementById('invoiceNotes').value : '') || '';
  const invoiceNotesHTML = notesStr ? `<div style="margin-top:3px;font-size:9.5px;font-weight:400;border:1px dashed #000;padding:2px 4px;line-height:1.35;word-break:break-word;">ملاحظات: ${notesStr}</div>` : '';
  const settingsNotesHTML = settings.receipt_notes ? `<div style="text-align:center;font-size:9px;font-weight:400;margin-top:2px;line-height:1.4;word-break:break-word;">${settings.receipt_notes}</div>` : '';

  const discTotal = Number(inv.discount_amount || 0) + Number(inv.loyalty_discount || 0);

  const qrHTML = inv.qrDataUrl
    ? `<div style="text-align:center;margin-top:5px;">
         <img src="${inv.qrDataUrl}" style="width:30mm;height:30mm;display:block;margin:0 auto;image-rendering:pixelated;" />
         <div style="font-size:9px;font-weight:700;margin-top:2px;">امسح الكود لمتابعة أو إنهاء الطلب</div>
       </div>`
    : '';

  return `
    <div class="receipt" style="
      width:100%;
      box-sizing:border-box;
      font-family:'IBM Plex Sans Arabic','Tahoma',Arial,sans-serif;
      font-size:11px;
      font-weight:400;
      line-height:1.45;
      color:#000;
      direction:rtl;
      margin:0;
      padding:0;
    ">
      ${logoHTML}
      <div style="text-align:center;font-family:'Aref Ruqaa','IBM Plex Sans Arabic',serif;font-size:20px;font-weight:700;line-height:1.35;word-break:break-word;">${shopTitle}</div>
      ${expressLabel}
      ${addrHTML}
      ${phoneHTML}
      <div style="border-top:1.5px dashed #000;margin:4px 0;"></div>
      ${row('رقم الفاتورة:', `<b dir="ltr">${invNum}</b>`, true)}
      ${row('التاريخ:', date)}
      ${time ? row('الوقت:', time) : ''}
      ${row('العميل:', custName)}
      ${custPhoneHTML}
      ${tailorHTML}
      ${pickupAt ? row('موعد الاستلام:', fmtPickup(pickupAt), true) : ''}
      <div style="border-top:1.5px dashed #000;margin:4px 0;"></div>
      <table style="width:100%;border-collapse:collapse;font-size:10.5px;font-weight:400;table-layout:fixed;line-height:1.35;">
        <colgroup>
          <col style="width:8%;">
          <col style="width:42%;">
          <col style="width:10%;">
          <col style="width:18%;">
          <col style="width:22%;">
        </colgroup>
        <thead><tr style="border-bottom:1.5px solid #000;">
          <th style="text-align:center;padding:2px 1px;font-weight:500;color:#000;">#</th>
          <th style="text-align:right;padding:2px 2px;font-weight:500;color:#000;">الصنف</th>
          <th style="text-align:center;padding:2px 1px;font-weight:500;color:#000;">كمية</th>
          <th style="text-align:center;padding:2px 1px;font-weight:500;color:#000;">السعر</th>
          <th style="text-align:center;padding:2px 1px;font-weight:500;color:#000;">الإجمالي</th>
        </tr></thead>
        <tbody>${itemsRows}</tbody>
      </table>
      <div style="border-top:1.5px dashed #000;margin:4px 0 3px;"></div>
      ${row('إجمالي الكمية:', String(totalQty))}
      ${row('الإجمالي:', `${fmt(inv.subtotal || 0)} ${cur}`)}
      ${row('الخصم:', `${fmt(discTotal)} ${cur}`)}
      <div style="border-top:2px solid #000;margin:3px 0;"></div>
      <div style="display:flex;justify-content:space-between;align-items:baseline;gap:4px;margin-bottom:3px;font-family:'Aref Ruqaa','IBM Plex Sans Arabic',serif;font-size:17px;font-weight:700;line-height:1.4;">
        <span style="white-space:nowrap;">الصافي:</span><span style="text-align:left;">${fmt(inv.net_total || 0)} ${cur}</span>
      </div>
      <div style="border-top:2px solid #000;margin:2px 0 4px;"></div>
      ${row('المدفوع:', `${fmt(inv.amount_paid || 0)} ${cur}`)}
      ${row('الباقي:', `${fmt(inv.remaining || 0)} ${cur}`)}
      ${invoiceNotesHTML}
      <div style="border-top:1.5px dashed #000;margin:5px 0 3px;"></div>
      <div style="text-align:center;font-family:'Aref Ruqaa','IBM Plex Sans Arabic',serif;font-weight:700;font-size:13px;line-height:1.5;">${settings.receipt_footer || 'شكراً لثقتكم ، اناقتكم مسؤوليتنا'}</div>
      <div style="text-align:center;font-size:8.5px;font-weight:400;margin-top:2px;line-height:1.4;">المحل غير مسؤول عن الملابس بعد 14 يوم من تاريخ التسليم</div>
      ${settingsNotesHTML}
      ${qrHTML}
    </div>`;
}

function measureReceiptMM(html) {
  const box = document.createElement('div');
  const printW = (getComputedStyle(document.documentElement).getPropertyValue('--print-w') || '70mm').trim();
  box.style.cssText = 'position:absolute;left:-10000px;top:0;width:' + printW + ';direction:rtl;font-family:\'IBM Plex Sans Arabic\',Tahoma,Arial,sans-serif;';
  box.innerHTML = html;
  document.body.appendChild(box);
  const mm = box.getBoundingClientRect().height / (96 / 25.4);
  box.remove();
  return mm;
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
        openHistoryModal(); // refresh
      } else {
        showToast('خطأ: ' + dbRes.error, 'error');
      }
    } else {
      showToast('مبلغ غير صحيح', 'error');
    }
  }
}

function printAndReset() {
  printReceipt(false);
}

async function directPrintReceipt(withWhatsApp = false) {
  try {
    const inv = lastSavedInvoice || {
      items: invoiceItems,
      invoice_date: document.getElementById('invoiceDate').value,
      subtotal: parseFloat(document.getElementById('subtotalDisplay').textContent) || 0,
      discount_amount: parseFloat(document.getElementById('discountAmount').value) || 0,
      net_total: parseFloat(document.getElementById('netTotalDisplay').textContent) || 0,
      amount_paid: parseFloat(document.getElementById('amountPaid').value) || 0,
      remaining: parseFloat(document.getElementById('remainingDisplay').textContent) || 0
    };
    if (window._printInFlight) return;   // one slip per invoice, never two
    window._printInFlight = true;

    // Guarantee QR code is always generated before printing
    const invId = inv.invoiceId || inv.id;
    if (invId && !inv.qrDataUrl && window.db && typeof window.db.qrDataUrl === 'function') {
      try {
        const q = await window.db.qrDataUrl(invId);
        if (q && q.success && q.data) inv.qrDataUrl = q.data;
      } catch (e) {}
    }

    // Refresh printer & paper width settings from SQLite
    let paperMM = parseInt(settings.paper_width_mm, 10) || 80;
    let printMM = parseInt(settings.print_width_mm, 10) || 0;
    let deviceName = settings.receipt_printer || '';
    try {
      const stRes = await window.db.getSettings();
      if (stRes && stRes.success && stRes.data) {
        settings = { ...settings, ...stRes.data };
        const pw = parseInt(stRes.data.paper_width_mm, 10);
        if ([58, 80, 82].indexOf(pw) >= 0) paperMM = pw;
        printMM = parseInt(stRes.data.print_width_mm, 10) || 0;
        deviceName = stRes.data.receipt_printer || '';
      }
    } catch (e) {}

    const receiptHTML = buildReceiptHTML(inv);

    if (window.electron && typeof window.electron.printReceipt === 'function') {
      const res = await window.electron.printReceipt({
        html: receiptHTML,
        paperWidthMM: paperMM,
        printWidthMM: printMM,
        deviceName
      });
      if (res && res.success === false && res.error) {
        showToast('تعذرت الطباعة: ' + res.error, 'error');
      }
    } else {
      const receiptEl = document.getElementById('receiptPrint');
      receiptEl.innerHTML = receiptHTML;
      await window.electron.print();
    }

    await new Promise(r => setTimeout(r, 300));

    if (withWhatsApp) {
      await sendWhatsApp();
    }

    // Start fresh invoice after direct printing/messaging
    newInvoice();
  } catch (err) {
    showToast('حدث خطأ في الطباعة: ' + err.message, 'error');
  } finally {
    window._printInFlight = false;
  }
}

function printReceipt(withWhatsApp = false) {
  directPrintReceipt(withWhatsApp);
}

// ─── New / Reset Invoice ──────────────────────────────────────────────────────
// Clears every field that belongs to the customer who just left. The points
// strip and the loyalty discount used to survive the reset, so the next
// customer started on the last customer's points.
function resetInvoiceForm() {
  invoiceItems=[];
  renderItemsTable();
  recalcTotals();
  document.getElementById('discountPercent').value='0';
  document.getElementById('discountAmount').value='0';

  document.getElementById('amountPaid').value='0';
  document.getElementById('invoiceNotes').value='';
  document.getElementById('customerSearchInput').value='';
  document.getElementById('customerSelect').value='';
  _custPickedId = null;
  document.getElementById('customerSearchInput').classList.remove('pos2-cust-picked');
  hideCustomerResults();
  const ptsEl = document.getElementById('pointsStrip'); if (ptsEl) ptsEl.innerHTML = '';
  const earnPill = document.getElementById('checkoutEarnPreview'); if (earnPill) earnPill.style.display = 'none';
  window._loyaltyDisc = 0;
  window._redeemPoints = 0;
  window._fromCraftsman = null;
  window._craftsmanTailor = null;
  document.getElementById('invoiceDate').value=getLocalISODate();
  setPickupDefault();
  setExpress(0);
  window._resumedInvoiceNumber = null; // Fix 1: clear any resumed invoice number
  window._resumedPaymentMethod = null;
}

async function refreshInvoiceNumber() {
  const invRes = await window.db.generateInvoiceNumber();
  if(invRes.success){ currentInvoiceNumber=invRes.data; document.getElementById('invoiceNumberDisplay').textContent=invRes.data; }
}

async function newInvoice() {
  lastSavedInvoice=null;
  resetInvoiceForm();
  closeModal('savedModal');
  await refreshInvoiceNumber();
}

function resetInvoice() {
  if(!invoiceItems.length) return;
  Swal.fire({
    title: 'هل أنت متأكد؟',
    text: "سيتم مسح جميع الأصناف من الفاتورة!",
    icon: 'warning',
    showCancelButton: true,
    confirmButtonColor: '#d33',
    cancelButtonColor: '#111111',
    confirmButtonText: 'نعم، امسح',
    cancelButtonText: 'إلغاء'
  }).then((result) => {
    if (result.isConfirmed) {
      invoiceItems=[]; renderItemsTable(); recalcTotals();
    }
  });
}

function deleteInvoice() {
  Swal.fire({
    title: 'إلغاء الفاتورة؟',
    text: "سيتم إلغاء هذه الفاتورة والبدء من جديد",
    icon: 'warning',
    showCancelButton: true,
    confirmButtonColor: '#d33',
    cancelButtonColor: '#111111',
    confirmButtonText: 'نعم، إلغاء',
    cancelButtonText: 'تراجع'
  }).then((result) => {
    if (result.isConfirmed) newInvoice();
  });
}

// ─── New Customer ─────────────────────────────────────────────────────────────
function openNewCustomerModal(){ openModal('newCustomerModal'); }
async function saveNewCustomer(){
  const name = document.getElementById('nc_name').value.trim();
  if(!name){ showToast('يرجى إدخال اسم العميل','error'); return; }
  const phoneVal = document.getElementById('nc_phone').value.trim();

  // التحقق من عدم تكرار رقم التليفون
  if (phoneVal) {
    const checkPhone = await window.db.queryOne(
      `SELECT id, name FROM customers WHERE phone=? LIMIT 1`, [phoneVal]
    );
    if (checkPhone.success && checkPhone.data) {
      showToast(`رقم التليفون "${phoneVal}" مسجل مسبقاً للعميل: ${checkPhone.data.name}`, 'error');
      return;
    }
  }

  const res = await window.db.run(
    `INSERT INTO customers (name,phone,address,opening_balance,current_balance) VALUES (?,?,?,?,?)`,
    [name, phoneVal, document.getElementById('nc_address').value.trim(),
      parseFloat(document.getElementById('nc_balance').value)||0, parseFloat(document.getElementById('nc_balance').value)||0]
  );
  if(res.success){
    // Update global array
    const newId = res.lastInsertRowid;
    if(!window.allCustomers) window.allCustomers = [];
    window.allCustomers.push({ id: newId, name: name, phone: phoneVal });
    
    // Update datalist
    const cList = document.getElementById('customersList');
    cList.innerHTML += `<option value="${name} - ${phoneVal}" data-id="${newId}" data-phone="${phoneVal}"></option>`;
    
    // Auto select
    document.getElementById('customerSearchInput').value = `${name} - ${phoneVal}`;
    document.getElementById('customerSelect').value = newId;

    showToast(`تم إضافة العميل "${name}" `,'success');
    closeModal('newCustomerModal');
    document.getElementById('nc_name').value='';
    document.getElementById('nc_phone').value='';
    document.getElementById('nc_address').value='';
    document.getElementById('nc_balance').value='0';
  } else { showToast('خطأ: '+res.error,'error'); }
}

// ─── Keyboard ─────────────────────────────────────────────────────────────────
document.addEventListener('keydown', e=>{
  if(e.key==='Enter' && e.target.id==='itemBarcode'){ e.preventDefault(); lookupBarcode(); }
  if(e.key==='F1'){ e.preventDefault(); saveInvoice(false); }
  if(e.key==='Escape'){
    const openModals = document.querySelectorAll('.modal-overlay.open');
    if (openModals.length) {
      openModals.forEach(m => m.classList.remove('open'));
    } else {
      goBack();
    }
  }
});

// ─── Invoices History ───────────────────────────────────────────────────────────
async function openHistoryModal() {
  document.getElementById('posHistorySearch').value = '';
  if (document.getElementById('posHistoryPhone')) document.getElementById('posHistoryPhone').value = '';

  // Load tailors dropdown
  const tailorSel = document.getElementById('posHistoryTailor');
  if (tailorSel && tailorSel.options.length <= 1) {
    const tRes = await window.db.query('SELECT id, name FROM employees WHERE is_active=1 ORDER BY name', []);
    if (tRes.success) {
      let tHtml = tailorSel.innerHTML; // keep existing options (like the default one)
      tRes.data.forEach(e => {
        tHtml += `<option value="${e.id}">${e.name}</option>`;
      });
      tailorSel.innerHTML = tHtml;
    }
  }

  // جلب آخر 300 فاتورة فقط — لتجنب بطء الجلب عند كثرة الفواتير
  const res = await window.db.query(`
    SELECT i.*, 
           c.name as customer_name, 
           c.phone as customer_phone,
           t.name as tailor_name,
           (i.net_total - COALESCE((SELECT SUM(total_returned) FROM returns WHERE original_invoice_id = i.id), 0)) as dynamic_net_total
    FROM invoices i 
    LEFT JOIN customers c ON i.customer_id = c.id
    LEFT JOIN employees t ON i.tailor_id = t.id
    ORDER BY i.id DESC
    LIMIT 300
  `, []);
  if (res.success && res.data) {
    posAllInvoices = res.data;
  } else {
    posAllInvoices = [];
  }
  
  renderPosHistory(posAllInvoices.slice(0, 30));
  // Keep the rows so the list can redraw itself when the cloud says something
  // changed, without closing the modal or losing the search.
  window.__posHistoryRows = posAllInvoices.slice();
  openModal('historyModal');
}

async function reprintPastInvoice(inv) {
  closeModal('historyModal');
  
  // Fetch items + QR for this invoice
  const itemsRes = await window.db.query('SELECT * FROM invoice_items WHERE invoice_id = ?', [inv.id]);
  const items = itemsRes.success ? itemsRes.data : [];
  let qrDataUrl = null;
  try {
    const qrRes = await window.db.qrDataUrl(inv.id);
    if (qrRes && qrRes.success) qrDataUrl = qrRes.data;
  } catch (e) {}
  
  // Reuse existing receipt logic
  lastSavedInvoice = {
    ...inv,
    items: items,
    qrDataUrl,
    customer_name: inv.customer_name,
    customer_phone: inv.customer_phone
  };
  
  printReceipt();
}

// ─── Open Cash Drawer ─────────────────────────────────────────────────────────
let isOpeningDrawerPos = false;
async function handleOpenCashDrawer() {
  if (isOpeningDrawerPos) return;
  isOpeningDrawerPos = true;

  const btnHeader = document.getElementById('posHeaderOpenDrawerBtn');
  const btnAction = document.getElementById('posActionOpenDrawerBtn');
  if (btnHeader) btnHeader.disabled = true;
  if (btnAction) btnAction.disabled = true;

  try {
    if (window.electron && typeof window.electron.openCashDrawer === 'function') {
      const res = await window.electron.openCashDrawer();
      if (res && res.success) {
        if (typeof showToast === 'function') {
          showToast('🟢 تم فتح درج النقدية بنجاح', 'success');
        }
      } else {
        const errMsg = res?.error || 'تأكد من توصيل الطابعة وتشغيلها';
        if (typeof showToast === 'function') {
          showToast('⚠️ تعذر فتح الدرج: ' + errMsg, 'error');
        }
      }
    } else {
      if (typeof showToast === 'function') {
        showToast('⚠️ خاصية فتح الدرج غير متاحة في النظام', 'warning');
      }
    }
  } catch (e) {
    console.error('Drawer kick error:', e);
    if (typeof showToast === 'function') {
      showToast('⚠️ خطأ في فتح الدرج: ' + e.message, 'error');
    }
  } finally {
    setTimeout(() => {
      if (btnHeader) btnHeader.disabled = false;
      if (btnAction) btnAction.disabled = false;
      isOpeningDrawerPos = false;
    }, 1500);
  }
}

// Keyboard shortcut: Tab to open cash drawer
document.addEventListener('keydown', (e) => {
  if (e.key === 'Tab' || e.key === 'F9') {
    if (e.repeat) return;
    const activeEl = document.activeElement;
    const isInsideInputModal = activeEl && (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA' || activeEl.tagName === 'SELECT') && activeEl.closest('.modal-overlay.open, .modal.open, .swal2-container');
    if (isInsideInputModal && e.key === 'Tab') {
      return; // Allow normal field navigation inside modal popups
    }
    e.preventDefault();
    handleOpenCashDrawer();
  }
});

Promise.resolve(init()).then(function () { try { window.__sk14Ready && window.__sk14Ready(); } catch (e) {} });

// ─── Quit Confirmation ────────────────────────────────────────────────────────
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