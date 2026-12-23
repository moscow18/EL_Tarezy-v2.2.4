/* ============================================================
   Account menu: one component for every page.
   Clicking the user chip in the header opens a small popup with
   the account, الإعدادات, الموظفين and تسجيل خروج.
   It only reads the session that the page already renders and
   reuses the existing routes: settings.html, hr.html and the
   page's own logout.
   ============================================================ */
(function () {
  function closeAll() {
    document.querySelectorAll('.acct-menu').forEach(function (m) { m.remove(); });
    document.querySelectorAll('[data-acct-open]').forEach(function (c) { c.removeAttribute('data-acct-open'); });
  }

  function doLogout() {
    closeAll();
    if (typeof window.handleLogout === 'function') { window.handleLogout(); return; }
    Promise.resolve(window.auth && window.auth.logout ? window.auth.logout() : null).then(function () {
      try { sessionStorage.clear(); } catch (e) {}
      if (window.electron && window.electron.navigate) window.electron.navigate('login.html');
      else location.href = 'login.html';
    });
  }

  function go(page) {
    closeAll();
    if (typeof window.navigate === 'function') { window.navigate(page); return; }
    location.href = page;
  }

  function build(chip) {
    var nameEl = chip.querySelector('b, .nm');
    var roleEl = chip.querySelector('small, .rl');
    var name = (nameEl && nameEl.textContent.trim()) || 'المستخدم';
    var role = (roleEl && roleEl.textContent.trim()) || '';
    var av = chip.querySelector('i, .av');
    var letter = (av && av.textContent.trim()) || name.charAt(0);

    var menu = document.createElement('div');
    menu.className = 'acct-menu';
    menu.setAttribute('role', 'menu');
    menu.innerHTML =
      '<div class="acct-head">' +
        '<span class="acct-av">' + letter + '</span>' +
        '<span class="acct-who"><b>' + name + '</b>' + (role ? '<small>' + role + '</small>' : '') + '</span>' +
      '</div>' +
      '<div class="acct-sep"></div>' +
      '<button type="button" class="acct-item" data-acct-go="settings.html">الإعدادات</button>' +
      '<button type="button" class="acct-item" data-acct-go="hr.html">الموظفين</button>' +
      '<div class="acct-sep"></div>' +
      '<button type="button" class="acct-item acct-danger" data-acct-logout>تسجيل خروج</button>';

    document.body.appendChild(menu);

    var r = chip.getBoundingClientRect();
    var mw = menu.offsetWidth;
    var left = Math.min(Math.max(8, r.left), window.innerWidth - mw - 8);
    menu.style.top = Math.round(r.bottom + 8) + 'px';
    menu.style.left = Math.round(left) + 'px';

    menu.addEventListener('click', function (e) {
      var b = e.target.closest('button');
      if (!b) return;
      e.preventDefault();
      e.stopPropagation();
      if (b.hasAttribute('data-acct-logout')) doLogout();
      else if (b.dataset.acctGo) go(b.dataset.acctGo);
    });
    chip.setAttribute('data-acct-open', '1');
  }

  function toggle(chip) {
    var open = chip.hasAttribute('data-acct-open');
    closeAll();
    if (!open) build(chip);
  }

  function mount(chip) {
    if (!chip || chip.dataset.acctBound) return;
    chip.dataset.acctBound = '1';
    chip.removeAttribute('onclick');
    chip.setAttribute('title', 'الحساب');
    chip.addEventListener('click', function (e) {
      e.preventDefault();
      e.stopPropagation();
      toggle(chip);
    });
  }

  document.addEventListener('click', function (e) {
    if (!e.target.closest('.acct-menu') && !e.target.closest('[data-acct-open]')) closeAll();
  });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeAll(); });

  window.ElAccountMenu = { mount: mount, close: closeAll };
})();
