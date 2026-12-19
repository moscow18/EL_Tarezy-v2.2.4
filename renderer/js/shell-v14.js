// V14 app shell for inner pages: right icon rail + top pill nav. Existing page content is moved, not rewritten.
(function () {
  const page = (location.pathname.split('/').pop() || '').replace('.html', '');
  const map = { 'pos-invoice': ['pos', 'pos'], 'returns': ['pos', 'pos'], 'customers': ['customers', 'customers'], 'whatsapp-chat': ['chat', 'chat'], 'app-chat': ['appchat', 'appchat'],
    'reports': ['reports', 'reports'], 'daily-report': ['reports', 'reports'], 'finance': ['fin', null], 'services': ['svc', null], 'hr': ['hr', null], 'settings': ['set', null],
    'returns': ['returns', 'returns'] };
  const act = map[page] || [null, null];
  const ic = {
    home: '<path d="M3 11l9-8 9 8v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/>',
    pos: '<circle cx="9" cy="20" r="1.5"/><circle cx="18" cy="20" r="1.5"/><path d="M2 3h3l2.5 12h11l2-8H6"/>',
    customers: '<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8"/>',
    fin: '<path d="M21 8l-9-5-9 5v8l9 5 9-5z"/><path d="M3 8l9 5 9-5M12 13v8"/>',
    svc: '<path d="M20.6 13.4l-7.2 7.2a2 2 0 0 1-2.8 0L2 12V2h10l8.6 8.6a2 2 0 0 1 0 2.8z"/><circle cx="7" cy="7" r="1"/>',
    chat: '<path d="M21 11.5a8.4 8.4 0 0 1-12.4 7.4L3 21l2-5.4A8.4 8.4 0 1 1 21 11.5z"/>',
    appchat: '<path d="M21 15a2 2 0 0 1-2 2H8l-5 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/><path d="M8 9h8M8 13h5"/>',
    hr: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
    reports: '<path d="M18 20V10M12 20V4M6 20v-6"/>',
    set: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1L7 17M17 7l2.1-2.1"/>',
    returns: '<path d="M9 14l-4-4 4-4"/><path d="M5 10h10a4 4 0 0 1 0 8h-2"/>'
  };
  const rail = [['home', 'الرئيسية', 'main-dashboard.html'], ['pos', 'نقطة البيع', 'pos-invoice.html'], ['returns', 'المرتجعات', 'returns.html', 'returns'], ['customers', 'العملاء', 'customers.html'], ['fin', 'الحسابات', 'finance.html', 'fin'],
    ['svc', 'الخدمات والأصناف', 'services.html', 'fin'], ['chat', 'المحادثات', 'whatsapp-chat.html'],
    ['appchat', 'شات العملاء', 'app-chat.html'], ['hr', 'شئون الموظفين', 'hr.html', 'hr'], ['reports', 'التقارير', 'reports.html']];
  const pills = [['الرئيسية', 'main-dashboard.html', null], ['نقطة البيع', 'pos-invoice.html', 'pos'], ['المرتجعات', 'returns.html', 'returns'], ['العملاء', 'customers.html', 'customers'], ['الطلبات', 'pos-invoice.html', null], ['المحادثات', 'whatsapp-chat.html', 'chat'], ['شات العملاء', 'app-chat.html', 'appchat'], ['التقارير', 'reports.html', 'reports']];
  const css = `
  html,body{height:100%;margin:0;overflow:hidden}
  #v14-rail{position:fixed;top:0;right:0;bottom:0;width:76px;background:#fff;border-left:1px solid #ececec;display:flex;flex-direction:column;align-items:center;padding:16px 0;gap:6px;z-index:900;direction:rtl}
  #v14-rail .lg{width:44px;height:44px;border-radius:14px;background:#111;color:#fff;display:flex;align-items:center;justify-content:center;font-size:22px;font-weight:800;margin-bottom:14px}
  #v14-rail .ri{width:46px;height:46px;border-radius:14px;display:flex;align-items:center;justify-content:center;color:#8a8a8a;cursor:pointer}
  #v14-rail .ri:hover{background:#f3f3f3;color:#111}#v14-rail .ri.on{background:#111;color:#fff}
  #v14-rail svg{width:22px;height:22px;stroke:currentColor;fill:none;stroke-width:1.8}
  #v14-rail .sp{flex:1}
  #v14-top{position:fixed;top:0;right:76px;left:0;height:64px;display:flex;align-items:center;gap:14px;padding:0 24px;background:#f6f6f6;z-index:900;direction:rtl;font-family:inherit}
  #v14-top .pills{display:flex;gap:4px;background:#fff;border:1px solid #ececec;border-radius:999px;padding:4px}
  #v14-top .pill{border:0;background:none;font-family:inherit;font-size:14px;font-weight:700;color:#555;padding:8px 20px;border-radius:999px;cursor:pointer}
  #v14-top .pill.on{background:#111;color:#fff}#v14-top .pill:hover:not(.on){background:#f3f3f3}
  #v14-top .sp{flex:1}
  #v14-top .chip{display:flex;align-items:center;gap:10px;background:#fff;border:1px solid #ececec;border-radius:999px;padding:4px 14px 4px 6px;cursor:pointer}
  #v14-top .chip i{width:30px;height:30px;border-radius:50%;background:#111;color:#fff;display:flex;align-items:center;justify-content:center;font-style:normal;font-weight:800;font-size:13px}
  #v14-top .chip b{font-size:13px}
  #v14-content{position:fixed;top:64px;right:76px;left:0;bottom:0;overflow:hidden;z-index:950}
  @media print{#v14-rail,#v14-top{display:none!important}#v14-content{position:static!important;overflow:visible!important}html,body{overflow:visible!important;height:auto!important}}
  #v14-content>.v14-root{height:100%!important;max-height:100%!important;width:100%!important}
  #v14-content .app-header{background:transparent!important;border-bottom:0!important}`;
  function build() {
    if (document.getElementById('v14-rail')) return;
    document.body.classList.add('v14-' + page);
    const st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);
    const role = sessionStorage.getItem('elTarzy_role');
    const nm = sessionStorage.getItem('elTarzy_employeeName') || sessionStorage.getItem('elTarzy_username') || 'المستخدم';
    const r = document.createElement('div'); r.id = 'v14-rail';
    r.innerHTML = '<div class="lg">ت</div>' + rail.map(x => `<div class="ri${(x[0] === act[0] || (x[0]==='home'&&false)) ? ' on' : ''}${x[3] && role === 'cashier' ? ' admin-only' : ''}" title="${x[1]}" data-go="${x[2]}"><svg viewBox="0 0 24 24">${ic[x[0]]}</svg></div>`).join('') +
      `<div class="sp"></div><div class="ri${act[0] === 'set' ? ' on' : ''}" title="الإعدادات" data-go="settings.html"><svg viewBox="0 0 24 24">${ic.set}</svg></div>`;
    const t = document.createElement('div'); t.id = 'v14-top';
    t.innerHTML = `<div class="chip" data-go="main-dashboard.html" title="الرئيسية"><i>${nm.trim().charAt(0)}</i><b>${nm}</b></div><div class="sp"></div>` + '<div class="pills">' + pills.map(p => `<button class="pill${p[2] && p[2] === act[1] ? ' on' : ''}" data-go="${p[1]}">${p[0]}</button>`).join('') + '</div>';
    const c = document.createElement('div'); c.id = 'v14-content';
    const isFloating = (n) => n.id === 'receiptPrint' || /modal-overlay|toast-container/i.test(n.className || '');
    const kids = Array.from(document.body.children).filter(n => n.tagName !== 'SCRIPT' && n.tagName !== 'LINK' && n.tagName !== 'STYLE' && !isFloating(n));
    // #receiptPrint, modals, and toasts stay direct children of body so print
    // rules never hide #receiptPrint and #v14-content never clips modals.
    const roots = kids.filter(n => !/modal|overlay|toast|swal/i.test(n.className + n.id) && getComputedStyle(n).position !== 'fixed');
    kids.forEach(n => c.appendChild(n));
    if (roots[0]) roots[0].classList.add('v14-root');
    document.body.prepend(c); document.body.prepend(t); document.body.prepend(r);
    document.querySelectorAll('[data-go]').forEach(e => e.addEventListener('click', () => { if (typeof navigate === 'function') navigate(e.dataset.go); else location.href = e.dataset.go; }));
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', build); else build();
})();
