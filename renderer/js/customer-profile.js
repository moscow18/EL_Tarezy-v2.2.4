'use strict';

// ملف العميل: بياناته + فواتيره + مدفوعاته + كل حركاته.
// الأرقام كلها من الليدجر (فواتير/مدفوعات/مرتجعات/رصيد افتتاحي)، والعمود
// المخزّن current_balance كاش بيتظبط بعد أي تعديل على الرصيد الافتتاحي.

let cpId = 0;
let cpCustomer = null;
let cpSummary = null;
let cpLines = [];
let cpInvoices = [];
let cpAll = [];
let cpIndex = [];

const money = (n) => (Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const normPhone = (v) => String(v || '')
  .replace(/[\u0660-\u0669]/g, (ch) => String(ch.charCodeAt(0) - 0x0660))
  .replace(/[\u06F0-\u06F9]/g, (ch) => String(ch.charCodeAt(0) - 0x06F0))
  .replace(/\D/g, '');

const KIND_LABEL = { invoice: 'فاتورة', payment: 'دفعة مع الفاتورة', collection: 'تحصيل مديونية', return: 'مرتجع', opening: 'رصيد افتتاحي' };
const kindLabel = (k) => KIND_LABEL[k] || k || '';

function balLabel(bal) {
  if (bal > 0.005) return { text: 'عليه', color: 'var(--danger)' };
  if (bal < -0.005) return { text: 'ليه', color: 'var(--success)' };
  return { text: 'مظبوط', color: 'var(--text-muted)' };
}

async function loadIndex() {
  const r = await window.db.query('SELECT id, name, phone FROM customers ORDER BY name', []);
  if (r && r.success && Array.isArray(r.data)) {
    cpAll = r.data;
    cpIndex = cpAll.map((c) => ({ c, name: String(c.name || '').toLowerCase(), p: normPhone(c.phone) }));
  }
}

function renderResults(q) {
  const box = document.getElementById('cpResults');
  const raw = String(q || '').trim().toLowerCase();
  if (!raw) { box.hidden = true; box.innerHTML = ''; return; }
  const nq = normPhone(q);
  const hits = cpIndex.filter((r) => r.name.includes(raw) || (nq.length >= 3 && r.p.includes(nq))).slice(0, 8);
  if (!hits.length) { box.innerHTML = '<div class="pos2-cust-none">مفيش عميل بالاسم ده</div>'; box.hidden = false; return; }
  box.innerHTML = hits.map((r) => '<div class="pos2-cust-row" data-id="' + r.c.id + '"><b>' + esc(r.c.name) + '</b><span>' + esc(r.c.phone || '') + '</span></div>').join('');
  box.hidden = false;
  box.querySelectorAll('.pos2-cust-row').forEach((el) => {
    el.addEventListener('mousedown', () => pick(Number(el.dataset.id)));
  });
}

function pick(id) {
  const c = cpAll.find((x) => x.id === id);
  document.getElementById('cpResults').hidden = true;
  if (c) document.getElementById('cpSearch').value = c.name + (c.phone ? ' - ' + c.phone : '');
  loadProfile(id);
}

function openStatement() {
  if (!cpId) return;
  window.electron.navigate('customer-statement.html?customer=' + cpId);
}

// ─── تحميل ───────────────────────────────────────────────────────────────────
async function loadProfile(id) {
  cpId = Number(id) || 0;
  if (!cpId) return;
  const t0 = performance.now();
  const [cust, sum, led, inv] = await Promise.all([
    window.db.query('SELECT * FROM customers WHERE id = ?', [cpId]),
    window.db.crmSummary(cpId),
    window.db.crmLedger(cpId, null, null),
    window.db.query('SELECT id, invoice_number, invoice_date, net_total, amount_paid, remaining, status, payment_method, is_returned FROM invoices WHERE customer_id = ? ORDER BY date(invoice_date) DESC, id DESC LIMIT 300', [cpId])
  ]);
  const ms = Math.round(performance.now() - t0);
  if (!cust || !cust.success || !cust.data || !cust.data.length) {
    Swal.fire({ icon: 'error', title: 'العميل مش موجود', confirmButtonColor: '#111111' });
    return;
  }
  cpCustomer = cust.data[0];
  cpSummary = sum && sum.success ? sum.data : { balance: 0, invoices: 0, totalInvoiced: 0, openRemaining: 0, lastInvoiceDate: null, firstInvoiceDate: null };
  cpLines = led && led.success ? (led.data.lines || []) : [];
  cpInvoices = inv && inv.success && Array.isArray(inv.data) ? inv.data : [];
  renderIdentity();
  renderKpis();
  renderInfo(ms);
  renderLastMoves();
  renderInvoices();
  renderPayments();
  renderMoves(led && led.success ? led.data : null);
  document.getElementById('cpIdentity').hidden = false;
  document.getElementById('cpTabs').hidden = false;
  document.getElementById('cpBtnStatement').disabled = false;
  document.getElementById('cpBtnEdit').disabled = false;
}

function renderIdentity() {
  const c = cpCustomer;
  const bal = Number(cpSummary.balance) || 0;
  const bl = balLabel(bal);
  document.getElementById('cpName').textContent = c.name || '—';
  document.getElementById('cpPhone').textContent = c.phone || '—';
  document.getElementById('cpAddress').textContent = c.address || '—';
  document.getElementById('cpOpening').textContent = money(c.opening_balance);
  const el = document.getElementById('cpBalance');
  el.textContent = money(Math.abs(bal)) + ' ' + bl.text;
  el.style.color = bl.color;
}

function renderKpis() {
  const s = cpSummary;
  const open = Number(s.openRemaining) || 0;
  document.getElementById('cpKpis').innerHTML = `
    <div class="cp-kpi"><span>إجمالي الفواتير</span><b>${money(s.totalInvoiced)}</b></div>
    <div class="cp-kpi"><span>عدد الفواتير</span><b>${s.invoices}</b></div>
    <div class="cp-kpi"><span>باقي على الفواتير</span><b style="color:${open > 0 ? 'var(--danger)' : 'var(--text)'}">${money(open)}</b></div>
    <div class="cp-kpi"><span>آخر فاتورة</span><b style="font-size:14px">${esc(s.lastInvoiceDate || '—')}</b></div>
    <div class="cp-kpi"><span>أول تعامل</span><b style="font-size:14px">${esc(s.firstInvoiceDate || '—')}</b></div>`;
}

function renderInfo(ms) {
  const c = cpCustomer;
  document.getElementById('cpInfo').innerHTML = `
    <div><span>كود العميل</span><b dir="ltr">#${c.id}</b></div>
    <div><span>الاسم</span><b>${esc(c.name || '—')}</b></div>
    <div><span>التليفون</span><b dir="ltr">${esc(c.phone || '—')}</b></div>
    <div><span>العنوان</span><b>${esc(c.address || '—')}</b></div>
    <div><span>الرصيد الافتتاحي</span><b>${money(c.opening_balance)}</b></div>
    <div><span>الرصيد من الحركات</span><b>${money(cpSummary.balance)}</b></div>
    <div><span>الرصيد المخزّن (كاش)</span><b>${money(c.current_balance)}</b></div>
    <div><span>عدد الحركات</span><b>${cpLines.length} · تحميل ${ms} ms</b></div>`;
}

function moveRows(lines) {
  return lines.map((r) => `
    <tr>
      <td dir="ltr" style="text-align:right;">${esc(r.entry_date || '')}</td>
      <td>${esc(kindLabel(r.kind))}</td>
      <td dir="ltr" style="text-align:right;">${esc(r.ref_no || '')}</td>
      <td class="cp-debit">${Number(r.debit) ? money(r.debit) : '—'}</td>
      <td class="cp-credit">${Number(r.credit) ? money(r.credit) : '—'}</td>
      <td>${money(r.balance)}</td>
    </tr>`).join('');
}

function renderLastMoves() {
  const body = document.getElementById('cpLastMoves');
  const last = cpLines.slice(-6).reverse();
  body.innerHTML = last.length ? moveRows(last) : '<tr><td colspan="6" class="cp-empty">مفيش حركات لسه</td></tr>';
}

function renderInvoices() {
  const body = document.getElementById('cpInvoices');
  if (!cpInvoices.length) {
    body.innerHTML = '<tr><td colspan="7" class="cp-empty">مفيش فواتير للعميل ده</td></tr>';
    document.getElementById('cpInvFoot').innerHTML = '';
    return;
  }
  body.innerHTML = cpInvoices.map((v) => `
    <tr class="clk" data-inv="${v.id}">
      <td dir="ltr" style="text-align:right; font-weight:700;">${esc(v.invoice_number || '')}</td>
      <td dir="ltr" style="text-align:right;">${esc(v.invoice_date || '')}</td>
      <td>${money(v.net_total)}</td>
      <td class="cp-credit">${money(v.amount_paid)}</td>
      <td class="${Number(v.remaining) > 0 ? 'cp-debit' : ''}">${money(v.remaining)}</td>
      <td>${esc(v.status || '—')}${Number(v.is_returned) ? ' · مرتجع' : ''}</td>
      <td>${esc(v.payment_method || '—')}</td>
    </tr>`).join('');
  body.querySelectorAll('tr.clk').forEach((tr) => tr.addEventListener('click', () => toggleItems(tr)));
  const tot = cpInvoices.reduce((a, v) => ({ net: a.net + (Number(v.net_total) || 0), paid: a.paid + (Number(v.amount_paid) || 0), rem: a.rem + (Number(v.remaining) || 0) }), { net: 0, paid: 0, rem: 0 });
  document.getElementById('cpInvFoot').innerHTML = `
    <tr><td colspan="2">الإجماليات (${cpInvoices.length} فاتورة)</td><td>${money(tot.net)}</td><td class="cp-credit">${money(tot.paid)}</td><td class="cp-debit">${money(tot.rem)}</td><td colspan="2"></td></tr>`;
}

async function toggleItems(tr) {
  const next = tr.nextElementSibling;
  if (next && next.classList.contains('cp-items')) { next.remove(); return; }
  const id = Number(tr.dataset.inv);
  const r = await window.db.query('SELECT service_name, quantity, sell_price, total FROM invoice_items WHERE invoice_id = ? ORDER BY id', [id]);
  const items = r && r.success && Array.isArray(r.data) ? r.data : [];
  const row = document.createElement('tr');
  row.className = 'cp-items';
  row.innerHTML = '<td colspan="7">' + (items.length
    ? items.map((it) => `${esc(it.service_name || '—')} × ${it.quantity} — ${money(it.total)}`).join(' &nbsp;·&nbsp; ')
    : 'مفيش خدمات مسجلة على الفاتورة') + '</td>';
  tr.after(row);
}

function renderPayments() {
  const credits = cpLines.filter((r) => Number(r.credit) > 0);
  const body = document.getElementById('cpPayments');
  if (!credits.length) {
    body.innerHTML = '<tr><td colspan="4" class="cp-empty">مفيش مدفوعات</td></tr>';
    document.getElementById('cpPayFoot').innerHTML = '';
    return;
  }
  body.innerHTML = credits.map((r) => `
    <tr>
      <td dir="ltr" style="text-align:right;">${esc(r.entry_date || '')}</td>
      <td>${esc(kindLabel(r.kind))}</td>
      <td dir="ltr" style="text-align:right;">${esc(r.ref_no || '')}</td>
      <td class="cp-credit">${money(r.credit)}</td>
    </tr>`).join('');
  const total = credits.reduce((s, r) => s + (Number(r.credit) || 0), 0);
  document.getElementById('cpPayFoot').innerHTML = `<tr><td colspan="3">إجمالي اللي اتدفع (${credits.length} حركة)</td><td class="cp-credit">${money(total)}</td></tr>`;
}

function renderMoves(data) {
  const body = document.getElementById('cpMoves');
  if (!cpLines.length) {
    body.innerHTML = '<tr><td colspan="6" class="cp-empty">مفيش حركات</td></tr>';
    document.getElementById('cpMovesFoot').innerHTML = '';
    return;
  }
  body.innerHTML = moveRows(cpLines);
  document.getElementById('cpMovesFoot').innerHTML = data ? `
    <tr>
      <td colspan="3">الإجماليات (${cpLines.length} حركة)</td>
      <td class="cp-debit">${money(data.totalDebit)}</td>
      <td class="cp-credit">${money(data.totalCredit)}</td>
      <td>${money(data.balance)}</td>
    </tr>` : '';
}

// ─── تعديل ───────────────────────────────────────────────────────────────────
function openEdit() {
  if (!cpCustomer) return;
  document.getElementById('edName').value = cpCustomer.name || '';
  document.getElementById('edPhone').value = cpCustomer.phone || '';
  document.getElementById('edAddress').value = cpCustomer.address || '';
  document.getElementById('edOpening').value = Number(cpCustomer.opening_balance) || 0;
  document.getElementById('cpEditModal').classList.add('open');
}
function closeEdit() { document.getElementById('cpEditModal').classList.remove('open'); }

async function saveEdit() {
  const name = document.getElementById('edName').value.trim();
  const phone = document.getElementById('edPhone').value.trim();
  const address = document.getElementById('edAddress').value.trim();
  const opening = Number(document.getElementById('edOpening').value) || 0;
  if (!name) { Swal.fire({ icon: 'warning', title: 'اكتب اسم العميل', confirmButtonColor: '#111111' }); return; }
  const openingChanged = Math.abs(opening - (Number(cpCustomer.opening_balance) || 0)) >= 0.005;
  const upd = await window.db.run('UPDATE customers SET name = ?, phone = ?, address = ?, opening_balance = ? WHERE id = ?', [name, phone, address, opening, cpId]);
  if (!upd || !upd.success) { Swal.fire({ icon: 'error', title: 'تعذر الحفظ', text: (upd && upd.error) || '', confirmButtonColor: '#111111' }); return; }
  // الرصيد الافتتاحي حركة في الليدجر، فالكاش بيتظبط بعده
  if (openingChanged && window.db.crmRefresh) {
    const rf = await window.db.crmRefresh(cpId);
    if (!rf || !rf.success) { Swal.fire({ icon: 'warning', title: 'اتحفظ، بس الرصيد المخزّن محتاج إصلاح', text: (rf && rf.error) || '', confirmButtonColor: '#111111' }); }
  }
  closeEdit();
  await loadIndex();
  await loadProfile(cpId);
}

// ─── تشغيل ───────────────────────────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', async () => {
  document.querySelectorAll('.cp-tab').forEach((b) => {
    b.addEventListener('click', () => {
      document.querySelectorAll('.cp-tab').forEach((x) => x.classList.toggle('on', x === b));
      document.querySelectorAll('.cp-panel').forEach((p) => p.classList.toggle('on', p.id === 'panel-' + b.dataset.tab));
    });
  });
  await loadIndex();
  const input = document.getElementById('cpSearch');
  input.addEventListener('input', () => renderResults(input.value));
  input.addEventListener('blur', () => setTimeout(() => { document.getElementById('cpResults').hidden = true; }, 180));
  const pre = Number(new URLSearchParams(location.search).get('customer') || 0);
  if (pre) pick(pre);
  try { window.__sk14Ready && window.__sk14Ready(); } catch (e) {}
});
