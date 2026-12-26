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
// dates read day/month/year with a 24-hour time, like the receipt
const dmy = s => { const p = String(s || '').split('-'); return p.length === 3 ? p[2] + '/' + p[1] + '/' + p[0] : (s || ''); };
const hm = s => String(s || '').slice(0, 5);

async function loadHomeV14() {
  greet();
  // hero: vs yesterday + target (target = average of last 7 days, or setting daily_sales_target)
  const t = await hqo(`SELECT COALESCE(SUM(net_total),0) s FROM invoices WHERE invoice_date=? AND is_returned=0`, [dayStr(0)]);
  const y = await hqo(`SELECT COALESCE(SUM(net_total),0) s FROM invoices WHERE invoice_date=? AND is_returned=0`, [dayStr(-1)]);
  const today = t ? t.s : 0, yest = y ? y.s : 0;
  // Yesterday's comparison, as a quiet line under the number. No target bar:
  // there is no target, and an empty bar read as a broken card.
  const vs = document.getElementById('heroVs');
  if (yest > 0) {
    const p = Math.round((today - yest) / yest * 100);
    const arrow = p >= 0 ? '\u25B2' : '\u25BC';
    vs.innerHTML = '<b>' + arrow + '</b> ' + Math.abs(p) + '% عن أمس';
  } else {
    vs.textContent = 'لا توجد مبيعات أمس للمقارنة';
  }

  // weekly chart: last 8 days
  const rows = await hq(`SELECT invoice_date d, COALESCE(SUM(net_total),0) s FROM invoices WHERE invoice_date>=? AND is_returned=0 GROUP BY invoice_date`, [dayStr(-7)]);
  const map = {}; rows.forEach(r => map[r.d] = r.s);
  const pts = []; for (let i = -7; i <= 0; i++) pts.push({ d: dayStr(i), v: map[dayStr(i)] || 0 });
  const mx = Math.max(1, ...pts.map(p => p.v)), W = 900, H = 170, px = 24, top = 14, bot = 28;
  const X = i => px + i * (W - 2 * px) / 7, Y = v => top + (H - top - bot) * (1 - v / mx);
  const line = pts.map((p, i) => `${i ? 'L' : 'M'}${X(i).toFixed(1)},${Y(p.v).toFixed(1)}`).join(' ');
  const names = ['أحد', 'اثنين', 'ثلاثاء', 'أربعاء', 'خميس', 'جمعة', 'سبت'];
  const grid = [0, .5, 1].map(f => `<line x1="${px}" x2="${W - px}" y1="${Y(mx * f)}" y2="${Y(mx * f)}" style="stroke:var(--line-2)"/>`).join('');
  const lbl = pts.map((p, i) => `<text x="${X(i)}" y="${H - 8}" text-anchor="middle" font-size="11" style="fill:var(--ink-3)" font-family="IBM Plex Sans Arabic,sans-serif">${names[new Date(p.d + 'T12:00:00').getDay()]}</text>`).join('');
  const dots = pts.map((p, i) => i === 7 ? `<circle cx="${X(i)}" cy="${Y(p.v)}" r="4" style="fill:var(--accent-live)"/>` : '').join('');
  const area = `${line} L${X(7).toFixed(1)},${Y(0).toFixed(1)} L${X(0).toFixed(1)},${Y(0).toFixed(1)} Z`;
  document.getElementById('weekChart').innerHTML = `${grid}<path d="${area}" style="fill:var(--accent-wash)" opacity=".55"/><path d="${line}" fill="none" style="stroke:var(--accent-live)" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>${dots}${lbl}`;

  // the same 8 days, drawn small inside the day's card: the trend without a second chart
  const spark = document.getElementById('heroSpark');
  if (spark) {
    const sw = 240, sh = 56, smx = Math.max(1, ...pts.map(p => p.v));
    const sx = i => (i * sw) / 7, sy = v => sh - 4 - ((sh - 10) * v) / smx;
    const sp = pts.map((p, i) => `${i ? 'L' : 'M'}${sx(i).toFixed(1)},${sy(p.v).toFixed(1)}`).join(' ');
    spark.innerHTML = `<path d="${sp}" fill="none" style="stroke:var(--hero-spark)" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>` +
      `<circle cx="${sx(7).toFixed(1)}" cy="${sy(pts[7].v).toFixed(1)}" r="2.6" style="fill:var(--accent-live)"/>`;
  }

  // the week's own numbers, so the card says something instead of only drawing
  const weekSum = pts.reduce((a, p) => a + p.v, 0);
  const best = pts.reduce((a, p) => (p.v > a.v ? p : a), pts[0]);
  const setTxt = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
  setTxt('weekTotal', hfmt(weekSum) + ' ج');
  setTxt('weekBest', best && best.v > 0 ? (names[new Date(best.d + 'T12:00:00').getDay()] + ' · ' + hfmt(best.v)) : '—');
  setTxt('weekAvg', hfmt(Math.round(weekSum / 8)) + ' ج');

  // the band under the chart: who is carrying the work, what came back, and the money on hand
  const bandDay = dayStr(0);
  const [tailors, items, rets, cash, voda, insta] = await Promise.all([
    hq(`SELECT e.name, COUNT(*) n, COALESCE(SUM(i.net_total),0) s FROM invoices i
        JOIN employees e ON e.id = i.tailor_id
        WHERE i.invoice_date = ? AND i.is_returned = 0 AND i.tailor_id IS NOT NULL
        GROUP BY i.tailor_id ORDER BY s DESC LIMIT 3`, [bandDay]),
    hq(`SELECT ii.service_name nm, COALESCE(SUM(ii.quantity),0) q FROM invoice_items ii
        JOIN invoices i ON i.id = ii.invoice_id
        WHERE i.invoice_date = ? AND i.is_returned = 0 AND ii.service_name IS NOT NULL AND TRIM(ii.service_name) <> ''
        GROUP BY ii.service_name ORDER BY q DESC LIMIT 3`, [bandDay]),
    hqo(`SELECT COUNT(*) n, COALESCE(SUM(total_returned),0) s FROM returns WHERE return_date = ?`, [bandDay]),
    window.db.getTreasuryBalance('الخزينة'),
    window.db.getTreasuryBalance('فودافون كاش'),
    window.db.getTreasuryBalance('إنستا باي')
  ]);
  const put = (id, html) => { const el = document.getElementById(id); if (el) el.innerHTML = html; };
  const row = (l, v) => `<div class="brow"><span>${hesc(l)}</span><b>${v}</b></div>`;

  put('bandTailors', tailors.length
    ? tailors.map(r => row(r.name, hfmt(r.s) + ' ج · ' + r.n + ' فاتورة')).join('')
    : '<div class="quiet">مفيش فواتير مسندة لخياط النهاردة</div>');

  put('bandItems', items.length
    ? items.map(r => row(r.nm, r.q + ' قطعة')).join('')
    : '<div class="quiet">مفيش أصناف متسجلة النهاردة</div>');

  const rn = rets ? Number(rets.n || 0) : 0, rs = rets ? Number(rets.s || 0) : 0;
  put('bandReturns', rn
    ? row(rn + ' مرتجع', hfmt(rs) + ' ج')
    : '<div class="quiet">مفيش مرتجعات النهاردة</div>');

  const bal = x => (x && x.success ? Number(x.data || 0) : 0);
  put('bandTreasury',
    row('الخزينة', hfmt(bal(cash)) + ' ج') +
    row('فودافون كاش', hfmt(bal(voda)) + ' ج') +
    row('إنستا باي', hfmt(bal(insta)) + ' ج'));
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
  // A money card opens on today: that is what he asked to see when he taps
  // فودافون كاش or the drawer. The two buttons switch to the whole period.
  const span = d.tt ? 0 : 30;
  document.getElementById('fFrom').value = dayStr(-span); document.getElementById('fTo').value = dayStr(0);
  paintRange(span);
  document.getElementById('fTypeWrap').style.display = d.tt ? '' : 'none';
  document.getElementById('drillBalWrap').style.display = d.tt ? '' : 'none';
  loadDrill();
}
function setDrillRange(days) {
  document.getElementById('fFrom').value = dayStr(-days);
  document.getElementById('fTo').value = dayStr(0);
  paintRange(days);
  loadDrill();
}
function paintRange(days) {
  document.querySelectorAll('.range button').forEach(b => b.classList.toggle('on', Number(b.dataset.days) === days));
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
    body.innerHTML = rows.map(r => `<tr><td>${hesc(dmy(r.date))} <span style="color:var(--ink-3)">${hesc(hm(r.time))}</span></td><td>${hesc(r.description)}</td><td>${r.type === 'إيراد' ? hfmt(r.amount) : ''}</td><td>${r.type !== 'إيراد' ? hfmt(r.amount) : ''}</td><td>${hfmt(r.run)}</td></tr>`).join('') || '<tr><td colspan="5" style="color:#8a8a8a">لا توجد حركات</td></tr>';
    const inc = rows.filter(r => r.type === 'إيراد').reduce((a, r) => a + r.amount, 0), out = rows.filter(r => r.type !== 'إيراد').reduce((a, r) => a + r.amount, 0);
    tot.innerHTML = `<div><span>إجمالي الوارد</span>${hfmt(inc)}</div><div><span>إجمالي الصادر</span>${hfmt(out)}</div><div><span>الصافي</span>${hfmt(inc - out)}</div>`;
  } else if (k === 'advances') {
    const rows = await hq(`SELECT a.date, a.amount, a.notes, e.name FROM advances a LEFT JOIN employees e ON e.id=a.employee_id WHERE a.date>=? AND a.date<=? ORDER BY a.date DESC, a.id DESC`, [f, t]);
    head.innerHTML = '<tr><th>التاريخ</th><th>الموظف</th><th>ملاحظات</th><th>المبلغ</th></tr>';
    body.innerHTML = rows.map(r => `<tr><td>${hesc(dmy(r.date))}</td><td>${hesc(r.name)}</td><td>${hesc(r.notes)}</td><td>${hfmt(r.amount)}</td></tr>`).join('') || '<tr><td colspan="4" style="color:#8a8a8a">لا توجد سلف</td></tr>';
    tot.innerHTML = `<div><span>إجمالي الفترة</span>${hfmt(rows.reduce((a, r) => a + r.amount, 0))}</div>`;
  } else {
    const rows = await hq(`SELECT date, time, type_name, description, amount, payment_source FROM expenses WHERE date>=? AND date<=? ORDER BY date DESC, id DESC`, [f, t]);
    head.innerHTML = '<tr><th>التاريخ</th><th>النوع</th><th>البيان</th><th>المصدر</th><th>المبلغ</th></tr>';
    body.innerHTML = rows.map(r => `<tr><td>${hesc(dmy(r.date))}</td><td>${hesc(r.type_name)}</td><td>${hesc(r.description)}</td><td>${hesc(r.payment_source)}</td><td>${hfmt(r.amount)}</td></tr>`).join('') || '<tr><td colspan="5" style="color:#8a8a8a">لا توجد مصروفات</td></tr>';
    tot.innerHTML = `<div><span>إجمالي الفترة</span>${hfmt(rows.reduce((a, r) => a + r.amount, 0))}</div>`;
  }
}
window.addEventListener('DOMContentLoaded', () => {
  setTimeout(loadHomeV14, 400);
  refreshAppChatBadge();
  setInterval(refreshAppChatBadge, 15000);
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
    const [urlRes, qrRes, tunRes] = await Promise.all([
      window.db.appUrl(),
      window.db.appQr('worker'),
      (window.workerTunnel && window.workerTunnel.status) ? window.workerTunnel.status().catch(() => null) : Promise.resolve(null)
    ]);
    const tun = tunRes && tunRes.success ? tunRes.data : null;
    const isCf = !!(tun && tun.status === 'connected' && tun.url);
    const workerUrl = (urlRes && urlRes.success ? urlRes.data : 'http://localhost:3737') + '/worker.html';
    const qrSrc = (qrRes && qrRes.success && qrRes.data) ? qrRes.data : '';
    const statusBanner = isCf
      ? `<div style="background:#ecfdf5;border:1px solid #bbf7d0;color:#166534;border-radius:10px;padding:8px 10px;font-size:12px;font-weight:700;margin-bottom:10px;">🟢 نفق Cloudflare شغال — الصنايعي يقدر يفتح من باقة موبايله بدون واي فاي المحل، ويقف فوراً لما تقفل البرنامج</div>`
      : `<div style="background:#fff7ed;border:1px solid #fed7aa;color:#9a3412;border-radius:10px;padding:8px 10px;font-size:12px;font-weight:700;margin-bottom:10px;">⏳ نفق Cloudflare ${tun && tun.status === 'starting' ? 'جاري تشغيله...' : 'غير متصل حالياً'} — الرابط المعروض محلي مؤقتاً</div>`;
    Swal.fire({
      title: 'تطبيق الصنايعي للموبايل',
      html: `
        <div style="text-align:center;direction:rtl;">
          ${statusBanner}
          ${qrSrc ? `<img src="${qrSrc}" style="width:190px;height:190px;border:1px solid #ececec;border-radius:14px;padding:8px;background:#fff;margin:6px auto 10px;display:block;">` : ''}
          <div style="font-size:12px;color:#555;margin-bottom:6px;">${isCf ? 'رابط تطبيق الصنايعي عبر الإنترنت (Cloudflare HTTPS):' : 'رابط الشبكة المحلية:'}</div>
          <div dir="ltr" style="background:#f6f6f6;border:1px solid #ececec;border-radius:10px;padding:8px 12px;font-family:monospace;font-size:12.5px;font-weight:700;user-select:all;word-break:break-all;margin-bottom:10px;">${workerUrl}</div>
          <div style="font-size:11.5px;color:#8a8a8a;margin-bottom:12px;">لإصدار <b>QR دخول شخصي مقفول على موبايل كل صنايعي</b>: افتح <b>شئون الموظفين</b> ← اضغط <b>QR الدخول</b></div>
          <div style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap;">
            <button type="button" class="btn btn-sm btn-primary" onclick="navigator.clipboard&&navigator.clipboard.writeText('${workerUrl}');showToast('تم نسخ الرابط','success');">نسخ الرابط</button>
            <button type="button" class="btn btn-sm btn-outline" onclick="restartWorkerTunnelFromModal()">إعادة تشغيل النفق</button>
            <button type="button" class="btn btn-sm btn-outline" onclick="Swal.close();navigate('hr.html');">QR وأكواد الصنايعية</button>
            <button type="button" class="btn btn-sm btn-outline" onclick="Swal.close();sessionStorage.setItem('settings_target_section','apps');navigate('settings.html');">إعدادات النفق</button>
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

async function restartWorkerTunnelFromModal() {
  if (!window.workerTunnel || !window.workerTunnel.restart) return;
  showToast('جاري تشغيل نفق Cloudflare لتطبيق الصنايعي...', 'info');
  const r = await window.workerTunnel.restart();
  if (r && r.success && r.data && r.data.status === 'connected') {
    showToast('🟢 نفق Cloudflare جاهز الآن!', 'success');
    Swal.close();
    openWorkerAppQrDash();
  } else {
    showToast('تعذر تشغيل النفق: ' + ((r && (r.error || (r.data && r.data.error))) || 'تأكد من وجود إنترنت'), 'error');
  }
}
