/* ============================================================
   Theme: light / dark, applied before first paint.
   The shop asked for both modes, and for the settings screen to stop
   carrying a dead "light mode" icon. The choice is remembered per
   machine (localStorage), so it survives restarts without a DB write.
   ============================================================ */
(function () {
  var KEY = 'elTarzy_theme';
  var root = document.documentElement;

  function read() {
    try { return localStorage.getItem(KEY) || 'light'; } catch (e) { return 'light'; }
  }
  function apply(mode) {
    root.setAttribute('data-theme', mode === 'dark' ? 'dark' : 'light');
    root.style.colorScheme = mode === 'dark' ? 'dark' : 'light';
    try { localStorage.setItem(KEY, mode); } catch (e) {}
    document.querySelectorAll('[data-theme-icon]').forEach(function (el) {
      el.setAttribute('data-theme-icon', mode === 'dark' ? 'sun' : 'moon');
    });
    window.dispatchEvent(new CustomEvent('eltheme', { detail: { mode: mode } }));
  }

  apply(read());

  window.ElTheme = {
    get: function () { return root.getAttribute('data-theme') || 'light'; },
    set: apply,
    toggle: function () { apply(this.get() === 'dark' ? 'light' : 'dark'); }
  };
})();
