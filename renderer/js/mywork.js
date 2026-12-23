'use strict';

// شغلي — the craftsman's own page. He sees the invoices the shop assigned to
// him and nothing else: no prices, no drawer, no shop totals. The main process
// is what keeps it that way; this page only ever asks for his own rows.

let stateFilter = '';

function esc(v) {
  return String(v == null ? '' : v).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

function statusClass(st) {
  const s = String(st || '');
  if (s.indexOf('تحت') >= 0) return 'st work';
  if (s.indexOf('انتظار') >= 0 || s.indexOf('جاهز') >= 0) return 'st ready';
  return 'st';
}

function fmtDate(v) {
  if (!v) return '—';
  const s = String(v).replace('T', ' ');
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ ](\d{2}:\d{2}))?/);
  if (!m) return s;
  return m[3] + '/' + m[2] + '/' + m[1] + (m[4] ? ' ' + m[4] : '');
}

async function loadMyWork() {
  const tbody = document.getElementById('rows');
  const res = await window.mywork.list(stateFilter || null);

  if (!res || !res.success) {
    tbody.innerHTML = `<tr><td colspan="5" class="empty">${esc((res && res.error) || 'تعذر تحميل الشغل')}</td></tr>`;
    return;
  }
  const rows = res.data || [];
  document.getElementById('count').textContent = rows.length ? `${rows.length} فاتورة` : '';
  if (!rows.length) {
    tbody.innerHTML = '<tr><td colspan="5" class="empty">مفيش فواتير مسندة إليك في القسم ده</td></tr>';
    return;
  }
  tbody.innerHTML = rows.map(r => `
    <tr>
      <td class="num">${esc(r.invoice_number)}</td>
      <td><div class="cust">${esc(r.customer_name || '—')}</div><div class="phone">${esc(r.customer_phone || '')}</div></td>
      <td class="items">${esc(r.items || '—')}</td>
      <td>${fmtDate(r.pickup_at || r.invoice_date)}</td>
      <td><span class="${statusClass(r.status)}">${esc(r.status || '—')}</span></td>
    </tr>`).join('');
}

document.addEventListener('DOMContentLoaded', () => {
  document.querySelectorAll('.chip').forEach(c => {
    c.addEventListener('click', () => {
      document.querySelectorAll('.chip').forEach(x => x.classList.remove('on'));
      c.classList.add('on');
      stateFilter = c.dataset.st || '';
      loadMyWork();
    });
  });
  loadMyWork();
});
