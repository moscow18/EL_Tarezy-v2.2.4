'use strict';

// كشف حساب العميل: بيقرا من الليدجر (فواتير + مدفوعات + مرتجعات + رصيد افتتاحي)
// والرصيد بيتحسب من الحركات، مش من رقم مخزّن.

let stCustomers = [];
let stPicked = null;
let stIndex = [];

const money = (n) => (Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const normPhone = (v) => String(v || '')
  .replace(/[\u0660-\u0669]/g, (ch) => String(ch.charCodeAt(0) - 0x0660))
  .replace(/[\u06F0-\u06F9]/g, (ch) => String(ch.charCodeAt(0) - 0x06F0))
  .replace(/\D/g, '');

function todayStr() {
  const d = new Date();
  return d.toISOString().slice(0, 10);
}

async function loadCustomers() {
  const r = await window.db.query('SELECT id, name, phone, COALESCE(current_balance,0) AS current_balance FROM customers ORDER BY name', []);
  if (r && r.success && Array.isArray(r.data)) {
    stCustomers = r.data;
    stIndex = stCustomers.map((c) => ({ c, name: String(c.name || '').toLowerCase(), p: normPhone(c.phone) }));
  }
}

function renderResults(q) {
  const box = document.getElementById('stResults');
  const raw = String(q || '').trim().toLowerCase();
  if (!raw) { box.hidden = true; box.innerHTML = ''; return; }
  const nq = normPhone(q);
  const hits = stIndex.filter((r) => r.name.includes(raw) || (nq.length >= 3 && r.p.includes(nq))).slice(0, 8);
  if (!hits.length) { box.innerHTML = '<div class="pos2-cust-none">مفيش عميل بالاسم ده</div>'; box.hidden = false; return; }
  box.innerHTML = hits.map((r) => '<div class="pos2-cust-row" data-id="' + r.c.id + '"><b>' + esc(r.c.name) + '</b><span>' + esc(r.c.phone || '') + '</span></div>').join('');
  box.hidden = false;
  box.querySelectorAll('.pos2-cust-row').forEach((el) => {
    el.addEventListener('mousedown', () => pick(Number(el.dataset.id)));
  });
}

function pick(id) {
  const c = stCustomers.find((x) => x.id === id);
  if (!c) return;
  stPicked = c;
  document.getElementById('stCustomer').value = c.name + (c.phone ? ' - ' + c.phone : '');
  document.getElementById('stResults').hidden = true;
  loadStatement();
}

function showAll() {
  document.getElementById('stFrom').value = '';
  document.getElementById('stTo').value = '';
  loadStatement();
}

function renderSummary(sum) {
  const bal = Number(sum.balance) || 0;
  const balColor = bal > 0 ? 'var(--danger)' : bal < 0 ? 'var(--success)' : 'var(--text-muted)';
  const balLabel = bal > 0 ? 'عليه' : bal < 0 ? 'ليه' : 'مظبوط';
  document.getElementById('stSummary').innerHTML = `
    <div class="st-kpi"><span>الرصيد الحالي</span><b style="color:${balColor}">${money(Math.abs(bal))} <small style="font-size:11px">${balLabel}</small></b></div>
    <div class="st-kpi"><span>إجمالي الفواتير</span><b>${money(sum.totalInvoiced)}</b></div>
    <div class="st-kpi"><span>عدد الفواتير</span><b>${sum.invoices}</b></div>
    <div class="st-kpi"><span>آخر فاتورة</span><b style="font-size:14px">${esc(sum.lastInvoiceDate || '—')}</b></div>`;
}

async function loadStatement() {
  if (!stPicked) return;
  const from = document.getElementById('stFrom').value || null;
  const to = document.getElementById('stTo').value || null;
  const t0 = performance.now();
  const [led, sum] = await Promise.all([
    window.db.crmLedger(stPicked.id, from, to),
    window.db.crmSummary(stPicked.id)
  ]);
  const ms = Math.round(performance.now() - t0);
  if (!led || !led.success) { document.getElementById('stBody').innerHTML = '<tr><td colspan="7">تعذر تحميل الكشف</td></tr>'; return; }
  renderSummary(sum.success ? sum.data : { balance: led.data.balance, invoices: 0, totalInvoiced: 0, lastInvoiceDate: null });

  const rows = led.data.lines || [];
  const body = document.getElementById('stBody');
  if (!rows.length) {
    body.innerHTML = '<tr><td colspan="7" style="text-align:center; color:var(--text-muted); padding:24px;">مفيش حركات في الفترة دي</td></tr>';
    document.getElementById('stFoot').innerHTML = '';
    return;
  }
  body.innerHTML = rows.map((r) => `
    <tr>
      <td dir="ltr" style="text-align:right;">${esc(r.entry_date || '')}</td>
      <td>${esc(r.label || '')}</td>
      <td dir="ltr" style="text-align:right;">${esc(r.ref_no || '')}</td>
      <td>${esc(r.kind === 'invoice' ? 'فاتورة' : r.kind === 'collection' ? 'تحصيل' : r.kind === 'payment' ? 'دفعة' : r.kind === 'return' ? 'مرتجع' : 'افتتاحي')}</td>
      <td class="st-debit">${Number(r.debit) ? money(r.debit) : '—'}</td>
      <td class="st-credit">${Number(r.credit) ? money(r.credit) : '—'}</td>
      <td class="${r.balance > 0 ? 'st-balance-pos' : r.balance < 0 ? 'st-balance-neg' : ''}">${money(r.balance)}</td>
    </tr>`).join('');
  document.getElementById('stFoot').innerHTML = `
    <tr>
      <td colspan="4">الإجماليات (${rows.length} حركة · ${ms} ms)</td>
      <td class="st-debit">${money(led.data.totalDebit)}</td>
      <td class="st-credit">${money(led.data.totalCredit)}</td>
      <td>${money(led.data.balance)}</td>
    </tr>`;
}

document.addEventListener('DOMContentLoaded', async () => {
  document.getElementById('stTo').value = todayStr();
  const y = new Date(); y.setMonth(0, 1);
  document.getElementById('stFrom').value = y.toISOString().slice(0, 10);
  await loadCustomers();
  const input = document.getElementById('stCustomer');
  input.addEventListener('input', () => { stPicked = null; renderResults(input.value); });
  input.addEventListener('blur', () => setTimeout(() => { document.getElementById('stResults').hidden = true; }, 180));
  // لو الصفحة اتفتحت من زر في صفحة العملاء
  const pre = Number(new URLSearchParams(location.search).get('customer') || 0);
  if (pre) pick(pre);
  try { window.__sk14Ready && window.__sk14Ready(); } catch (e) {}
});
