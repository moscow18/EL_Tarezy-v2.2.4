'use strict';

// V14 app shell for inner pages: right icon rail + top pill nav. Existing page
// content is moved, not rewritten.
//
// The shell is also where a page decides whether this user may see it at all.
// The list below is the same capability list the main process enforces, so a
// page hidden here and a call refused there are the same rule.
(function () {
  const page = (location.pathname.split('/').pop() || '').replace('.html', '');
  const map = {
    'pos-invoice': ['pos', 'pos'], 'returns': ['returns', 'returns'], 'customers': ['customers', 'customers'],
    'whatsapp-chat': ['chat', 'chat'], 'app-chat': ['appchat', 'appchat'], 'reports': ['reports', 'reports'],
    'daily-report': ['reports', 'reports'], 'finance': ['fin', null], 'services': ['svc', null], 'hr': ['hr', null],
    'settings': ['set', null], 'audit': ['audit', null], 'mywork': ['mywork', null],
    'ask': ['ask', null]
  };
  const act = map[page] || [null, null];

  // page → the capability it needs
  const PAGE_CAP = {
    'pos-invoice': 'pos.use', 'returns': 'invoice.return', 'customers': 'customers.view',
    'whatsapp-chat': 'chat.view', 'app-chat': 'appchat.view', 'reports': 'reports.view',
    'daily-report': 'reports.view', 'finance': 'finance.view', 'services': 'services.view',
    'hr': 'hr.view', 'settings': 'settings.view', 'audit': 'audit.view', 'mywork': 'mywork.view',
    'ask': 'reports.view'
  };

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
    set: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 0 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 0 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 0 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 0 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
    returns: '<path d="M9 14l-4-4 4-4"/><path d="M5 10h10a4 4 0 0 1 0 8h-2"/>',
    audit: '<path d="M9 3h6a2 2 0 0 1 2 2v0h1a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h1v0a2 2 0 0 1 2-2z"/><path d="M8 12h8M8 16h5"/>',
    import: '<path d="M12 3v12"/><path d="M7 10l5 5 5-5"/><path d="M4 21h16"/>',
    mywork: '<path d="M4 6h16v14H4z"/><path d="M8 6V4h8v2M8 11h8M8 15h5"/>',
    ask: '<path d="M21 15a2 2 0 0 1-2 2H8l-5 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/><path d="M9.7 8.4a2.4 2.4 0 1 1 3.3 2.3c-.6.2-.9.7-.9 1.3"/><circle cx="12" cy="15.2" r=".7"/>'
  };

  // [icon, title, target, pill key, capability]
  const rail = [
    ['home', 'الرئيسية', 'main-dashboard.html', null, null],
    ['pos', 'نقطة البيع', 'pos-invoice.html', 'pos', 'pos.use'],
    ['returns', 'المرتجعات', 'returns.html', 'returns', 'invoice.return'],
    ['mywork', 'شغلي', 'mywork.html', null, 'mywork.view'],
    ['customers', 'العملاء', 'customers.html', 'customers', 'customers.view'],
    ['fin', 'الحسابات', 'finance.html', 'fin', 'finance.view'],
    ['svc', 'الخدمات والأصناف', 'services.html', 'fin', 'services.view'],
    ['chat', 'المحادثات', 'whatsapp-chat.html', 'chat', 'chat.view'],
    ['appchat', 'شات العملاء', 'app-chat.html', 'appchat', 'appchat.view'],
    ['hr', 'شئون الموظفين', 'hr.html', 'hr', 'hr.view'],
    ['reports', 'التقارير', 'reports.html', 'reports', 'reports.view'],
    ['ask', 'اسأل نظامك', 'ask.html', null, 'reports.view'],
    ['audit', 'سجل العمليات', 'audit.html', null, 'audit.view'],
    ['import', 'استيراد العملاء', 'import.html', null, 'import.run']
  ];
  const pills = [
    ['الرئيسية', 'main-dashboard.html', null, null],
    ['نقطة البيع', 'pos-invoice.html', 'pos', 'pos.use'],
    ['المرتجعات', 'returns.html', 'returns', 'invoice.return'],
    ['العملاء', 'customers.html', 'customers', 'customers.view'],
    ['الطلبات', 'pos-invoice.html', null, 'pos.use'],
    ['المحادثات', 'whatsapp-chat.html', 'chat', 'chat.view'],
    ['شات العملاء', 'app-chat.html', 'appchat', 'appchat.view'],
    ['التقارير', 'reports.html', 'reports', 'reports.view']
  ];

  const css = `
  @import url('../styles/identity.css');
  html,body{height:100%;margin:0;overflow:hidden}
  #v14-rail{position:fixed;top:0;right:0;bottom:0;width:84px;background:var(--surface);border-left:1px solid var(--line);display:flex;flex-direction:column;align-items:center;padding:16px 0;gap:6px;z-index:900;direction:rtl}
  #v14-rail .lg .brand-mark{width:24px;height:24px;background:var(--ink-fill-text)}
  #v14-rail .lg{width:62px;height:62px;border-radius:13px;background:transparent;display:flex;align-items:center;justify-content:center;margin-bottom:14px;overflow:hidden}
  #v14-rail .ri{width:40px;height:38px;border-radius:12px;display:flex;align-items:center;justify-content:center;color:var(--ink-2);cursor:pointer}
  #v14-rail .ri:hover{background:var(--surface-2);color:var(--ink)}#v14-rail .ri.on{background:var(--ink-fill);color:var(--ink-fill-text)}
  #v14-rail svg{width:20px;height:20px;stroke:currentColor;fill:none;stroke-width:1.6;stroke-linecap:round;stroke-linejoin:round}
  #v14-rail .sp{flex:1}
  #v14-top{position:fixed;top:0;right:84px;left:0;height:64px;display:flex;align-items:center;gap:12px;padding:0 26px;background:var(--paper);z-index:900;direction:rtl;font-family:inherit}
  #v14-top .pills{display:flex;gap:2px;background:var(--surface);border:1px solid var(--line);border-radius:999px;padding:4px}
  #v14-top .pill{border:0;background:none;font-family:var(--f-body);font-size:var(--fs-sm);font-weight:500;color:var(--ink-2);padding:8px 18px;border-radius:999px;cursor:pointer}
  #v14-top .pill.on{background:var(--ink-fill);color:var(--ink-fill-text)}#v14-top .pill:hover:not(.on){background:var(--surface-2)}
  #v14-top .sp{flex:1}
  #v14-top .chip{display:flex;align-items:center;flex-wrap:nowrap;gap:10px;background:var(--surface);border:1px solid var(--line);border-radius:999px;padding:4px 14px 4px 6px;cursor:pointer}
  #v14-top .chip i{width:30px;height:30px;border-radius:50%;background:var(--ink-fill);color:var(--ink-fill-text);font-family:var(--f-display);display:flex;align-items:center;justify-content:center;font-style:normal;font-weight:800;font-size:13px}
  #v14-top .chip b{font-size:13px;font-weight:500}
  #v14-top .chip small{font-size:11px;color:var(--ink-3);font-weight:400;white-space:nowrap}
  #v14-content{position:fixed;top:64px;right:84px;left:0;bottom:0;overflow:hidden;z-index:950}
  @media print{#v14-rail,#v14-top{display:none!important}#v14-content{position:static!important;overflow:visible!important}html,body{overflow:visible!important;height:auto!important}}
  #v14-content>.v14-root{height:100%!important;max-height:100%!important;width:100%!important}
  #v14-content .app-header{background:transparent!important;border-bottom:0!important}
  #v14-rail .sep{width:22px;height:1px;background:var(--line);margin:4px 0}`;

  function readPerms() {
    try {
      const raw = sessionStorage.getItem('elTarzy_perms');
      return raw ? JSON.parse(raw) : null;
    } catch (e) { return null; }
  }

  function allowed(perms, cap) {
    if (!cap) return true;
    if (!perms) return true; // session not read yet: the main process still refuses
    return perms.indexOf('*') >= 0 || perms.indexOf(cap) >= 0;
  }

  function build(perms) {
    if (document.getElementById('v14-rail')) return;
    document.body.classList.add('v14-' + page);
    const st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);
    const role = sessionStorage.getItem('elTarzy_role') || '';
    const roleLabel = sessionStorage.getItem('elTarzy_roleLabel') || '';
    const nm = sessionStorage.getItem('elTarzy_employeeName') || sessionStorage.getItem('elTarzy_username') || 'المستخدم';
    const r = document.createElement('div'); r.id = 'v14-rail';
    const railItems = rail.filter(x => allowed(perms, x[4]));
    const showSettings = allowed(perms, 'settings.view');
    r.innerHTML = '<div class="lg" title="الترزي"><span class="brand-lockup" style="--lockup-w:50px"><img class="lk-ink" src="../renderer/assets/el-tarzy-logo.svg" alt="الترزي"><img class="lk-light" src="../renderer/assets/el-tarzy-logo-light.svg" alt=""></span></div>' + railItems.map(x => `<div class="ri${x[0] === act[0] ? ' on' : ''}" title="${x[1]}" data-go="${x[2]}"><svg viewBox="0 0 24 24">${ic[x[0]]}</svg></div>`).join('') +
      `<div class="sp"></div><div class="sep"></div>` +
      `<div class="ri" id="v14Theme" title="الوضع الليلي"></div>` +
      (showSettings ? `<div class="ri${act[0] === 'set' ? ' on' : ''}" title="الإعدادات" data-go="settings.html"><svg viewBox="0 0 24 24">${ic.set}</svg></div>` : '');
    const t = document.createElement('div'); t.id = 'v14-top';
    const pillItems = pills.filter(p => allowed(perms, p[3]));
    t.innerHTML = `<div class="chip" title="الحساب"><i>${nm.trim().charAt(0)}</i><b>${nm}</b></div><div class="sp"></div>` + '<div class="pills">' + pillItems.map(p => `<button class="pill${p[2] && p[2] === act[1] ? ' on' : ''}" data-go="${p[1]}">${p[0]}</button>`).join('') + '</div>';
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

    // Account menu: the chip in the header opens one popup, the same on every page.
    if (!window.ElAccountMenu) {
      const am = document.createElement('script'); am.src = 'js/account-menu.js'; document.head.appendChild(am);
    }
    let chipTries = 0;
    const mountChip = () => {
      const chip = document.querySelector('#v14-top .chip');
      if (chip && window.ElAccountMenu) { window.ElAccountMenu.mount(chip); return; }
      if (chipTries++ < 20) setTimeout(mountChip, 150);
    };
    mountChip();

    // Theme: the same switch as the home screen, on every inner page.
    if (!window.ElTheme) {
      const sc = document.createElement('script'); sc.src = 'js/theme.js'; document.head.appendChild(sc);
    }
    const themeBtn = document.getElementById('v14Theme');
    const paint = () => {
      const dark = (document.documentElement.getAttribute('data-theme') === 'dark');
      themeBtn.innerHTML = '<svg viewBox="0 0 24 24">' + (dark
        ? '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>'
        : '<path d="M21 12.8A8.5 8.5 0 1 1 11.2 3a6.6 6.6 0 0 0 9.8 9.8z"/>') + '</svg>';
      themeBtn.title = dark ? 'الوضع النهاري' : 'الوضع الليلي';
    };
    themeBtn.addEventListener('click', () => {
      if (window.ElTheme) window.ElTheme.toggle();
      else {
        const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
        document.documentElement.setAttribute('data-theme', next);
        try { localStorage.setItem('elTarzy_theme', next); } catch (e) {}
      }
      paint();
    });
    paint();
  }

  function block(message) {
    document.body.innerHTML = `<div style="font-family:inherit;direction:rtl;display:flex;align-items:center;justify-content:center;height:100vh;background:#F0F2F7">
      <div style="background:#fff;border:1px solid #ececec;border-radius:16px;padding:28px 32px;text-align:center;max-width:420px">
        <div style="font-size:17px;font-weight:800;margin-bottom:8px">مش مسموح لك بالصفحة دي</div>
        <div style="font-size:13px;color:#8a8a8a;font-weight:600;margin-bottom:18px">${message || 'الصلاحية دي مش من ضمن دورك في المحل.'}</div>
        <a href="main-dashboard.html" style="display:inline-block;background:#111;color:#fff;border-radius:12px;padding:10px 22px;font-size:13px;font-weight:800;text-decoration:none">رجوع للرئيسية</a>
      </div></div>`;
  }

  function start() {
    let perms = readPerms();
    if (perms) {
      if (!allowed(perms, PAGE_CAP[page])) { block(); return; }
      build(perms);
      return;
    }
    // No permission list in this tab yet (fresh window, or a session from an
    // older build): ask the main process once, then carry on.
    const ask = (window.auth && window.auth.getSession) ? window.auth.getSession() : Promise.resolve(null);
    Promise.resolve(ask).then(res => {
      const d = (res && res.success && res.data) ? res.data : null;
      if (d && d.perms) {
        sessionStorage.setItem('elTarzy_perms', JSON.stringify(d.perms));
        if (d.role) sessionStorage.setItem('elTarzy_role', d.role);
        if (d.roleLabel) sessionStorage.setItem('elTarzy_roleLabel', d.roleLabel);
        perms = d.perms;
        if (!allowed(perms, PAGE_CAP[page])) { block(); return; }
      }
      build(perms);
    }).catch(() => build(null));
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
