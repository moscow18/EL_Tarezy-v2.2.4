// V14 home: greeting, hero, weekly chart, latest invoices, drill-downs. Reads only; behaviors stay in main-dashboard.js.
const hfmt = n => Number(n || 0).toLocaleString('en-US');
const hq = async (sql, p) => { const r = await window.db.query(sql, p || []); return r && r.success ? (r.data || []) : []; };
const hqo = async (sql, p) => { const r = await window.db.queryOne(sql, p || []); return r && r.success ? r.data : null; };

function showHome() { document.getElementById('drillView').classList.remove('on'); document.getElementById('homeView').style.display = ''; }
function greet() {
  const h = new Date().getHours(); const w = h < 12 ? 'صباح الخير' : (h < 18 ? 'مساء الخير' : 'مساء النور');
  const n = (document.getElementById('currentUserName') || {}).textContent || '';
  document.getElementById('greetLine').textContent = `${w} يا ${n.split(' ')[0]}`;
}
function dayStr(offset) { const d = new Date(); d.setDate(d.getDate() + offset); return getLocalISODate(d); }

async function loadHomeV14() {
  // One refresh at a time: the timer below can fire while a slow read is still
  // running, and two runs would fight over the same elements.
  if (window.__homeBusy) return;
  window.__homeBusy = true;
  try { await loadHomeV14Once(); } finally { window.__homeBusy = false; }
}
async function loadHomeV14Once() {
  greet();
  // hero: vs yesterday + target (target = average of last 7 days, or setting daily_sales_target)
  const t = await hqo(`SELECT COALESCE(SUM(net_total),0) s FROM invoices WHERE invoice_date=? AND is_returned=0`, [dayStr(0)]);
  const y = await hqo(`SELECT COALESCE(SUM(net_total),0) s FROM invoices WHERE invoice_date=? AND is_returned=0`, [dayStr(-1)]);
  const today = t ? t.s : 0, yest = y ? y.s : 0;
  const vs = document.getElementById('heroVs');
  if (yest > 0) { const p = Math.round((today - yest) / yest * 100); vs.textContent = `${p >= 0 ? '+' : ''}${p}% عن أمس`; } else vs.textContent = 'لا توجد مبيعات أمس للمقارنة';
  let target = 0;
  try { const s = await window.db.getSettings(); if (s && s.success && s.data && Number(s.data.daily_sales_target) > 0) target = Number(s.data.daily_sales_target); } catch (e) {}
  if (!target) { const a = await hqo(`SELECT COALESCE(AVG(d),0) a FROM (SELECT SUM(net_total) d FROM invoices WHERE invoice_date>=? AND invoice_date<? AND is_returned=0 GROUP BY invoice_date)`, [dayStr(-7), dayStr(0)]); target = a ? Math.round(a.a) : 0; }
  const pct = target > 0 ? Math.min(100, Math.round(today / target * 100)) : 0;
  document.getElementById('heroBar').style.width = pct + '%';
  document.getElementById('heroTarget').textContent = target > 0 ? `${pct}% من هدف اليوم (${hfmt(target)} جنيه)` : 'لم يتحدد هدف يومي بعد';

  // weekly chart: last 8 days
  const rows = await hq(`SELECT invoice_date d, COALESCE(SUM(net_total),0) s FROM invoices WHERE invoice_date>=? AND is_returned=0 GROUP BY invoice_date`, [dayStr(-7)]);
  const map = {}; rows.forEach(r => map[r.d] = r.s);
  const pts = []; for (let i = -7; i <= 0; i++) pts.push({ d: dayStr(i), v: map[dayStr(i)] || 0 });
  const mx = Math.max(1, ...pts.map(p => p.v)), W = 400, H = 170, px = 18, top = 14, bot = 28;
  const X = i => px + i * (W - 2 * px) / 7, Y = v => top + (H - top - bot) * (1 - v / mx);
  const line = pts.map((p, i) => `${i ? 'L' : 'M'}${X(i).toFixed(1)},${Y(p.v).toFixed(1)}`).join(' ');
  const names = ['أحد', 'اثنين', 'ثلاثاء', 'أربعاء', 'خميس', 'جمعة', 'سبت'];
  const grid = [0, .5, 1].map(f => `<line x1="${px}" x2="${W - px}" y1="${Y(mx * f)}" y2="${Y(mx * f)}" stroke="#f0f0f0"/>`).join('');
  const lbl = pts.map((p, i) => `<text x="${X(i)}" y="${H - 8}" text-anchor="middle" font-size="10" fill="#8a8a8a" font-family="Cairo,sans-serif">${names[new Date(p.d + 'T12:00:00').getDay()]}</text>`).join('');
  const dots = pts.map((p, i) => i === 7 ? `<circle cx="${X(i)}" cy="${Y(p.v)}" r="4.5" fill="#f26b3a"/>` : '').join('');
  document.getElementById('weekChart').innerHTML = `${grid}<path d="${line}" fill="none" stroke="#f26b3a" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>${dots}${lbl}`;

  // latest invoices
  const inv = await hq(`SELECT i.id, i.invoice_number n, i.net_total t, i.status st, i.is_held h, c.name cn FROM invoices i LEFT JOIN customers c ON c.id=i.customer_id WHERE i.is_returned=0 ORDER BY i.id DESC LIMIT 4`);
  const box = document.getElementById('latestInvoices');
  box.innerHTML = inv.length ? inv.map(r => `<div class="inv-row" onclick="navigate('pos-invoice.html')"><div class="n"><b>${hesc(r.cn || 'عميل نقدي')}</b><span>#${hesc(r.n || r.id)}</span></div><div class="st">${hesc(r.h ? 'معلّقة' : (r.st || ''))}</div><div class="am">${hfmt(r.t)} ج</div></div>`).join('') : '<div style="color:#8a8a8a;padding:14px 0">لا توجد فواتير بعد</div>';
}
function hesc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

// ---- drill-downs ----
let drillKind = null;
const DR = {
  cash: { title: 'صافي الدرج', tt: 'الخزينة' }, vodafone: { title: 'فودافون كاش', tt: 'فودافون كاش' }, instapay: { title: 'إنستا باي', tt: 'إنستا باي' },
  advances: { title: 'السلف' }, expenses: { title: 'مصروفات اليوم' }
};
function openDrill(k) {
  drillKind = k; const d = DR[k];
  document.getElementById('homeView').style.display = 'none'; document.getElementById('drillView').classList.add('on');
  document.getElementById('drillTitle').textContent = d.title;
  document.getElementById('fFrom').value = dayStr(-30); document.getElementById('fTo').value = dayStr(0);
  document.getElementById('fTypeWrap').style.display = d.tt ? '' : 'none';
  document.getElementById('drillBalWrap').style.display = d.tt ? '' : 'none';
  loadDrill();
}
async function loadDrill() {
  const k = drillKind, d = DR[k], f = document.getElementById('fFrom').value, t = document.getElementById('fTo').value, ty = document.getElementById('fType').value;
  const head = document.getElementById('mvHead'), body = document.getElementById('mvBody'), tot = document.getElementById('mvTot');
  if (d.tt) {
    const bal = await window.db.getTreasuryBalance(d.tt); document.getElementById('drillBal').textContent = ' ' + hfmt(bal && bal.success ? bal.data : 0) + ' ج';
    // running balance computed from all rows up to the end of the filter, shown for the filtered window
    const all = await hq(`SELECT * FROM treasury WHERE treasury_type=? AND date<=? ORDER BY date, time, id`, [d.tt, t]);
    let run = 0; const withRun = all.map(r => { run += r.type === 'إيراد' ? r.amount : -r.amount; return { ...r, run }; });
    const rows = withRun.filter(r => r.date >= f && (!ty || r.type === ty)).reverse();
    head.innerHTML = '<tr><th>التاريخ</th><th>البيان</th><th>وارد</th><th>صادر</th><th>الرصيد</th></tr>';
    body.innerHTML = rows.map(r => `<tr><td>${hesc(r.date)} ${hesc((r.time || '').slice(0, 5))}</td><td>${hesc(r.description)}</td><td>${r.type === 'إيراد' ? hfmt(r.amount) : ''}</td><td>${r.type !== 'إيراد' ? hfmt(r.amount) : ''}</td><td>${hfmt(r.run)}</td></tr>`).join('') || '<tr><td colspan="5" style="color:#8a8a8a">لا توجد حركات</td></tr>';
    const inc = rows.filter(r => r.type === 'إيراد').reduce((a, r) => a + r.amount, 0), out = rows.filter(r => r.type !== 'إيراد').reduce((a, r) => a + r.amount, 0);
    tot.innerHTML = `<div><span>إجمالي الوارد</span>${hfmt(inc)}</div><div><span>إجمالي الصادر</span>${hfmt(out)}</div><div><span>الصافي</span>${hfmt(inc - out)}</div>`;
  } else if (k === 'advances') {
    const rows = await hq(`SELECT a.date, a.amount, a.notes, e.name FROM advances a LEFT JOIN employees e ON e.id=a.employee_id WHERE a.date>=? AND a.date<=? ORDER BY a.date DESC, a.id DESC`, [f, t]);
    head.innerHTML = '<tr><th>التاريخ</th><th>الموظف</th><th>ملاحظات</th><th>المبلغ</th></tr>';
    body.innerHTML = rows.map(r => `<tr><td>${hesc(r.date)}</td><td>${hesc(r.name)}</td><td>${hesc(r.notes)}</td><td>${hfmt(r.amount)}</td></tr>`).join('') || '<tr><td colspan="4" style="color:#8a8a8a">لا توجد سلف</td></tr>';
    tot.innerHTML = `<div><span>إجمالي الفترة</span>${hfmt(rows.reduce((a, r) => a + r.amount, 0))}</div>`;
  } else {
    const rows = await hq(`SELECT date, time, type_name, description, amount, payment_source FROM expenses WHERE date>=? AND date<=? ORDER BY date DESC, id DESC`, [f, t]);
    head.innerHTML = '<tr><th>التاريخ</th><th>النوع</th><th>البيان</th><th>المصدر</th><th>المبلغ</th></tr>';
    body.innerHTML = rows.map(r => `<tr><td>${hesc(r.date)}</td><td>${hesc(r.type_name)}</td><td>${hesc(r.description)}</td><td>${hesc(r.payment_source)}</td><td>${hfmt(r.amount)}</td></tr>`).join('') || '<tr><td colspan="5" style="color:#8a8a8a">لا توجد مصروفات</td></tr>';
    tot.innerHTML = `<div><span>إجمالي الفترة</span>${hfmt(rows.reduce((a, r) => a + r.amount, 0))}</div>`;
  }
}
window.addEventListener('DOMContentLoaded', () => {
  setTimeout(loadHomeV14, 400);
  refreshAppChatBadge();
  setInterval(refreshAppChatBadge, 15000);
  // These numbers used to be read once, 400ms after the page opened, and never
  // again: a new invoice, a scan or a price change did not move the hero, the
  // chart or the latest invoices until the whole window was reloaded. Re-read on
  // a slow beat, and at once when the cloud sync says something changed. Six
  // queries cost about 5ms on a shop with a year of history.
  setInterval(() => { if (!document.hidden) loadHomeV14(); }, 30000);
  try {
    if (window.cloudSync && typeof window.cloudSync.onChange === 'function') {
      window.cloudSync.onChange(() => { if (!document.hidden) loadHomeV14(); });
    }
  } catch (e) {}
  if (window.db && typeof window.db.onAppChatMessage === 'function') {
    window.db.onAppChatMessage(() => refreshAppChatBadge());
  }
});

async function refreshAppChatBadge() {
  try {
    if (!window.db || !window.db.appChatUnreadTotal) return;
    const r = await window.db.appChatUnreadTotal();
    const dot = document.getElementById('sidebarAppChatBadge');
    if (dot) dot.style.display = (r && r.success && r.data > 0) ? 'block' : 'none';
  } catch (e) {}
}

async function openWorkerAppQrDash() {
  try {
    const [urlRes, qrRes] = await Promise.all([
      window.db.appUrl(),
      window.db.appQr('worker')
    ]);
    const workerUrl = (urlRes && urlRes.success ? urlRes.data : 'http://localhost:3737') + '/worker.html';
    const qrSrc = (qrRes && qrRes.success && qrRes.data) ? qrRes.data : '';
    Swal.fire({
      title: 'تطبيق الصنايعي للموبايل',
      html: `
        <div style="text-align:center;direction:rtl;">
          ${qrSrc ? `<img src="${qrSrc}" style="width:190px;height:190px;border:1px solid #ececec;border-radius:14px;padding:8px;background:#fff;margin:6px auto 10px;display:block;">` : ''}
          <div style="font-size:12px;color:#555;margin-bottom:8px;">افتح الرابط من موبايل الصنايعي على نفس شبكة الواي فاي:</div>
          <div dir="ltr" style="background:#f6f6f6;border:1px solid #ececec;border-radius:10px;padding:8px 12px;font-family:monospace;font-size:13px;font-weight:700;user-select:all;margin-bottom:12px;">${workerUrl}</div>
          <div style="font-size:11.5px;color:#8a8a8a;margin-bottom:12px;">لتفعيل كود ورقم سري لكل خياط: افتح <b>شئون الموظفين</b> ← اضغط <b>تفعيل تطبيق الصنايعي</b></div>
          <div style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap;">
            <button type="button" class="btn btn-sm btn-primary" onclick="navigator.clipboard&&navigator.clipboard.writeText('${workerUrl}');showToast('تم نسخ الرابط','success');">نسخ الرابط</button>
            <button type="button" class="btn btn-sm btn-outline" onclick="Swal.close();navigate('hr.html');">أكواد الصنايعية (شئون الموظفين)</button>
            <button type="button" class="btn btn-sm btn-outline" onclick="Swal.close();navigate('settings.html');">إعدادات الشبكة</button>
          </div>
        </div>
      `,
      showConfirmButton: false,
      showCloseButton: true
    });
  } catch (e) {
    if (typeof showToast === 'function') showToast('تعذر فتح رابط تطبيق الصنايعي', 'error');
  }
}
