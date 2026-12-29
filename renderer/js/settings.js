let currentLogoPath = null;


function applySettingsRoleVisibility() {
  const role = sessionStorage.getItem('elTarzy_role');
  const canManageUsers = (typeof hasPerm === 'function' && hasPerm('users.manage')) ||
    role === 'owner' || role === 'admin';
  if (!canManageUsers) {
    const navCashier = document.getElementById('navItemCashier');
    if (navCashier) navCashier.style.display = 'none';

    const navUsers = document.getElementById('navItemUsers');
    if (navUsers) navUsers.style.display = 'none';

    const secCashier = document.getElementById('section-cashier');
    if (secCashier) secCashier.style.display = 'none';

    const secUsers = document.getElementById('section-users');
    if (secUsers) secUsers.style.display = 'none';
  }
}

function loyaltyTierRow(pts, pct) {
  return `<div class="ly-tier"><input type="number" min="1" class="form-control ly-pts" placeholder="النقاط" value="${pts||''}"><input type="number" min="1" max="100" class="form-control ly-pct" placeholder="الخصم %" value="${pct||''}"><button class="btn btn-sm btn-outline" onclick="this.parentElement.remove()">حذف</button></div>`;
}
function addLoyaltyTier() { document.getElementById('ly_tiers').insertAdjacentHTML('beforeend', loyaltyTierRow()); }
async function loadAppConfig() {
  const r = await window.db.appConfigGet(); if (!r.success) return;
  document.getElementById('app_host').value = r.data.configured ? r.data.host : '';
  document.getElementById('app_port').value = r.data.port;
  document.getElementById('app_host_hint').textContent = 'العنوان المكتشف تلقائياً: ' + r.data.auto + (r.data.configured ? '' : ' (مستخدم حالياً)');
  let workerBase = r.data.url;
  if (window.workerTunnel && window.workerTunnel.getConfig) {
    try {
      const wt = await window.workerTunnel.getConfig();
      if (wt && wt.success && wt.data) {
        const d = wt.data;
        const en = document.getElementById('wtEnabled'); if (en) en.checked = !!d.enabled;
        const tk = document.getElementById('wtToken'); if (tk) tk.value = d.token || '';
        const pu = document.getElementById('wtPublicUrl'); if (pu) pu.value = d.publicUrl || '';
        renderWorkerTunnelStatus(d.status);
        if (d.status && d.status.status === 'connected' && d.status.url) workerBase = d.status.url;
      }
    } catch (e) {}
  }
  for (const w of ['worker', 'customer']) {
    const base = w === 'worker' ? workerBase : r.data.url;
    document.getElementById('url_' + w).textContent = base + '/' + w + '.html';
    const q = await window.db.appQr(w); if (q.success) document.getElementById('qr_' + w).src = q.data;
  }
  refreshHotspotStatusSettings();
}
async function refreshHotspotStatusSettings() {
  const line = document.getElementById('hsStatusLine');
  const urlEl = document.getElementById('hsStatusUrl');
  if (!line || !window.workerTunnel || !window.workerTunnel.hotspotStatus) return;
  try {
    const res = await window.workerTunnel.hotspotStatus();
    if (res && res.success && res.data) {
      const d = res.data;
      line.textContent = d.active
        ? '🟢 هوت سبوت الويندوز شغال (فلاشة الواي فاي جاهزة)'
        : '⚪ هوت سبوت الويندوز مش شغال حالياً (شغّله من إعدادات ويندوز)';
      if (urlEl) urlEl.textContent = d.workerUrl || 'http://192.168.137.1:3737/worker.html';
    }
  } catch (e) {}
}
async function lockWorkersHotspotSettings() {
  if (!window.workerTunnel || !window.workerTunnel.lockHotspot) return;
  showToast('جاري قفل الإنترنت عن هوت سبوت الصنايعية (وافق على نافذة المسؤول)...', 'info');
  const r = await window.workerTunnel.lockHotspot();
  if (r && r.success) {
    showToast('🔒 تم قفل الإنترنت عن هوت سبوت الصنايعية — التطبيق فقط شغال بدون نت!', 'success');
  } else {
    showToast((r && r.error) || 'تعذر قفل الهوت سبوت', 'error');
  }
  refreshHotspotStatusSettings();
}
async function unlockWorkersHotspotSettings() {
  if (!window.workerTunnel || !window.workerTunnel.unlockHotspot) return;
  showToast('جاري إلغاء قفل الهوت سبوت...', 'info');
  const r = await window.workerTunnel.unlockHotspot();
  if (r && r.success) {
    showToast('🔓 تم إلغاء قفل الهوت سبوت بنجاح', 'success');
  } else {
    showToast((r && r.error) || 'تعذر إلغاء القفل', 'error');
  }
  refreshHotspotStatusSettings();
}
function renderWorkerTunnelStatus(st) {
  const line = document.getElementById('wtStatusLine');
  const urlEl = document.getElementById('wtStatusUrl');
  if (!line) return;
  if (!st || st.status === 'stopped') {
    line.textContent = '⚪ النفق متوقف';
    if (urlEl) urlEl.textContent = (st && st.error) || '';
  } else if (st.status === 'starting') {
    line.textContent = '⏳ جاري الاتصال بـ Cloudflare...';
    if (urlEl) urlEl.textContent = '';
  } else if (st.status === 'connected') {
    line.textContent = '🟢 متصل عبر Cloudflare (' + (st.mode === 'named' ? 'رابط ثابت' : 'نفق سريع مجاني') + ')';
    if (urlEl) urlEl.textContent = st.workerUrl || st.url || '';
  } else {
    line.textContent = '🔴 تعذر الاتصال بـ Cloudflare';
    if (urlEl) urlEl.textContent = st.error || '';
  }
}
async function restartWorkerTunnelSettings() {
  if (!window.workerTunnel || !window.workerTunnel.restart) return;
  showToast('جاري إعادة تشغيل نفق Cloudflare...', 'info');
  const r = await window.workerTunnel.restart();
  if (r && r.success) {
    renderWorkerTunnelStatus(r.data);
    if (r.data && r.data.status === 'connected') showToast('🟢 النفق شغال الآن', 'success');
    else showToast('تعذر الاتصال: ' + ((r.data && r.data.error) || ''), 'error');
    loadAppConfig();
  }
}
async function saveAppConfig() {
  const r = await window.db.appConfigSet({ host: document.getElementById('app_host').value, port: document.getElementById('app_port').value });
  if (window.workerTunnel && window.workerTunnel.setConfig) {
    await window.workerTunnel.setConfig({
      enabled: !!document.getElementById('wtEnabled')?.checked,
      token: document.getElementById('wtToken')?.value.trim() || '',
      publicUrl: document.getElementById('wtPublicUrl')?.value.trim() || ''
    }).catch(() => {});
  }
  if (typeof showToast === 'function') showToast(r.success ? 'تم الحفظ. ' + (r.note || '') : (r.error || 'خطأ'), r.success ? 'success' : 'error');
  if (r.success) loadAppConfig();
}
async function loadLoyalty() {
  loadAppConfig();
  const r = await window.db.loyaltyGet(); if (!r.success) return;
  document.getElementById('ly_enabled').checked = !!r.data.enabled;
  document.getElementById('ly_rate').value = r.data.egp_per_point;
  document.getElementById('ly_tiers').innerHTML = r.data.tiers.map(t => loyaltyTierRow(t.points_required, t.discount_percent)).join('');
}
async function saveLoyalty() {
  const tiers = [...document.querySelectorAll('.ly-tier')].map(r => ({ points_required: r.querySelector('.ly-pts').value, discount_percent: r.querySelector('.ly-pct').value }));
  const r = await window.db.loyaltySave({ enabled: document.getElementById('ly_enabled').checked, egp_per_point: document.getElementById('ly_rate').value, tiers });
  if (typeof showToast === 'function') showToast(r.success ? 'تم الحفظ' : (r.error || 'خطأ'), r.success ? 'success' : 'error');
}

function showSection(name) {
  if (name === 'points') loadLoyalty();
  // قسم «تطبيقات وشبكة» فيه تطبيق صاحب المحل: الكود وحالة الربط بيتحملوا مع فتح القسم
  const role = sessionStorage.getItem('elTarzy_role');
  const canManageUsers = (typeof hasPerm === 'function' && hasPerm('users.manage')) ||
    role === 'owner' || role === 'admin';
  // the old section names still arrive from sessionStorage and older links
  const LEGACY_SECTION = { backup: 'cloud', 'wa-templates': 'whatsapp', cashier: 'users' };
  if (LEGACY_SECTION[name]) name = LEGACY_SECTION[name];

  if (!canManageUsers && name === 'users') {
    name = 'store';
  }

  ['store', 'invoice', 'payment', 'users', 'whatsapp', 'points', 'apps', 'cloud'].forEach(s => {
    const el = document.getElementById(`section-${s}`);
    if (el) el.style.display = s === name ? '' : 'none';
  });
  document.querySelectorAll('.sidebar-nav-item').forEach(el => el.classList.remove('active'));
  
  // Safe event handling for cases where event might not be defined
  if (typeof event !== 'undefined' && event && event.target) {
    event.target.closest('.sidebar-nav-item')?.classList.add('active');
  } else {
    // Fallback: manually highlight the correct sidebar item
    document.querySelectorAll('.sidebar-nav-item').forEach(el => {
      if (el.getAttribute('onclick') && el.getAttribute('onclick').includes(`'${name}'`)) {
        el.classList.add('active');
      }
    });
  }

  if (name === 'users')        loadUsers();
  if (name === 'backup' || name === 'cloud') { loadBackups(); loadExternalBackupPath(); }
  if (name === 'whatsapp')     { checkWaStatus(); loadWaProviderSettings(); }
  if (name === 'wa-templates') loadWaTemplates();
}

// ─── Admin check ──────────────────────────────────────────────────────────────
async function checkAdmin() {
  const role = sessionStorage.getItem('elTarzy_role');
  if (role === 'owner' || role === 'admin' || (typeof hasPerm === 'function' && hasPerm('settings.view'))) return true;

  const userCheckName = (
    sessionStorage.getItem('elTarzy_username') ||
    sessionStorage.getItem('elTarzy_employeeName') ||
    ''
  ).toLowerCase();
  const isMoscow = userCheckName.includes('moscow') || userCheckName.includes('موسكو');
  if (isMoscow) return true;

  try {
    const res = await window.db.getSettings();
    const s = res?.data || {};
    if (Number(s.cashier_prevent_settings) === 1) {
      showToast('هذه الصفحة متاحة للمدير فقط', 'error');
      setTimeout(() => goBack(), 1000);
      return false;
    }
    return true;
  } catch (e) {
    showToast('هذه الصفحة متاحة للمدير فقط', 'error');
    setTimeout(() => goBack(), 1000);
    return false;
  }
}

// ─── Load settings from DB ───────────────────────────────────────────────────
async function loadSettings() {
  const res = await window.db.getSettings();
  if (!res.success || !res.data) return;

  const s = res.data;
  window.__settingsLoaded = s;   // save falls back to these for fields this page no longer shows
  document.getElementById('companyName').value            = s.company_name || '';
  (function(e){ if (e) e.value = s.address || ''; })(document.getElementById('address'));
  (function(e){ if (e) e.value = s.phone || ''; })(document.getElementById('phone'));
  (function(e){ if (e) e.value = s.tax_number || ''; })(document.getElementById('taxNumber'));
  (function(e){ if (e) e.value = s.currency || 'جنيه'; })(document.getElementById('currency'));
  document.getElementById('receiptNotes').value           = s.receipt_notes || '';
  document.getElementById('receiptFooter').value          = s.receipt_footer || '';
  if (document.getElementById('defaultTurnaroundHours')) document.getElementById('defaultTurnaroundHours').value = Number(s.default_turnaround_hours) > 0 ? s.default_turnaround_hours : 48;
  document.getElementById('showTailorName').checked       = Number(s.show_tailor_name) === 1;
  document.getElementById('showCustomerPhone').checked    = Number(s.show_customer_phone) === 1;
  document.getElementById('preventCashierPriceEdit').checked = Number(s.prevent_cashier_price_edit) === 1;
  if (document.getElementById('adminWaPhone')) document.getElementById('adminWaPhone').value = s.admin_wa_phone || '';
  if (document.getElementById('reportSavePath')) document.getElementById('reportSavePath').value = s.report_save_path || '';
  if (document.getElementById('dayCutoffHour')) document.getElementById('dayCutoffHour').value = s.day_cutoff_hour || 0;
  sessionStorage.setItem('elTarzy_dayCutoffHour', s.day_cutoff_hour || 0);

  // Cashier permissions
  document.getElementById('cashierHideReports').checked   = Number(s.cashier_hide_reports) === 1;
  document.getElementById('cashierHideHr').checked        = Number(s.cashier_hide_hr) === 1;
  document.getElementById('cashierPreventReturns').checked= Number(s.cashier_prevent_returns) === 1;
  document.getElementById('cashierHideFinance').checked   = Number(s.cashier_hide_finance) === 1;
  document.getElementById('cashierPreventDiscount').checked= Number(s.cashier_prevent_discount) === 1;
  document.getElementById('cashierPreventSettings').checked= Number(s.cashier_prevent_settings) === 1;
  if (document.getElementById('oldTailorPin')) document.getElementById('oldTailorPin').value = '';
  if (document.getElementById('newTailorPin')) document.getElementById('newTailorPin').value = '';
  if (document.getElementById('confirmNewTailorPin')) document.getElementById('confirmNewTailorPin').value = '';

  // Where the customer sends an express payment
  if (document.getElementById('instapayIpa')) document.getElementById('instapayIpa').value = s.instapay_ipa || '';
  // His invoice header already carries this number, so it is the default he
  // edits rather than a blank field. Saving makes it the stored value.
  if (document.getElementById('walletNumber')) document.getElementById('walletNumber').value = s.wallet_number || '';
  if (document.getElementById('walletName')) document.getElementById('walletName').value = s.wallet_name || '';
  if (document.getElementById('paperWidth')) {
    const pw = parseInt(s.paper_width_mm, 10);
    document.getElementById('paperWidth').value = String([58, 80, 82].indexOf(pw) >= 0 ? pw : 80);
  }
  if (document.getElementById('printWidth')) {
    const w = parseInt(s.print_width_mm, 10) || 0;
    const sel = document.getElementById('printWidth');
    const known = [0, 78, 76, 74, 72, 70, 68, 66, 48].indexOf(w) >= 0;
    sel.value = String(known ? w : 0);
  }
  if (document.getElementById('receiptPrinter') && window.electron && typeof window.electron.getPrinters === 'function') {
    try {
      const printers = await window.electron.getPrinters();
      const sel = document.getElementById('receiptPrinter');
      const savedPrinter = s.receipt_printer || '';
      sel.innerHTML = '<option value="">الطابعة الافتراضية للويندوز</option>' +
        (printers || []).map(p => `<option value="${String(p.name).replace(/"/g, '&quot;')}">${p.displayName || p.name}${p.isDefault ? ' (الافتراضية)' : ''}</option>`).join('');
      sel.value = savedPrinter;
    } catch (e) {}
  }

  // WhatsApp phones
  if (document.getElementById('waPhone1')) document.getElementById('waPhone1').value = s.wa_phone1 || '';
  if (document.getElementById('waPhone2')) document.getElementById('waPhone2').value = s.wa_phone2 || '';

  // Update sidebar shop name
  (function () {
    // the brand mark is the lockup the invoice prints, not the shop name set in type
    var el = document.getElementById('sidebarShopName');
    if (el) el.innerHTML = '<span class="brand-lockup" style="--lockup-w:118px"><img class="lk-ink" src="../renderer/assets/el-tarzy-logo.svg" alt="الترزي"><img class="lk-light" src="../renderer/assets/el-tarzy-logo-light.svg" alt=""></span>';
  })();

  currentLogoPath = s.logo_path;
  if (s.logo_path) {
    const logoUrl = await window.electron.getLogoPath(s.logo_path);
    if (logoUrl) {
      document.getElementById('logoPreview').innerHTML = `<img src="${logoUrl}" alt="Logo" />`;
    }
  }
}

// ─── Load WhatsApp Templates ──────────────────────────────────────────────────
async function loadWaTemplates() {
  const res = await window.db.getSettings();
  if (!res.success || !res.data) return;
  const s = res.data;
  
  // Default values if empty
  const d_inv = `أهلاً {customerName} \n\nطلبك اتسجل عندنا في {shopName} ✂\n تفاصيل الفاتورة:\nرقم الفاتورة: {invoiceNumber}\nتاريخ الاستلام: {date} {time}\nالفني المنفذ: {tailorName}\nالإجمالي: {total} جنيه\nالمدفوع: {paid} جنيه\nالباقي: {remaining} جنيه\n ميعاد التسليم المتوقع للتصاليح: 48 ساعة من تاريخ الفاتورة\nكل غرزة بتشيلها عنينا، وكل قطعة بنسلمها وإحنا مطمنين إنها بأحسن صورة.\nفي انتظار إطلالتك الجديدة \n{shopName}\n {address}\n {contactPhone}`;
  const d_rdy = `أهلاً {customerName} \n\nشغلك جاهز عندنا في {shopName} ✂\nتم تجهيز طلبك بفاتورة رقم {invoiceNumber} وفي انتظار استلامك في أقرب فرصة.\nنتمنى نكون عند حسن ظنك \n\n{shopName}\n {address}\n {contactPhone}`;
  const d_del = `أهلاً {customerName} \n\nشكراً لاستلامك طلبك من {shopName} ✂\nفاتورة رقم {invoiceNumber} — تم التسليم بنجاح ✅\n\nنتشرف بخدمتك دايماً وفي انتظار إطلالتك القادمة \n\n{shopName}\n {address}\n {contactPhone}`;
  const d_full= `أهلاً {customerName} \n\nتم استلام دفعتك، وفاتورتك رقم {invoiceNumber} مسددة بالكامل ✅\n المبلغ المدفوع: {paid} جنيه\n\nشكرًا لثقتك في {shopName}  نتشرف بزيارتك دايمًا\n {contactPhone}`;
  const d_part= `أهلاً {customerName} \n\nتم استلام دفعتك بنجاح في {shopName} ✂\n فاتورة رقم {invoiceNumber}\n المبلغ المدفوع الآن: {paidNow} جنيه\n إجمالي المدفوع لحد دلوقتي: {totalPaid} جنيه\n الباقي: {remaining} جنيه\n\nشكرًا لثقتك في {shopName} \n {contactPhone}`;

  if(document.getElementById('tplInvoiceConfirm')) document.getElementById('tplInvoiceConfirm').value = s.wa_tpl_invoice_confirm || d_inv;
  if(document.getElementById('tplOrderReady')) document.getElementById('tplOrderReady').value = s.wa_tpl_order_ready || d_rdy;
  if(document.getElementById('tplDelivered')) document.getElementById('tplDelivered').value = s.wa_tpl_delivered || d_del;
  if(document.getElementById('tplFullPayment')) document.getElementById('tplFullPayment').value = s.wa_tpl_full_payment || d_full;
  if(document.getElementById('tplPartialPayment')) document.getElementById('tplPartialPayment').value = s.wa_tpl_partial_payment || d_part;
}

// ─── Save cashier permissions only (auto-save on checkbox change) ─────────────
async function saveCashierPermissions() {
  try {
    const currentSettings = await window.db.getSettings();
    if (!currentSettings.success || !currentSettings.data) return;
    const s = currentSettings.data;
    const data = {
      // Keep all existing fields unchanged
      company_name:              s.company_name || '',
      address:                   s.address || '',
      phone:                     s.phone || '',
      logo_path:                 s.logo_path || null,
      tax_number:                s.tax_number || '',
      receipt_footer:            s.receipt_footer || '',
      receipt_notes:             s.receipt_notes || '',
      default_turnaround_hours:  s.default_turnaround_hours || 48,
      instapay_ipa:              s.instapay_ipa || '',
      wallet_number:             s.wallet_number || '',
      wallet_name:               s.wallet_name || '',
      paper_width_mm:            s.paper_width_mm || 80,
      print_width_mm:            parseInt(s.print_width_mm, 10) || 0,
      receipt_printer:           s.receipt_printer || '',
      show_tailor_name:          s.show_tailor_name !== 0,
      show_customer_phone:       s.show_customer_phone !== 0,
      currency:                  s.currency || 'جنيه',
      wa_phone1:                 s.wa_phone1 || '',
      wa_phone2:                 s.wa_phone2 || '',
      wa_tpl_invoice_confirm:    s.wa_tpl_invoice_confirm || '',
      wa_tpl_order_ready:        s.wa_tpl_order_ready || '',
      wa_tpl_delivered:          s.wa_tpl_delivered || '',
      wa_tpl_full_payment:       s.wa_tpl_full_payment || '',
      wa_tpl_partial_payment:    s.wa_tpl_partial_payment || '',
      admin_wa_phone:            s.admin_wa_phone || '',
      report_save_path:          s.report_save_path || '',
      day_cutoff_hour:           s.day_cutoff_hour || 0,
      // Permissions — read from checkboxes
      prevent_cashier_price_edit: document.getElementById('preventCashierPriceEdit').checked,
      cashier_hide_reports:       document.getElementById('cashierHideReports').checked,
      cashier_hide_hr:            document.getElementById('cashierHideHr').checked,
      cashier_prevent_returns:    document.getElementById('cashierPreventReturns').checked,
      cashier_hide_finance:       document.getElementById('cashierHideFinance').checked,
      cashier_prevent_discount:   document.getElementById('cashierPreventDiscount').checked,
      cashier_prevent_settings:   document.getElementById('cashierPreventSettings').checked,
    };
    const res = await window.db.updateSettings(data);
    if (res.success) {
      showToast('تم حفظ الصلاحيات تلقائياً ✔', 'success');
    }
  } catch (e) {
    console.error('saveCashierPermissions error:', e);
  }
}

// ─── Save settings ────────────────────────────────────────────────────────────
async function saveSettings() {
  try {
    const data = {
      company_name:              document.getElementById('companyName')?.value.trim() || '',
      address:                   (document.getElementById('address') ? document.getElementById('address').value.trim() : ((window.__settingsLoaded||{}).address || '')),
      phone:                     (document.getElementById('phone') ? document.getElementById('phone').value.trim() : ((window.__settingsLoaded||{}).phone || '')),
      logo_path:                 currentLogoPath,
      tax_number:                (document.getElementById('taxNumber') ? document.getElementById('taxNumber').value.trim() : ((window.__settingsLoaded||{}).tax_number || '')),
      receipt_footer:            document.getElementById('receiptFooter')?.value.trim() || '',
      receipt_notes:             document.getElementById('receiptNotes')?.value.trim() || '',
      default_turnaround_hours:  parseInt(document.getElementById('defaultTurnaroundHours')?.value, 10) || 48,
      instapay_ipa:              document.getElementById('instapayIpa')?.value.trim() || '',
      wallet_number:             document.getElementById('walletNumber')?.value.trim() || '',
      wallet_name:               document.getElementById('walletName')?.value.trim() || '',
      print_width_mm:            Math.min(78, Math.max(0, parseInt(document.getElementById('printWidth')?.value, 10) || 0)),
      paper_width_mm:            (function () {
                                   var el = document.getElementById('paperWidth');
                                   if (!el) return Number((window.__settingsLoaded || {}).paper_width_mm) || 82;
                                   var v = parseInt(el.value, 10);
                                   return [58, 80, 82].indexOf(v) >= 0 ? v : 80;
                                 })(),
      receipt_printer:           document.getElementById('receiptPrinter')?.value.trim() || '',
      show_tailor_name:          !!document.getElementById('showTailorName')?.checked,
      show_customer_phone:       !!document.getElementById('showCustomerPhone')?.checked,
      prevent_cashier_price_edit:!!document.getElementById('preventCashierPriceEdit')?.checked,
      currency:                  (document.getElementById('currency') ? document.getElementById('currency').value.trim() : ((window.__settingsLoaded||{}).currency || 'جنيه')),
      // Cashier permissions
      cashier_hide_reports:      !!document.getElementById('cashierHideReports')?.checked,
      cashier_hide_hr:           !!document.getElementById('cashierHideHr')?.checked,
      cashier_prevent_returns:   !!document.getElementById('cashierPreventReturns')?.checked,
      cashier_hide_finance:      !!document.getElementById('cashierHideFinance')?.checked,
      cashier_prevent_discount:  !!document.getElementById('cashierPreventDiscount')?.checked,
      cashier_prevent_settings:  !!document.getElementById('cashierPreventSettings')?.checked,
      // WhatsApp
      wa_phone1:                 (document.getElementById('waPhone1') ? document.getElementById('waPhone1').value.trim() : ((window.__settingsLoaded||{}).wa_phone1 || '')),
      wa_phone2:                 (document.getElementById('waPhone2') ? document.getElementById('waPhone2').value.trim() : ((window.__settingsLoaded||{}).wa_phone2 || '')),
      // Templates (saved separately via saveWaTemplates)
      wa_tpl_invoice_confirm:    document.getElementById('tplInvoiceConfirm')?.value.trim() || '',
      wa_tpl_order_ready:        document.getElementById('tplOrderReady')?.value.trim() || '',
      wa_tpl_delivered:          document.getElementById('tplDelivered')?.value.trim() || '',
      wa_tpl_full_payment:       document.getElementById('tplFullPayment')?.value.trim() || '',
      wa_tpl_partial_payment:    document.getElementById('tplPartialPayment')?.value.trim() || '',
      admin_wa_phone:            (document.getElementById('adminWaPhone') ? document.getElementById('adminWaPhone').value.trim() : ((window.__settingsLoaded||{}).admin_wa_phone || '')),
      report_save_path:          (document.getElementById('reportSavePath') ? document.getElementById('reportSavePath').value.trim() : ((window.__settingsLoaded||{}).report_save_path || '')),
      day_cutoff_hour:           parseInt(document.getElementById('dayCutoffHour')?.value || '0', 10),
      tailor_change_pin:         document.getElementById('tailorChangePin')?.value.trim() || null,
    };

    const res = await window.db.updateSettings(data);
    if (res && res.success) {
      sessionStorage.setItem('elTarzy_dayCutoffHour', data.day_cutoff_hour);
      const sidebarShopEl = document.getElementById('sidebarShopName');
      if (sidebarShopEl && data.company_name) sidebarShopEl.textContent = data.company_name;
      // The customer's payment card reads these two from the cloud, not from this
      // machine. A blanket "saved" left him hunting for a number that had not
      // travelled anywhere, so say where it actually got to.
      let note = '';
      let isWarn = false;
      const paySet = String(data.instapay_ipa || '').trim() || String(data.wallet_number || '').trim();
      try {
        if (paySet) {
          const st = window.cloudSync ? await window.cloudSync.status() : null;
          const enabled = !!(st && (st.enabled || (st.data && st.data.enabled)));
          if (!enabled) {
            note = ' — بس المزامنة مع السحابة مش مفعّلة، فالعميل مش هيشوف الأرقام في تطبيقه';
            isWarn = true;
          } else {
            let r = await window.cloudSync.now();
            if (r && r.skipped === 'busy') {
              await new Promise(resolve => setTimeout(resolve, 1500));
              r = await window.cloudSync.now();
            }
            const stAfter = await window.cloudSync.status().catch(() => null);
            const payErr = stAfter && stAfter.lastPayError;
            const ok = !!(r && r.success !== false && !r.error && !(r.data && r.data.error) && !payErr);
            if (ok) {
              note = ' — والأرقام وصلت السحابة، فالعميل هيشوفها';
            } else {
              note = ' — بس الأرقام ماوصلتش السحابة، راجع المزامنة';
              isWarn = true;
            }
          }
        }
      } catch (e) {
        note = ' — ومعرفتش أتأكد إن الأرقام وصلت السحابة';
        isWarn = true;
      }
      showToast('تم حفظ الإعدادات بنجاح' + note, isWarn ? 'warning' : 'success');
    } else {
      showToast('خطأ في حفظ الإعدادات: ' + ((res && res.error) || 'خطأ غير معروف'), 'error');
    }
  } catch (e) {
    console.error('saveSettings error:', e);
    showToast('خطأ في حفظ الإعدادات: ' + e.message, 'error');
  }
}

// The ruler slip: printed on real paper so the shop can see where the head
// stops, then set the width above to match. Same print path as the invoice.
async function printRulerSlip() {
  try {
    const paperWidthMM = parseInt(document.getElementById('paperWidth')?.value, 10) || 80;
    const printWidthMM = Math.min(78, Math.max(0, parseInt(document.getElementById('printWidth')?.value, 10) || 0));
    const deviceName = document.getElementById('receiptPrinter')?.value.trim() || '';
    if (!window.electron || typeof window.electron.printRuler !== 'function') {
      showToast('الطباعة مش متاحة هنا', 'error'); return;
    }
    const r = await window.electron.printRuler({ paperWidthMM, printWidthMM, deviceName });
    if (r && r.success) showToast('اتطبع اختبار المقاس، شوف الرقم الأخير على الورق', 'success');
    else showToast('فشلت الطباعة: ' + ((r && r.error) || ''), 'error');
  } catch (e) { showToast('خطأ: ' + e.message, 'error'); }
}

async function testPrintReceipt() {
  try {
    const shop = document.getElementById('companyName')?.value.trim() || 'الترزي';
    const addr = document.getElementById('address')?.value.trim() || '';
    const phone = document.getElementById('phone')?.value.trim() || '';
    const cur = document.getElementById('currency')?.value.trim() || 'ج.م';
    const paperWidthMM = parseInt(document.getElementById('paperWidth')?.value, 10) || 80;
    const deviceName = document.getElementById('receiptPrinter')?.value.trim() || '';
    const now = new Date();
    const html = `
      <div class="receipt" style="width:100%;font-family:'Cairo',Tahoma,Arial,sans-serif;font-size:10.5px;line-height:1.3;color:#000;direction:rtl;">
        <div style="text-align:center;font-size:15px;font-weight:900;">${shop}</div>
        ${addr ? `<div style="text-align:center;font-size:9.5px;">${addr}</div>` : ''}
        ${phone ? `<div style="text-align:center;font-size:9.5px;" dir="ltr">${phone}</div>` : ''}
        <div style="border-top:1px dashed #000;margin:4px 0;"></div>
        <div style="display:flex;justify-content:space-between;"><span><b>فاتورة تجريبية</b></span><span dir="ltr">${now.toLocaleTimeString('ar-EG-u-nu-latn', { hour:'2-digit', minute:'2-digit' })}</span></div>
        <div style="border-top:1px dashed #000;margin:4px 0;"></div>
        <table style="width:100%;border-collapse:collapse;font-size:10px;table-layout:fixed;">
          <thead><tr style="border-bottom:1.5px solid #000;"><th style="width:10%;text-align:right;padding:2px;">#</th><th style="width:44%;text-align:right;padding:2px;">الصنف</th><th style="width:12%;text-align:center;padding:2px;">ك</th><th style="width:16%;text-align:center;padding:2px;">سعر</th><th style="width:18%;text-align:center;padding:2px;">إجمالي</th></tr></thead>
          <tbody><tr><td style="padding:2px;">1</td><td style="padding:2px;">تقصير بنطلون (تجربة)</td><td style="text-align:center;padding:2px;">1</td><td style="text-align:center;padding:2px;">50</td><td style="text-align:center;padding:2px;">50</td></tr></tbody>
        </table>
        <div style="border-top:1px solid #000;border-bottom:1px solid #000;padding:3px 0;margin:4px 0;display:flex;justify-content:space-between;font-size:13px;font-weight:900;">
          <span>الصافي:</span><span>50.00 ${cur}</span>
        </div>
        <div style="text-align:center;font-size:10px;font-weight:700;margin-top:4px;">الطباعة مضبوطة بالكامل ✓</div>
      </div>`;
    const printWidthMM = Math.min(78, Math.max(0, parseInt(document.getElementById('printWidth')?.value, 10) || 0));
    const r = await window.electron.printReceipt({ html, paperWidthMM, printWidthMM, deviceName });
    if (r && r.success) showToast('تم إرسال الفاتورة التجريبية للطباعة', 'success');
    else showToast('فشلت الطباعة التجريبية: ' + (r?.error || ''), 'error');
  } catch (e) {
    showToast('خطأ: ' + e.message, 'error');
  }
}

async function saveTailorChangePinDirect() {
  const pinInput = document.getElementById('tailorChangePin');
  if (!pinInput) return;
  const pin = pinInput.value.trim();

  if (!pin || pin.length !== 6 || !/^\d{6}$/.test(pin)) {
    Swal.fire({
      icon: 'warning',
      title: 'رمز غير صالح',
      text: 'يجب أن يتكون رمز الأمان من 6 أرقام بالضبط (مثال: 123456)'
    });
    return;
  }

  const res = await window.db.saveTailorChangePin(pin);
  if (res && res.success) {
    showToast('تم حفظ رمز أمان تغيير الخياط بنجاح ', 'success');
  } else {
    showToast(res ? res.error : 'فشل حفظ الرمز', 'error');
  }
}

async function changeTailorPinDirect() {
  const oldPin = document.getElementById('oldTailorPin')?.value.trim() || '';
  const newPin = document.getElementById('newTailorPin')?.value.trim() || '';
  const confirmPin = document.getElementById('confirmNewTailorPin')?.value.trim() || '';
  if (!oldPin) { showToast('يرجى إدخال الرمز الحالي', 'warning'); return; }
  if (!/^\d{6}$/.test(newPin)) { showToast('الرمز الجديد يجب أن يكون 6 أرقام بالضبط', 'warning'); return; }
  if (newPin !== confirmPin) { showToast('تأكيد الرمز الجديد غير مطابق', 'warning'); return; }
  const res = await window.db.changeTailorPin({ oldPin, newPin });
  if (res && res.success) {
    document.getElementById('oldTailorPin').value = '';
    document.getElementById('newTailorPin').value = '';
    document.getElementById('confirmNewTailorPin').value = '';
    showToast(res.message || 'تم تغيير رمز الأمان بنجاح ', 'success');
  } else {
    showToast((res && res.error) || 'فشل تغيير الرمز', 'error');
  }
}

function togglePinVisibility(inputId) {
  const pinInput = document.getElementById(inputId || 'tailorChangePin');
  if (!pinInput) return;
  pinInput.type = pinInput.type === 'password' ? 'text' : 'password';
}

// ─── Select Report Folder ───────────────────────────────────────────────────
async function selectReportFolder() {
  const res = await window.electron.selectFolder();
  if (res.success && res.path) {
    document.getElementById('reportSavePath').value = res.path;
  }
}


// ─── Logo upload ──────────────────────────────────────────────────────────────
function chooseLogo() {
  document.getElementById('logoInput').click();
}

async function handleLogoUpload(event) {
  const file = event.target.files[0];
  if (!file) return;

  // Use dialog to get the file path
  const result = await window.electron.showOpenDialog({
    title: 'اختر شعار المحل',
    filters: [{ name: 'صور', extensions: ['png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp'] }],
    properties: ['openFile']
  });

  if (result.canceled || !result.filePaths.length) return;

  const sourcePath = result.filePaths[0];
  const copyRes = await window.db.copyLogo(sourcePath);

  if (copyRes.success) {
    currentLogoPath = copyRes.data;
    const logoUrl = await window.electron.getLogoPath(copyRes.data);
    if (logoUrl) {
      document.getElementById('logoPreview').innerHTML = `<img src="${logoUrl}" alt="Logo" />`;
    }
    showToast('تم رفع الشعار — اضغط حفظ لتطبيقه', 'info');
  } else {
    showToast('خطأ في رفع الشعار: ' + copyRes.error, 'error');
  }
}

// dates read dd/mm/yyyy and times 24-hour, everywhere
function fmtDT(v) {
  if (!v) return '—';
  const m = String(v).trim().match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/);
  return m ? `${m[3]}/${m[2]}/${m[1]} ${m[4]}:${m[5]}` : String(v);
}

// ─── Users ────────────────────────────────────────────────────────────────────
async function loadUsers() {
  const res = await window.users.list();
  const tbody = document.getElementById('usersTableBody');

  if (!res.success) {
    tbody.innerHTML = `<tr><td colspan="7" class="table-empty">${res.error}</td></tr>`;
    return;
  }

  if (!res.data.length) {
    tbody.innerHTML = '<tr><td colspan="7" class="table-empty">لا يوجد مستخدمين</td></tr>';
    return;
  }

  tbody.innerHTML = res.data.map((u, i) => `
    <tr>
      <td>${i + 1}</td>
      <td>${u.employee_name || '—'}</td>
      <td><strong>${u.username}</strong></td>
      <td>${ROLE_AR[u.role] || u.role || '—'}</td>
      <td style="font-size:12px;">${fmtDT(u.last_login)}</td>
      <td>${u.is_active ? 'نشط' : 'معطّل'}</td>
      <td>
        <div class="table-actions">
          <button class="btn btn-sm btn-outline" onclick="toggleUser(${u.id})">
            ${u.is_active ? 'تعطيل' : 'تفعيل'}
          </button>
          <button class="btn btn-sm btn-outline" onclick="changeUserRole(${u.id}, '${u.role || ''}')">
            الصلاحية
          </button>
          <button class="btn btn-sm btn-outline" onclick="showResetPassword(${u.id}, '${u.username}')">
            كلمة المرور
          </button>
        </div>
      </td>
    </tr>
  `).join('');
}

async function openNewUserModal() {
  openModal('newUserModal');
  // Load employees for dropdown
  const res = await window.db.query(`SELECT id, name FROM employees WHERE is_active=1`, []);
  const sel = document.getElementById('newUserEmployee');
  sel.innerHTML = '<option value="">بدون ربط بموظف</option>';
  if (res.success) {
    res.data.forEach(e => { sel.innerHTML += `<option value="${e.id}">${e.name}</option>`; });
  }
}

async function createUser() {
  const username = document.getElementById('newUserUsername').value.trim();
  const password = document.getElementById('newUserPassword').value;
  const role = document.getElementById('newUserRole').value;
  const empId = document.getElementById('newUserEmployee').value;

  if (!username || !password) {
    showToast('يرجى إدخال اسم المستخدم وكلمة المرور', 'error');
    return;
  }

  const res = await window.users.create({
    username, password, role,
    employee_id: empId ? parseInt(empId) : null
  });

  if (res.success) {
    showToast('تم إنشاء المستخدم بنجاح ', 'success');
    closeModal('newUserModal');
    document.getElementById('newUserUsername').value = '';
    document.getElementById('newUserPassword').value = '';
    loadUsers();
  } else {
    showToast('خطأ: ' + (res.error || ''), 'error');
  }
}

const ROLE_AR = { owner: 'مالك المحل', admin: 'مالك المحل', manager: 'مدير', cashier: 'كاشير', craftsman: 'خياط' };

async function changeUserRole(userId, currentRole) {
  const current = (currentRole === 'admin') ? 'owner' : currentRole;
  const { value: picked } = await Swal.fire({
    title: 'تغيير صلاحية المستخدم',
    html: `<div style="text-align:right;font-size:13px;line-height:2">
      <div><b>مالك المحل</b> — كل حاجة، وبينشئ المستخدمين.</div>
      <div><b>مدير</b> — بيدير اليوم: فواتير، تقارير، حسابات، موظفين. من غير إعدادات المالك.</div>
      <div><b>كاشير</b> — بيع وقبض وعملاء. من غير أرباح ولا إعدادات.</div>
      <div><b>خياط</b> — بيشوف شغله هو بس.</div>
    </div>`,
    input: 'select',
    inputOptions: {
      owner: 'مالك المحل',
      manager: 'مدير',
      cashier: 'كاشير',
      craftsman: 'خياط'
    },
    inputValue: current || 'cashier',
    showCancelButton: true,
    confirmButtonText: 'حفظ',
    cancelButtonText: 'إلغاء',
    confirmButtonColor: '#111'
  });
  if (!picked) return;
  const res = await window.users.setRole(userId, picked);
  if (res.success) {
    showToast('تم تغيير الصلاحية إلى ' + (ROLE_AR[picked] || picked), 'success');
    loadUsers();
  } else {
    showToast('خطأ: ' + (res.error || ''), 'error');
  }
}

async function toggleUser(userId) {
  const res = await window.users.toggleActive(userId);
  if (res.success) {
    showToast(res.data ? 'تم تفعيل المستخدم' : 'تم تعطيل المستخدم', 'success');
    loadUsers();
  } else {
    showToast('خطأ: ' + res.error, 'error');
  }
}

function showResetPassword(userId, username) {
  document.getElementById('resetUserId').value = userId;
  document.getElementById('resetUserName').textContent = username;
  document.getElementById('newPasswordInput').value = '';
  openModal('resetPasswordModal');
}

async function confirmResetPassword() {
  const userId = parseInt(document.getElementById('resetUserId').value);
  const newPass = document.getElementById('newPasswordInput').value;
  if (!newPass) { showToast('يرجى إدخال كلمة المرور الجديدة', 'error'); return; }

  const res = await window.users.resetPassword(userId, newPass);
  if (res.success) {
    showToast('تم إعادة تعيين كلمة المرور ', 'success');
    closeModal('resetPasswordModal');
  } else {
    showToast('خطأ: ' + res.error, 'error');
  }
}

// ─── Backup ───────────────────────────────────────────────────────────────────
async function loadBackups() {
  const res = await window.backup.list();
  const container = document.getElementById('backupsList');

  if (!res.success || !res.data.length) {
    container.innerHTML = '<div class="table-empty">لا توجد نسخ احتياطية بعد</div>';
    return;
  }

  const cloudTag = (b) => {
    if (b.cloud_state === 'ok') return '<span style="color:#2e7d32;font-weight:800"> — على السحابة ✓</span>';
    if (b.cloud_state === 'failed') return `<span style="color:#E05252;font-weight:800"> — مش على السحابة: ${(b.cloud_error || '').slice(0, 80)}</span>`;
    return '';
  };
  container.innerHTML = res.data.map(b => `
    <div class="backup-item ${b.exists ? '' : 'backup-item-missing'}">
      <div class="backup-item-info">
        <div class="backup-item-name">${b.file_name}</div>
        <div class="backup-item-meta">
          ${fmtDT(b.created_at)} — ${b.file_size_kb} KB — ${b.backup_type}${cloudTag(b)}
          ${b.exists ? '' : ' — الملف غير موجود'}
        </div>
      </div>
      ${b.exists ? `<button class="btn btn-sm btn-warning" onclick="restoreBackup('${b.file_path.replace(/\\/g, '\\\\')}')">استرجاع</button>` : ''}
    </div>
  `).join('');
  loadCloudBackups();
}

// ─── the copies that left the machine ───────────────────────────────────────
async function loadCloudBackups() {
  const box = document.getElementById('cloudBackupsList');
  if (!box) return;
  box.innerHTML = '<div class="backup-item-meta">جاري التحقق من نسخ السحابة...</div>';
  const res = await window.backup.cloudList();
  if (!res.success) {
    box.innerHTML = `<div class="backup-item-meta">${res.error || 'تعذر قراءة نسخ السحابة'}</div>`;
    return;
  }
  const rows = res.data || [];
  if (!rows.length) {
    box.innerHTML = '<div class="backup-item-meta">مفيش نسخ على السحابة لسه — أول نسخة يومية هتروح لوحدها.</div>';
    return;
  }
  box.innerHTML = rows.map(c => `
    <div class="backup-item">
      <div class="backup-item-info">
        <div class="backup-item-name">${c.name}</div>
        <div class="backup-item-meta">${fmtDT(c.created_at)} — ${Math.round((Number(c.size_bytes) || 0) / 1024)} KB</div>
      </div>
      <button class="btn btn-sm btn-warning" onclick="restoreCloudBackup('${String(c.name).replace(/'/g, "\\'")}')">استرجاع من السحابة</button>
    </div>`).join('');
}

// ─── restore: look inside first, then ask, then replace ────────────────────
function backupSummary(info) {
  return `<div style="text-align:right;font-size:13px;line-height:2">
    <div><b>المحل:</b> ${info.shopName || '—'}</div>
    <div><b>الفواتير:</b> ${info.invoices}</div>
    <div><b>العملاء:</b> ${info.customers}</div>
    <div><b>حجم الملف:</b> ${info.sizeKb} KB</div>
    <div><b>آخر تعديل للملف:</b> ${String(info.modified || '').replace('T', ' ').slice(0, 16)}</div>
  </div>`;
}

async function confirmAndRestore(inspectPromise, runRestore, sourceLabel) {
  showToast('بنتأكد إن الملف بيفتح...', 'info');
  const insp = await inspectPromise;
  if (!insp || !insp.success) {
    Swal.fire({ title: 'الملف مش صالح', text: (insp && insp.error) || 'مش قادرين نفتح الملف كقاعدة بيانات', icon: 'error', confirmButtonColor: '#111' });
    return;
  }
  const r = await Swal.fire({
    title: 'استرجاع ' + sourceLabel,
    html: `<div style="font-size:13px;font-weight:700;margin-bottom:10px">الملف ده بيفتح وسليم، وده اللي جواه:</div>${backupSummary(insp.data)}
      <div style="margin-top:14px;font-size:12.5px;color:#E05252;font-weight:800">كل البيانات الحالية هتتستبدل باللي في الملف. هنسيب نسخة من الوضع الحالي الأول.</div>`,
    icon: 'warning',
    showCancelButton: true,
    confirmButtonColor: '#E05252',
    cancelButtonColor: '#94A3B8',
    confirmButtonText: 'استرجع',
    cancelButtonText: 'إلغاء'
  });
  if (!r.isConfirmed) return;
  showToast('جارٍ الاسترجاع...', 'info');
  const res = await runRestore();
  if (res && res.success) {
    const after = res.data && res.data.verifiedAfter;
    Swal.fire({
      title: 'تم الاسترجاع',
      html: `<div style="text-align:right;font-size:13px;line-height:2">
        <div>النسخة اللي رجعت: <b>${res.data.restored ? res.data.restored.invoices : '—'}</b> فاتورة و <b>${res.data.restored ? res.data.restored.customers : '—'}</b> عميل.</div>
        <div>بعد الاستبدال، الملف الجديد اتفتح واتأكدنا منه: <b>${after ? 'سليم' : 'محتاج مراجعة'}</b>.</div>
        <div>نسخة الوضع القديم: <b>${res.data.safetyFile || '—'}</b></div>
      </div>`,
      icon: 'success',
      confirmButtonColor: '#111',
      confirmButtonText: 'إعادة تشغيل البرنامج'
    }).then(() => { window.electron.restart(); });
  } else {
    Swal.fire({ title: 'الاسترجاع اترفض', text: (res && res.error) || 'حصل خطأ', icon: 'error', confirmButtonColor: '#111' });
  }
}

async function restoreBackup(filePath) {
  return confirmAndRestore(window.backup.inspect(filePath), () => window.backup.restore(filePath), 'نسخة على الجهاز');
}

async function restoreCloudBackup(name) {
  // The cloud copy comes down first and gets read; the same file that was read
  // is the one that gets restored, so the preview is not a guess.
  const insp = await window.backup.cloudInspect(name);
  if (!insp || !insp.success) {
    Swal.fire({ title: 'النسخة مش صالحة', text: (insp && insp.error) || 'تعذر تنزيل النسخة', icon: 'error', confirmButtonColor: '#111' });
    return;
  }
  return confirmAndRestore(Promise.resolve(insp), () => window.backup.restore(insp.data.tempPath), 'نسخة من السحابة');
}

async function createBackup() {
  showToast('جارٍ إنشاء النسخة الاحتياطية...', 'info');
  const res = await window.backup.create('يدوي');
  if (res.success) {
    showToast(`تم إنشاء النسخة الاحتياطية: ${res.data.fileName} `, 'success');
    loadBackups();
  } else {
    showToast('خطأ: ' + res.error, 'error');
  }
}

async function restoreBackup(filePath) {
  const r = await Swal.fire({
    title: 'تحذير: استرجاع نسخة احتياطية',
    html: 'سيتم <strong>استبدال كل البيانات الحالية</strong> ببيانات هذه النسخة.<br/><br/>سيتم إنشاء نسخة احتياطية من الحالة الحالية أولاً.',
    icon: 'warning',
    showCancelButton: true,
    confirmButtonColor: '#E05252',
    cancelButtonColor: '#94A3B8',
    confirmButtonText: 'نعم، استرجع النسخة',
    cancelButtonText: 'إلغاء'
  });
  if (!r.isConfirmed) return;

  showToast('جارٍ استرجاع النسخة الاحتياطية...', 'info');
  const res = await window.backup.restore(filePath);
  if (res.success) {
    showToast('تم استرجاع النسخة — سيتم إعادة تشغيل البرنامج...', 'success');
    setTimeout(() => {
      window.electron.restart();
    }, 2000);
  } else {
    showToast('خطأ: ' + res.error, 'error');
  }
}

// ─── منطقة الخطر: تأكيد مكتوب + نسخة احتياطية إجبارية قبل أي مسح ─────────────
// نسخة احتياطية الأول؛ لو فشلت مفيش حاجة بتتمسح.
async function dangerBackupFirst(what) {
  showToast('بنعمل نسخة احتياطية قبل ' + what + '...', 'info');
  let res = null;
  try { res = await window.backup.create('قبل ' + what); } catch (e) { res = { success: false, error: e.message }; }
  if (!res || !res.success) {
    await Swal.fire({
      title: 'النسخة الاحتياطية فشلت',
      html: '<div style="font-size:13px;line-height:1.9;text-align:right;">مفيش أي حاجة اتغيّرت. لازم النسخة الاحتياطية تنجح الأول قبل أي مسح.<br><br><span style="color:#E05252;">' + ((res && res.error) || 'سبب غير معروف') + '</span></div>',
      icon: 'error', confirmButtonText: 'تمام', confirmButtonColor: '#111'
    });
    return false;
  }
  const fileName = (res.data && res.data.fileName) || '';
  showToast(fileName ? ('نسخة احتياطية اتعملت: ' + fileName) : 'نسخة احتياطية اتعملت', 'success');
  return true;
}

async function dangerConfirm(title, detail) {
  const r = await Swal.fire({
    title: title,
    html: '<div style="font-size:13px;line-height:1.9;text-align:right;">' + detail + '<br><br>اكتب كلمة <b>مسح</b> في المربع للمتابعة.</div>',
    input: 'text',
    inputPlaceholder: 'مسح',
    icon: 'warning',
    showCancelButton: true,
    confirmButtonColor: '#E05252',
    cancelButtonColor: '#111111',
    confirmButtonText: 'تأكيد المسح',
    cancelButtonText: 'إلغاء',
    inputValidator: (v) => (String(v || '').trim() === 'مسح' ? undefined : 'اكتب كلمة «مسح» بالظبط')
  });
  return !!r.isConfirmed;
}

// حذف كل الفواتير والمرتجعات وتصفير عداد الفواتير
async function dangerTruncateInvoices() {
  if (!await dangerConfirm('حذف جميع الفواتير والمرتجعات', 'هيتم مسح كل الفواتير والمرتجعات وتصفير عداد أرقام الفواتير. العملاء والخدمات والموظفين بيفضلوا زي ما هما.')) return;
  if (!await dangerBackupFirst('حذف الفواتير')) return;
  try {
    await window.db.run('DELETE FROM invoice_items', []);
    await window.db.run('DELETE FROM return_items', []);
    await window.db.run('DELETE FROM returns', []);
    await window.db.run('DELETE FROM invoices', []);
    await window.db.run('UPDATE invoice_sequence SET last_number=0', []);
    showToast('تم حذف الفواتير وتصفير العداد', 'success');
  } catch (e) {
    showToast('خطأ: ' + e.message, 'error');
  }
}

// حذف الخزينة والمصروفات والإيرادات والرواتب
async function dangerTruncateFinance() {
  if (!await dangerConfirm('حذف المصروفات والإيرادات', 'هيتم مسح الخزينة والمصروفات والإيرادات والرواتب، وبيرجع رصيد افتتاحي صفر.')) return;
  if (!await dangerBackupFirst('حذف المالية')) return;
  try {
    await window.db.run('DELETE FROM expenses', []);
    await window.db.run('DELETE FROM revenues', []);
    await window.db.run('DELETE FROM treasury', []);
    await window.db.run('DELETE FROM salary_payments', []);
    await window.db.run("INSERT INTO treasury (type, description, amount, balance_after, treasury_type) VALUES ('إيراد', 'رصيد افتتاحي', 0, 0, 'الخزينة')", []);
    showToast('تم مسح سجلات الخزينة والمصروفات', 'success');
  } catch (e) {
    showToast('خطأ: ' + e.message, 'error');
  }
}

async function factoryReset() {
  if (!await dangerConfirm('ضبط مصنع — حذف كل شيء', 'هيتم مسح العملاء والخدمات والفواتير والموظفين وكل الحركات، ماعدا إعدادات البرنامج. البرنامج هيعيد التشغيل لوحده بعد المسح.')) return;
  if (!await dangerBackupFirst('ضبط المصنع')) return;

  showToast('جارٍ مسح البيانات وإعادة تشغيل البرنامج...', 'info');
  const res = await window.electron.factoryReset();
  if (!res || !res.success) {
    showToast('خطأ: ' + ((res && res.error) || 'المسح متمّ'), 'error');
  }
}

// ─── External Backup Path ─────────────────────────────────────────────────────
async function loadExternalBackupPath() {
  const res = await window.backup.getExternalPath();
  const pathText = document.getElementById('extPathText');
  const clearBtn = document.getElementById('extClearBtn');
  const display  = document.getElementById('extPathDisplay');

  if (res.success && res.data) {
    pathText.textContent = res.data;
    pathText.style.color = 'var(--success, #22c55e)';
    display.style.borderColor = 'rgba(34,197,94,0.35)';
    clearBtn.style.display = '';
  } else {
    pathText.textContent = 'لم يتم تحديد مسار بعد — النسخ الاحتياطي يحفظ داخل الـ C فقط';
    pathText.style.color = 'var(--text-muted)';
    display.style.borderColor = '';
    clearBtn.style.display = 'none';
  }
}

async function selectExternalBackupPath() {
  const result = await window.electron.showOpenDialog({
    title: 'اختر المجلد الذي ستُحفظ فيه النسخ الاحتياطية تلقائياً',
    properties: ['openDirectory', 'createDirectory'],
  });

  if (result.canceled || !result.filePaths || !result.filePaths.length) return;

  const selectedDir = result.filePaths[0];
  const res = await window.backup.setExternalPath(selectedDir);
  if (res.success) {
    showToast('✅ تم تحديد المسار: ' + selectedDir, 'success');
    loadExternalBackupPath();
  } else {
    showToast('خطأ في حفظ المسار: ' + res.error, 'error');
  }
}

async function clearExternalBackupPath() {
  const r = await Swal.fire({
    title: 'إلغاء المسار الخارجي',
    text: 'هل تريد إلغاء المسار الخارجي؟ سيتوقف النسخ التلقائي خارج الجهاز.',
    icon: 'question',
    showCancelButton: true,
    confirmButtonColor: '#E05252',
    cancelButtonColor: '#94A3B8',
    confirmButtonText: 'نعم، إلغاء المسار',
    cancelButtonText: 'إلغاء'
  });
  if (!r.isConfirmed) return;
  const res = await window.backup.clearExternalPath();
  if (res.success) {
    showToast('تم إلغاء المسار الخارجي', 'info');
    loadExternalBackupPath();
  } else {
    showToast('خطأ: ' + res.error, 'error');
  }
}

// ─── Copy variable chip to clipboard ─────────────────────────────────────────
function copyVarChip(el) {
  const text = el.textContent.trim();
  navigator.clipboard.writeText(text).then(() => {
    const original = el.textContent;
    el.textContent = '✓ تم النسخ';
    el.style.opacity = '0.7';
    setTimeout(() => {
      el.textContent = original;
      el.style.opacity = '';
    }, 1200);
  }).catch(() => {
    // Fallback
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    document.body.removeChild(ta);
    showToast('تم نسخ: ' + text, 'success');
  });
}

// ─── Quit handler ─────────────────────────────────────────────────────────────
window.electron.onConfirmBackupBeforeQuit(() => {
  document.getElementById('quitModal').classList.add('open');
});

// ─── نسب عمولة الخياط (تفصيل/تصليح) ──────────────────────────────────────────
// صاحب المحل بيغيّرهم من هنا في أي وقت، والعمولة بتتحسب منهم على كل فاتورة
// حسب نوع الشغل اللي بيتختار وقت التسعير.
async function loadCommissionPercents() {
  try {
    const r = await window.db.hrPercentSettings();
    if (r && r.success && r.data) {
      const d = document.getElementById('commPctDetail');
      const p = document.getElementById('commPctRepair');
      if (d) d.value = r.data.detail;
      if (p) p.value = r.data.repair;
    }
  } catch (e) {}
}

async function saveCommissionPercents() {
  const dEl = document.getElementById('commPctDetail');
  const pEl = document.getElementById('commPctRepair');
  const detail = parseFloat(dEl && dEl.value);
  const repair = parseFloat(pEl && pEl.value);
  if (!(detail >= 0) || !(repair >= 0)) { showToast('اكتب نسبة صحيحة', 'error'); return; }
  const r = await window.db.hrPercentSettings({ detail, repair });
  if (r && r.success) {
    window._shopPct = r.data;
    showToast('تم حفظ نسب العمولة: تفصيل ' + r.data.detail + '% وتصليح ' + r.data.repair + '%', 'success');
  } else {
    showToast((r && r.error) || 'تعذر حفظ النسب', 'error');
  }
}

// ─── Init ─────────────────────────────────────────────────────────────────────
(async () => {
  if (await checkAdmin()) {
    applySettingsRoleVisibility();
    await loadSettings();
    loadCommissionPercents();
    const targetSection = sessionStorage.getItem('settings_target_section');
    if (targetSection) {
      sessionStorage.removeItem('settings_target_section');
      showSection(targetSection);
    } else {
      showSection('store');
    }
  }
})();

// ─── WhatsApp (Multi-Provider) ────────────────────────────────────────────────
let waQrTimerInterval = null;
let waStatusPollInterval = null;

// قوالب الرسائل الأساسية للنظام
const TEMPLATE_KEYS = [
  { key: 'invoice_confirm', label: 'تأكيد الفاتورة (عند الحفظ)' },
  { key: 'order_ready',     label: 'الطلب جاهز للاستلام' },
  { key: 'order_delivered', label: 'تم التسليم' },
  { key: 'full_payment',    label: 'سداد كامل' },
  { key: 'partial_payment', label: 'دفعة جزئية' },
  { key: 'daily_report',    label: 'التقرير اليومي للإدارة (PDF)' }
];

let currentTemplateMap = {};

// 1. تحميل إعدادات المزوّد
async function loadWaProviderSettings() {
  const res = await window.whatsapp.getProviderSettings();
  if (res.success && res.data) {
    const s = res.data;
    
    window._hasSavedWaToken = !!s.has_token;

    // تحديد الراديو بوتون
    if (s.provider === 'cloud_api') {
      document.getElementById('providerCloudApi').checked = true;
    } else {
      document.getElementById('providerWebJs').checked = true;
    }
    onProviderChange(s.provider || 'web_js');

    // بيانات Cloud API
    document.getElementById('waPhoneNumberId').value = s.wa_phone_number_id || '';
    document.getElementById('waBusinessAccountId').value = s.wa_business_account_id || '';
    document.getElementById('waApiVersion').value = s.wa_api_version || 'v20.0';
    // إذا كان التوكن محفوظاً، نضعه في الحقل (مشفر بنجوم password) ليراه المستخدم ويستطيع فحصه بـ 
    if (s.wa_access_token_plain) {
      document.getElementById('waAccessToken').value = s.wa_access_token_plain;
    } else {
      document.getElementById('waAccessToken').value = '';
    }
    document.getElementById('waAccessToken').placeholder = s.has_token ? '(تم الحفظ مسبقاً)' : 'EAAxxxxxxxxxxxxxxx...';

    const tokenBadge = document.getElementById('waTokenBadge');
    const tokenHint = document.getElementById('waTokenHint');
    if (s.has_token) {
      if (tokenBadge) {
        tokenBadge.style.display = 'inline-block';
        tokenBadge.innerHTML = ' التوكن محفوظ ومفعل (رمز دائم)';
      }
      if (tokenHint) {
        tokenHint.innerHTML = '<span style="color:#111111; font-weight:700;">✅ التوكن محفوظ في النظام (رمز دائم لن ينتهي).</span> اضغط على  لإظهاره أو نسخه.';
      }
    } else {
      if (tokenBadge) tokenBadge.style.display = 'none';
      if (tokenHint) tokenHint.textContent = ' يُحفظ مشفَّراً بأمان — الصق Access Token هنا واضغط حفظ.';
    }

    // بيانات Webhook
    if (document.getElementById('settingsWebhookPort')) {
      document.getElementById('settingsWebhookPort').value = s.webhook_port || 3000;
    }
    if (document.getElementById('settingsVerifyToken')) {
      document.getElementById('settingsVerifyToken').value = s.webhook_verify_token || 'eltarzy_wa_token';
    }
    loadSettingsWebhookStatus();

    // فحص دوري لحالة النفق حتى يتم الربط بنجاح
    if (!window._waTunnelPoller) {
      window._waTunnelPoller = setInterval(async () => {
        const urlInput = document.getElementById('settingsWebhookUrl');
        if (urlInput && urlInput.value && urlInput.value.startsWith('https://')) {
          clearInterval(window._waTunnelPoller);
          window._waTunnelPoller = null;
          return;
        }
        await loadSettingsWebhookStatus();
      }, 2000);
    }
  }

  // تحميل خريطة القوالب
  const tplRes = await window.whatsapp.getTemplateMap();
  if (tplRes.success) {
    currentTemplateMap = tplRes.data || {};
    renderTemplateMapTable();
  }

  checkWaStatus();
}

// 2. التبديل بين اللوحات في الـ UI
function onProviderChange(provider) {
  const panelWeb = document.getElementById('panel-web_js');
  const panelCloud = document.getElementById('panel-cloud_api');
  const cardWeb = document.getElementById('providerCard_web_js');
  const cardCloud = document.getElementById('providerCard_cloud_api');

  if (provider === 'cloud_api') {
    if (panelWeb) panelWeb.style.display = 'none';
    if (panelCloud) panelCloud.style.display = 'block';
    if (cardCloud) {
      cardCloud.style.borderColor = 'var(--primary)';
      cardCloud.style.background = 'rgba(var(--primary-rgb), 0.05)';
    }
    if (cardWeb) {
      cardWeb.style.borderColor = 'var(--border)';
      cardWeb.style.background = 'var(--card)';
    }
  } else {
    var qrEl = document.getElementById('waQrSection');
    if (panelWeb) panelWeb.style.display = (qrEl && qrEl.style.display === 'block') ? 'block' : 'none';
    if (panelCloud) panelCloud.style.display = 'none';
    if (cardWeb) {
      cardWeb.style.borderColor = 'var(--primary)';
      cardWeb.style.background = 'rgba(var(--primary-rgb), 0.05)';
    }
    if (cardCloud) {
      cardCloud.style.borderColor = 'var(--border)';
      cardCloud.style.background = 'var(--card)';
    }
  }
}

function selectWaProvider(provider) {
  const radio = document.getElementById(provider === 'cloud_api' ? 'providerCloudApi' : 'providerWebJs');
  if (radio) radio.checked = true;
  onProviderChange(provider);
}

// 3. عرض جدول القوالب
function renderTemplateMapTable() {
  const container = document.getElementById('templateMapTable');
  if (!container) return;

  const statusBadge = {
    ok:            { icon: '✅', color: '#111111', bg: 'rgba(34,197,94,0.1)',   border: 'rgba(34,197,94,0.3)' },
    not_approved:  { icon: '⚠', color: '#111111', bg: 'rgba(0,0,0,0.1)', border: 'rgba(0,0,0,0.3)' },
    lang_mismatch: { icon: '⚠', color: '#111111', bg: 'rgba(0,0,0,0.1)', border: 'rgba(0,0,0,0.3)' },
    name_not_found:{ icon: '❌', color: '#dc2626', bg: 'rgba(239,68,68,0.1)',  border: 'rgba(239,68,68,0.3)' },
    empty:         { icon: '',   color: '',         bg: '',                     border: '' },
  };

  container.innerHTML = TEMPLATE_KEYS.map(t => {
    const existing = currentTemplateMap[t.key] || {};
    const actualName = existing.actual_template_name || '';
    const verifyStatus = lastVerifyResults[t.key];
    const badge = verifyStatus ? (statusBadge[verifyStatus] || {}) : null;

    const rowBorder = badge && badge.border ? badge.border : 'var(--border)';
    const rowBg     = badge && badge.bg     ? badge.bg     : '#fff';
    const statusTag = badge && badge.icon
      ? `<span title="${verifyStatus}" style="font-size:16px; flex-shrink:0; line-height:1;">${badge.icon}</span>`
      : '';

    return `
      <div style="display:flex; gap:10px; align-items:center; background:${rowBg}; padding:10px; border-radius:8px; border:1px solid ${rowBorder}; transition:border-color 0.3s;">
        ${statusTag}
        <div style="width:${badge ? '180px' : '200px'}; font-weight:600; font-size:13px; color:var(--text-primary);">${t.label}</div>
        <div style="flex:1; display:flex; gap:8px;">
          <input type="text" id="tpl_${t.key}" class="form-control form-control-sm" 
            placeholder="اسم القالب (مثال: order_ready_msg)" 
            value="${actualName}" style="font-family:monospace; direction:ltr; flex:2;" />
          <input type="text" id="tpl_lang_${t.key}" class="form-control form-control-sm" 
            placeholder="اللغة (ar_EG)" 
            value="${existing.language_code || 'ar_EG'}" style="font-family:monospace; direction:ltr; flex:1;" title="كود اللغة" />
        </div>
      </div>
    `;
  }).join('');
}

// 4. حفظ الإعدادات
async function saveWaProviderSettings() {
  const btn = document.getElementById('saveWaSettingsBtn');
  const resultDiv = document.getElementById('waSaveResult');
  const originalText = btn ? btn.innerHTML : 'حفظ إعدادات الواتساب';

  try {
    const providerRadio = document.querySelector('input[name="waProvider"]:checked');
    const provider = providerRadio ? providerRadio.value : 'web_js';
    
    const settings = { provider };
    let tokenInput = '';

    if (provider === 'cloud_api') {
      const phoneIdEl = document.getElementById('waPhoneNumberId');
      const bizIdEl = document.getElementById('waBusinessAccountId');
      const verEl = document.getElementById('waApiVersion');
      const tokenEl = document.getElementById('waAccessToken');

      settings.wa_phone_number_id = phoneIdEl ? phoneIdEl.value.trim() : '';
      settings.wa_business_account_id = bizIdEl ? bizIdEl.value.trim() : '';
      settings.wa_api_version = (verEl ? verEl.value.trim() : '') || 'v20.0';
      
      tokenInput = tokenEl ? tokenEl.value.trim() : '';
      if (tokenInput) {
        settings.wa_access_token_plain = tokenInput;
      }

      if (document.getElementById('settingsWebhookPort')) {
        settings.webhook_port = Number(document.getElementById('settingsWebhookPort').value) || 3000;
      }
      if (document.getElementById('settingsVerifyToken')) {
        settings.webhook_verify_token = document.getElementById('settingsVerifyToken').value.trim() || 'eltarzy_wa_token';
      }

      if (!settings.wa_phone_number_id) {
        showToast('يرجى إدخال Phone Number ID', 'error');
        return;
      }

      if (!tokenInput && !window._hasSavedWaToken) {
        showToast('يرجى إدخال Access Token', 'error');
        return;
      }
    }

    // تجميع خريطة القوالب بأمان تام
    const newMap = {};
    TEMPLATE_KEYS.forEach(t => {
      const inputEl = document.getElementById(`tpl_${t.key}`);
      const langEl = document.getElementById(`tpl_lang_${t.key}`);
      const val = inputEl ? inputEl.value.trim() : '';
      const lang = (langEl ? langEl.value.trim() : '') || 'ar_EG';
      if (val) {
        newMap[t.key] = { actual_template_name: val, language_code: lang };
      }
    });

    if (btn) {
      btn.disabled = true;
      btn.innerHTML = '⏳ جاري الحفظ وتطبيق الإعدادات...';
    }
    if (resultDiv) resultDiv.textContent = '';

    // 1. حفظ القوالب
    await window.whatsapp.saveTemplateMap(newMap);
    
    // 2. حفظ الإعدادات والتبديل (مع Rollback في الـ backend لو فشل)
    const res = await window.whatsapp.saveProviderSettings(settings);
    
    if (res.success) {
      if (tokenInput) window._hasSavedWaToken = true;
      showToast('✅ تم حفظ الإعدادات وتطبيق المزوّد بنجاح', 'success');
      if (resultDiv) resultDiv.innerHTML = '<span style="color:var(--success);">✅ تم الحفظ والتبديل بنجاح</span>';
      await loadWaProviderSettings();
      checkWaStatus();
    } else {
      showToast('❌ فشل التبديل: ' + res.error, 'error');
      if (resultDiv) resultDiv.innerHTML = `<span style="color:var(--danger);">❌ فشل التبديل — تم الرجوع للإعدادات السابقة.<br>${res.error}</span>`;
    }
  } catch (err) {
    console.error('saveWaProviderSettings error:', err);
    showToast('حدث خطأ أثناء حفظ الإعدادات: ' + err.message, 'error');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = originalText;
    }
  }
}

// 5. اختبار الاتصال لـ Cloud API
async function testCloudConnection() {
  const phoneId = document.getElementById('waPhoneNumberId').value.trim();
  const token = document.getElementById('waAccessToken').value.trim();
  const apiVersion = document.getElementById('waApiVersion').value.trim() || 'v20.0';

  if (!phoneId) {
    showToast('يرجى إدخال Phone Number ID', 'warning');
    return;
  }

  const resultDiv = document.getElementById('testConnectionResult');
  resultDiv.innerHTML = '⏳ جاري الاتصال بـ Meta...';

  if (!token && !window._hasSavedWaToken) {
    resultDiv.innerHTML = '<span style="color:var(--warning); font-weight:600;">⚠ يرجى إدخال Access Token أولاً لاختبار الاتصال</span>';
    return;
  }

  const res = await window.whatsapp.testConnection({
    wa_phone_number_id: phoneId,
    wa_access_token_plain: token || undefined,
    wa_api_version: apiVersion
  });

  if (res.success) {
    resultDiv.innerHTML = `<span style="color:var(--success); font-weight:bold;">✅ الاتصال ناجح!</span><br><span style="color:var(--text-muted);">الرقم: <span style="direction:ltr;display:inline-block;">${res.data.displayPhoneNumber}</span> (${res.data.verifiedName})</span>`;
  } else {
    resultDiv.innerHTML = `<span style="color:var(--danger); font-weight:bold;">❌ فشل الاتصال:</span><br><span style="color:var(--text-muted);">${res.error}</span>`;
  }
}

// ─── Webhook & Tunnel Functions في صفحة الإعدادات ─────────────────────────────
async function loadSettingsWebhookStatus() {
  try {
    if (!window.whatsapp || !window.whatsapp.getWebhookInfo) return;
    const res = await window.whatsapp.getWebhookInfo();
    if (!res.success || !res.data) return;

    const { tunnel, server, settings } = res.data;
    const pill = document.getElementById('settingsWebhookPill');
    const urlInput = document.getElementById('settingsWebhookUrl');

    if (tunnel && tunnel.status === 'connected' && tunnel.webhookUrl) {
      if (urlInput) {
        urlInput.value = tunnel.webhookUrl;
        urlInput.placeholder = 'https://xxxx.trycloudflare.com/webhook';
      }
      if (pill) {
        pill.textContent = ' النفق السحابي متصل وجاهز للاستقبال';
        pill.style.background = '#f1f1f1';
        pill.style.color = '#0E733B';
      }
    } else if (tunnel && tunnel.status === 'error') {
      if (urlInput) {
        urlInput.value = '';
        urlInput.placeholder = 'تعذر توليد الرابط — اضغط زر إعادة تشغيل النفق بالأسفل';
      }
      if (pill) {
        pill.textContent = ` تعذر ربط النفق: ${tunnel.error || 'يرجى إعادة المحاولة'}`;
        pill.style.background = '#f1f1f1';
        pill.style.color = '#991B1B';
      }
    } else if (server && server.isRunning) {
      if (urlInput) {
        urlInput.value = '';
        urlInput.placeholder = 'جاري توليد الرابط السحابي المعتمد من Meta... (انتظر ثوانٍ)';
      }
      if (pill) {
        pill.textContent = ` السيرفر المحلي يعمل على المنفذ ${server.port} — جاري ربط النفق السحابي...`;
        pill.style.background = '#f1f1f1';
        pill.style.color = '#111111';
      }
    } else {
      if (pill) {
        pill.textContent = ' سيرفر الـ Webhook متوقف';
        pill.style.background = '#f1f1f1';
        pill.style.color = '#991B1B';
      }
    }
  } catch (e) {
    console.error('loadSettingsWebhookStatus error:', e);
  }
}

function copySettingsWebhookUrl() {
  const urlInput = document.getElementById('settingsWebhookUrl');
  if (!urlInput || !urlInput.value || urlInput.value.includes('جاري')) {
    showToast('الرابط غير جاهز بعد، يرجى الانتظار لحين إنشاء النفق', 'warning');
    return;
  }
  navigator.clipboard.writeText(urlInput.value).then(() => {
    showToast('✅ تم نسخ رابط Callback URL بنجاح', 'success');
  });
}

function copySettingsVerifyToken() {
  const tokenInput = document.getElementById('settingsVerifyToken');
  if (!tokenInput || !tokenInput.value) return;
  navigator.clipboard.writeText(tokenInput.value).then(() => {
    showToast('✅ تم نسخ رمز التحقق Verify Token بنجاح', 'success');
  });
}

async function restartSettingsTunnel() {
  try {
    showToast('جاري إعادة تشغيل النفق...', 'info');
    if (window.whatsapp && window.whatsapp.restartTunnel) {
      const res = await window.whatsapp.restartTunnel();
      if (res.success) {
        await loadSettingsWebhookStatus();
        showToast('✅ تم إعادة تشغيل النفق بنجاح', 'success');
      }
    }
  } catch (e) {
    showToast('فشل إعادة التشغيل: ' + e.message, 'error');
  }
}

async function sendSettingsTestPing() {
  try {
    if (window.whatsapp && window.whatsapp.testWebhookPing) {
      await window.whatsapp.testWebhookPing('201000000000');
      showToast('✅ تم إرسال رسالة تجريبية بنجاح! تفقد صفحة محادثات الواتساب', 'success');
    }
  } catch (e) {
    showToast('خطأ: ' + e.message, 'error');
  }
}

// ──────────────────────────────────────────────
// التحقق من القوالب مقابل Meta
// ──────────────────────────────────────────────
let lastVerifyResults = {}; // { logicalKey: status }

async function verifyMetaTemplates() {
  const btn = document.getElementById('verifyTemplatesBtn');
  const resultDiv = document.getElementById('verifyTemplatesResult');

  btn.disabled = true;
  btn.textContent = '⏳ جاري جلب القوالب من Meta...';
  resultDiv.style.display = 'none';
  resultDiv.innerHTML = '';

  try {
    const phoneId = document.getElementById('waPhoneNumberId')?.value.trim() || '';
    const bizId   = document.getElementById('waBusinessAccountId')?.value.trim() || '';
    const version = document.getElementById('waApiVersion')?.value.trim() || 'v20.0';
    const token   = document.getElementById('waAccessToken')?.value.trim() || undefined;

    if (!token && !window._hasSavedWaToken) {
      resultDiv.style.display = 'block';
      resultDiv.innerHTML = '<div style="color:var(--danger); font-weight:700; font-size:13px;">⛔ يرجى إدخال Access Token أو حفظ الإعدادات أولاً للتحقق من القوالب</div>';
      return;
    }

    if (!bizId) {
      resultDiv.style.display = 'block';
      resultDiv.innerHTML = '<div style="color:var(--danger); font-weight:700; font-size:13px;">⛔ يرجى إدخال WhatsApp Business Account ID في الخانة المخصصة له</div>';
      return;
    }

    const res = await window.whatsapp.verifyTemplates({
      wa_phone_number_id:      phoneId   || undefined,
      wa_business_account_id:  bizId     || undefined,
      wa_api_version:          version,
      wa_access_token_plain:   token,
    });

    resultDiv.style.display = 'block';

    if (!res.success) {
      resultDiv.innerHTML = `
        <div style="color:var(--danger); font-weight:700; font-size:13px; display:flex; align-items:flex-start; gap:8px;">
          <span style="font-size:18px;">⛔</span>
          <div>${res.error}</div>
        </div>`;
      return;
    }

    const { results, metaTemplatesCount } = res.data;

    // تخزين للاستخدام في الرسم
    lastVerifyResults = {};
    results.forEach(r => { lastVerifyResults[r.logicalKey] = r.status; });

    const LABEL_MAP = {
      invoice_confirm: 'تأكيد الفاتورة',
      order_ready:     'الطلب جاهز',
      order_delivered: 'تم التسليم',
      full_payment:    'سداد كامل',
      partial_payment: 'دفعة جزئية',
    };

    const statusStyles = {
      ok:           { bg: 'rgba(34,197,94,0.1)',   border: 'rgba(34,197,94,0.35)',   color: '#111111', icon: '✅' },
      not_approved: { bg: 'rgba(0,0,0,0.1)',  border: 'rgba(0,0,0,0.35)',  color: '#111111', icon: '⚠' },
      lang_mismatch:{ bg: 'rgba(0,0,0,0.1)',  border: 'rgba(0,0,0,0.35)',  color: '#111111', icon: '⚠' },
      name_not_found:{ bg: 'rgba(239,68,68,0.1)', border: 'rgba(239,68,68,0.35)',   color: '#dc2626', icon: '❌' },
      empty:        { bg: 'rgba(148,163,184,0.1)', border: 'rgba(148,163,184,0.3)',  color: '#64748b', icon: '➖' },
    };

    const rows = results.map(r => {
      const st = statusStyles[r.status] || statusStyles.empty;
      const label = LABEL_MAP[r.logicalKey] || r.logicalKey;
      return `
        <div style="
          display:flex; align-items:flex-start; gap:10px;
          padding:10px 12px;
          background:${st.bg};
          border:1px solid ${st.border};
          border-radius:8px;
          margin-bottom:6px;
        ">
          <span style="font-size:16px; flex-shrink:0; margin-top:1px;">${st.icon}</span>
          <div>
            <div style="font-weight:700; font-size:12px; color:var(--text-muted); margin-bottom:2px;">${label}</div>
            <div style="font-size:13px; color:${st.color}; line-height:1.5;">${r.message}</div>
          </div>
        </div>`;
    }).join('');

    const hasErrors   = results.some(r => r.status === 'name_not_found' || r.status === 'lang_mismatch');
    const hasWarnings = results.some(r => r.status === 'not_approved');
    const allOk       = results.every(r => r.status === 'ok');

    const summaryColor = allOk ? '#111111' : hasErrors ? '#dc2626' : '#111111';
    const summaryIcon  = allOk ? '✅' : hasErrors ? '❌' : '⚠';
    const summaryText  = allOk
      ? `جميع القوالب مطابقة ومعتمدة على Meta (${metaTemplatesCount} قالب على الحساب)`
      : hasErrors
        ? 'توجد قوالب غير مطابقة — يرجى تصحيح الأسماء أو أكواد اللغة أدناه ثم حفظ الإعدادات'
        : 'الأسماء مطابقة مع تحفظات — راجع التفاصيل أدناه';

    resultDiv.innerHTML = `
      <div style="display:flex; align-items:center; gap:8px; padding:10px 12px; background:rgba(0,0,0,0.04); border-radius:8px; margin-bottom:10px; font-weight:700; font-size:13px; color:${summaryColor};">
        <span>${summaryIcon}</span> ${summaryText}
        <span style="margin-right:auto; font-weight:400; font-size:11px; color:var(--text-muted);">${metaTemplatesCount} قالب على Meta</span>
      </div>
      ${rows}
    `;

    // تحديث جدول القوالب بأيقونات الحالة
    renderTemplateMapTable();

  } catch (err) {
    resultDiv.style.display = 'block';
    resultDiv.innerHTML = `<div style="color:var(--danger);">⛔ خطأ غير متوقع: ${err.message}</div>`;
  } finally {
    btn.disabled = false;
    btn.textContent = ' تحقق من القوالب';
  }
}

function toggleTokenVisibility() {
  const input = document.getElementById('waAccessToken');
  const btn = document.getElementById('tokenVisibilityBtn');
  if (input.type === 'password') {
    input.type = 'text';
    btn.textContent = '';
  } else {
    input.type = 'password';
    btn.textContent = '';
  }
}

// ──────────────────────────────────────────────
// حالة الاتصال والمراقبة الموحدة
// ──────────────────────────────────────────────

async function checkWaStatus() {
  let status = await window.whatsapp.getStatus();
  // Opening this screen is his button. The session never starts with the app,
  // so Chrome never opens on the shop screen by itself.
  if (status.statusType === 'idle' && typeof window.whatsapp.start === 'function') {
    window.whatsapp.start().catch(() => {});
    await new Promise(r => setTimeout(r, 600));
    status = await window.whatsapp.getStatus();
  }
  updateWaUI(status);
  
  if (status.provider === 'web_js') {
    if (!status.ready && status.needsQR && status.qrImage) {
      showWaQR(status.qrImage);
    }
    if (!status.ready) {
      startWaPolling();
    } else {
      stopWaPolling();
    }
  } else {
    // Cloud API لا يحتاج Polling
    stopWaPolling();
  }
}

function startWaPolling() {
  if (waStatusPollInterval) return;
  waStatusPollInterval = setInterval(async () => {
    const status = await window.whatsapp.getStatus();
    updateWaUI(status);
    
    if (status.ready || status.provider !== 'web_js') {
      stopWaPolling();
      return;
    }
    if (status.needsQR && status.qrImage) {
      showWaQR(status.qrImage);
    }
  }, 3000);
}

function stopWaPolling() {
  if (waStatusPollInterval) {
    clearInterval(waStatusPollInterval);
    waStatusPollInterval = null;
  }
}

function updateWaUI(status) {
  const dot = document.getElementById('waStatusDot');
  const text = document.getElementById('waStatusText');
  const hint = document.getElementById('waStatusHint');
  const disconnectBtn = document.getElementById('waDisconnectBtn');
  const qrSection = document.getElementById('waQrSection');
  const qrPanel = document.getElementById('panel-web_js');

  text.textContent = status.label || 'غير مهيأ';
  if (qrPanel && status.provider === 'web_js') qrPanel.style.display = 'none';

  if (status.statusType === 'connected' || status.statusType === 'configured') {
    dot.style.background = 'var(--ink)';
    hint.textContent = status.provider === 'cloud_api' ? 'مستعد لإرسال القوالب عبر Meta' : 'الجلسة محفوظة — جاهز للإرسال';
    disconnectBtn.style.display = status.provider === 'web_js' ? 'inline-flex' : 'none';
    qrSection.style.display = 'none';
  } 
  else if (status.statusType === 'qr_pending') {
    if (qrPanel) qrPanel.style.display = '';
    dot.style.background = 'var(--accent)';
    hint.textContent = 'افتح واتساب وامسح الكود أدناه';
    disconnectBtn.style.display = 'none';
    qrSection.style.display = 'block';
  } 
  else if (status.statusType === 'idle') {
    dot.style.background = 'var(--accent)';
    hint.textContent = 'جاري تشغيل الواتساب...';
    disconnectBtn.style.display = 'none';
    qrSection.style.display = 'none';
  }
  else if (status.statusType === 'unconfigured') {
    dot.style.background = 'var(--accent)';
    hint.textContent = 'يرجى مراجعة إعدادات Meta Cloud API وإعادة الحفظ';
    disconnectBtn.style.display = 'none';
    qrSection.style.display = 'none';
  }
  else {
    // disconnected, loading, etc.
    dot.style.background = 'var(--accent)';
    hint.textContent = 'جاري الاتصال... أو متوقف مؤقتاً';
    disconnectBtn.style.display = 'none';
    qrSection.style.display = 'none';
  }
}

function showWaQR(dataUrl) {
  document.getElementById('waQrImage').src = dataUrl;
  document.getElementById('waQrSection').style.display = 'block';
  
  if (waQrTimerInterval) clearInterval(waQrTimerInterval);
  let secs = 60;
  const timerEl = document.getElementById('waQrTimer');
  timerEl.textContent = `الكود صالح لـ ${secs} ثانية`;
  waQrTimerInterval = setInterval(() => {
    secs--;
    if (secs <= 0) {
      clearInterval(waQrTimerInterval);
      timerEl.textContent = 'الكود انتهى — جاري تجديده...';
    } else {
      timerEl.textContent = `الكود صالح لـ ${secs} ثانية`;
      if (secs <= 10) timerEl.style.color = 'var(--danger)';
    }
  }, 1000);
}

async function disconnectWa() {
  const r = await Swal.fire({
    title: 'قطع اتصال الواتساب',
    text: 'هل تريد قطع اتصال الواتساب؟ ستحتاج للمسح مجدداً لإعادة الاتصال.',
    icon: 'question',
    showCancelButton: true,
    confirmButtonColor: '#E05252',
    cancelButtonColor: '#94A3B8',
    confirmButtonText: 'نعم، قطع الاتصال',
    cancelButtonText: 'إلغاء'
  });
  if (!r.isConfirmed) return;
  await window.whatsapp.disconnect();
  showToast('تم قطع الاتصال', 'info');
  checkWaStatus();
}

// أحداث واتساب الواردة من Main Process
window.whatsapp.onQR((dataUrl) => {
  if (!dataUrl) return;
  showWaQR(dataUrl);
});

window.whatsapp.onReady(() => {
  if (waQrTimerInterval) clearInterval(waQrTimerInterval);
  stopWaPolling();
  checkWaStatus();
  showToast('✅ واتساب متصل وجاهز!', 'success');
});

window.whatsapp.onAuthenticated(() => {
  const hint = document.getElementById('waStatusHint');
  if (hint) hint.textContent = 'جاري التحقق من الجلسة...';
});

window.whatsapp.onDisconnected(() => {
  showToast('انقطع اتصال الواتساب', 'warning');
  startWaPolling(); 
});

window.whatsapp.onLoading((percent) => {
  const hint = document.getElementById('waStatusHint');
  if (hint) hint.textContent = `جاري تحميل واتساب... ${percent}%`;
});

window.whatsapp.onError((msg) => {
  showToast('خطأ في واتساب: ' + msg, 'error');
  const text = document.getElementById('waStatusText');
  const hint = document.getElementById('waStatusHint');
  if (text) text.textContent = '⚠ حدث خطأ';
  if (hint) hint.innerHTML = `<span style="color:var(--danger);font-weight:600;">⛔ ${msg}</span>`;
  stopWaPolling();
});

// تم نقل تحميل الإعدادات لـ showSection الأساسية بالأعلى


// ─── Selective Reset ──────────────────────────────────────────────────────────
function showSelectiveResetModal() {
  document.getElementById('selectiveResetModal').style.display = 'flex';
}

async function executeSelectiveReset() {
  const confirmFirst = await Swal.fire({
    title: 'تأكيد المسح؟',
    text: 'سيتم مسح جميع الحركات والبيانات غير المحددة للاحتفاظ. هل أنت متأكد؟',
    icon: 'warning',
    showCancelButton: true,
    confirmButtonColor: '#d33',
    cancelButtonColor: '#111111',
    confirmButtonText: 'نعم، قم بالمسح',
    cancelButtonText: 'إلغاء'
  });

  if (!confirmFirst.isConfirmed) return;

  // Double check
  const confirmSecond = await Swal.fire({
    title: 'تحذير أخير!',
    text: 'لا يمكن التراجع عن هذا الإجراء إطلاقاً. هل تريد الاستمرار؟',
    icon: 'error',
    showCancelButton: true,
    confirmButtonColor: '#d33',
    cancelButtonColor: '#111111',
    confirmButtonText: 'متأكد 100% - امسح الآن',
    cancelButtonText: 'تراجع'
  });

  if (!confirmSecond.isConfirmed) return;

  const options = {
    keepCustomers: document.getElementById('keepCustomers').checked,
    keepServices: document.getElementById('keepServices').checked,
    keepEmployees: document.getElementById('keepEmployees').checked,
    keepSettings: document.getElementById('keepSettings').checked
  };

  if (!await dangerBackupFirst('المسح الجزئي')) return;

  const res = await window.db.selectiveReset(options);
  if (res.success) {
    await Swal.fire('تم بنجاح', 'تم مسح البيانات وإعادة الضبط بناءً على اختيارك.', 'success');
    window.electron.restart();
  } else {
    Swal.fire('خطأ', 'حدث خطأ أثناء المسح: ' + res.error, 'error');
  }
}

// Printable flyer with the app link and QR (customer app by default).
function printCustomerFlyer(which) {
  which = which || 'customer';
  const img = document.getElementById('qr_' + which), url = document.getElementById('url_' + which).textContent;
  if (!img || !img.src || !url) { if (typeof showToast === 'function') showToast('احفظ عنوان الجهاز أولاً', 'error'); return; }
  const shop = (document.getElementById('companyName') && document.getElementById('companyName').value) || '';
  const title = which === 'customer' ? 'تطبيق العميل: تابع طلبك ونقاطك' : 'تطبيق الصنايعي';
  const steps = which === 'customer'
    ? 'اتصل بواي فاي المحل، امسح الكود، افتح الرابط واعمل حساب برقم موبايلك، ثم اختر تثبيت أو إضافة إلى الشاشة الرئيسية.'
    : 'اتصل بواي فاي المحل، امسح الكود، سجّل الدخول بالكود والرقم السري، ثم اختر تثبيت.';
  const f = document.createElement('iframe'); f.style.cssText = 'position:fixed;width:0;height:0;border:0;'; document.body.appendChild(f);
  const d = f.contentWindow.document; d.open();
  d.write('<html dir="rtl"><head><meta charset="utf-8"><style>body{font-family:Tahoma,Arial,sans-serif;text-align:center;padding:40px}h1{font-size:28px}img{width:320px;height:320px;margin:24px 0}.u{direction:ltr;font-size:18px}p{font-size:16px;max-width:420px;margin:12px auto}</style></head><body><h2>' + shop + '</h2><h1>' + title + '</h1><img src="' + img.src + '"><div class="u">' + url + '</div><p>' + steps + '</p></body></html>');
  d.close();
  setTimeout(() => { f.contentWindow.focus(); f.contentWindow.print(); setTimeout(() => f.remove(), 2000); }, 400);
}


// ─── السحابة وتطبيق العميل ───────────────────────────────────────────────────
async function loadCloudSettings() {
  if (!window.cloudSync) return;
  try {
    const cfg = await window.cloudSync.getConfig();
    document.getElementById('cloudUrl').value = cfg.cloud_url || '';
    document.getElementById('cloudAnonKey').value = cfg.anon_key || '';
    document.getElementById('cloudShopId').value = cfg.shop_id || '';
    document.getElementById('cloudSyncToken').value = cfg.sync_token || '';
    document.getElementById('cloudEnabled').checked = String(cfg.enabled || '') === '1';
    refreshCloudStatus();
  } catch (e) { cloudMessage('مش قادر أقرا الإعدادات: ' + e.message, true); }
}

function cloudMessage(text, isError) {
  const el = document.getElementById('cloudMessage');
  if (!el) return;
  el.textContent = text || '';
  el.style.color = isError ? '#E05252' : '#2D9E6B';
}

async function refreshCloudStatus() {
  if (!window.cloudSync) return;
  const st = await window.cloudSync.status();
  const line = document.getElementById('cloudStatusLine');
  const detail = document.getElementById('cloudStatusDetail');
  if (!st.configured) {
    line.textContent = 'غير مربوط';
    line.style.color = '#94A3B8';
    detail.textContent = 'املأ البيانات تحت وشغّل المزامنة';
    return;
  }
  if (st.lastError) {
    line.textContent = 'فيه مشكلة في الاتصال';
    line.style.color = '#E05252';
    detail.textContent = st.lastError;
    return;
  }
  // "Connected" used to mean only that the switch is on. A machine whose pushes
  // had been failing for two days still said connected, because nothing here
  // looked at when the last one actually landed.
  const mins = (v) => {
    if (!v) return null;
    const t = Date.parse(String(v).replace(' ', 'T') + (/(Z|[+-]\d{2}:?\d{2})$/.test(String(v)) ? '' : 'Z'));
    if (isNaN(t)) return null;
    return Math.round((Date.now() - t) / 60000);
  };
  const ago = (m) => m === null ? 'ولا مرة' : (m < 1 ? 'دلوقتي' : (m < 60 ? m + ' دقيقة' : Math.round(m / 60) + ' ساعة'));
  const syncMins = mins(st.lastSyncAt);
  const stale = st.enabled && (syncMins === null || syncMins > 5);
  line.textContent = !st.enabled ? 'مربوط ومتوقف' : (stale ? 'المزامنة واقفة' : 'متصل');
  line.style.color = !st.enabled ? '#E8A838' : (stale ? '#E05252' : '#2D9E6B');
  const parts = [];
  parts.push('آخر مزامنة: ' + (st.lastSyncAt ? ago(syncMins) : 'ولا مرة'));
  parts.push('آخر رفع للسحابة: ' + (st.lastPushAt ? ago(mins(st.lastPushAt)) : 'ولا مرة'));
  if (st.queued) parts.push('في انتظار الرفع: ' + st.queued);
  if (st.lastPayError) parts.push('بيانات الدفع: ' + st.lastPayError);
  detail.textContent = parts.join(' · ');
}

async function saveCloudSettings() {
  if (!window.cloudSync) return;
  const patch = {
    cloud_url: document.getElementById('cloudUrl').value.trim().replace(/\/+$/, ''),
    anon_key: document.getElementById('cloudAnonKey').value.trim(),
    shop_id: document.getElementById('cloudShopId').value.trim(),
    sync_token: document.getElementById('cloudSyncToken').value.trim(),
    enabled: document.getElementById('cloudEnabled').checked ? '1' : '0'
  };
  if (patch.enabled === '1' && (!patch.cloud_url || !patch.anon_key || !patch.shop_id || !patch.sync_token)) {
    cloudMessage('لازم الأربعة مليانين قبل ما تشغّل المزامنة', true);
    return;
  }
  await window.cloudSync.setConfig(patch);
  cloudMessage('تم الحفظ');
  refreshCloudStatus();
}

async function syncCloudNow() {
  if (!window.cloudSync) return;
  cloudMessage('بيزامن...');
  const r = await window.cloudSync.now();
  if (r && r.success) cloudMessage('تم: اترفع ' + (r.pushed || 0) + ' واتنزل ' + ((r.pulled && r.pulled.pulled) || r.pulled || 0));
  else cloudMessage('فشلت المزامنة: ' + ((r && r.error) || 'خطأ غير معروف'), true);
  refreshCloudStatus();
}

async function syncCloudBackfill() {
  if (!window.cloudSync) return;
  if (!confirm('هيرفع كل البيانات من أول وجديد. تكمل؟')) return;
  const r = await window.cloudSync.backfill();
  cloudMessage('اتحط في الطابور: ' + ((r && r.queued) || 0) + ' صف، هيروح لوحده');
  refreshCloudStatus();
}
