// Skeleton loading screen (flat, gray shimmer, no color). Shown over the page until it has rendered.
(function () {
  if (window.__sk14) return; window.__sk14 = 1;
  // The app is paper now, not the old grey: a grey skeleton over a cream page
  // read as a white flash. These are the identity paper tones spelled out,
  // because identity.css arrives later than this file on most screens.
  var dark = document.documentElement.getAttribute('data-theme') === 'dark';
  var paper = dark ? '#0E0D0C' : '#F4F0E8';
  var card  = dark ? '#171614' : '#FFFFFF';
  var line  = dark ? '#211F1B' : '#EFE9DE';
  var shim  = dark ? '#211F1B' : '#EFE9DE';
  var css = '.sk14{position:fixed;inset:0;z-index:2147483000;background:' + paper + ';display:flex;direction:rtl;transition:opacity .22s}' +
    '.sk14.out{opacity:0;pointer-events:none}' +
    '.sk14 .sb{width:230px;background:' + card + ';border-inline-start:1px solid ' + line + ';padding:22px 16px;display:flex;flex-direction:column;gap:14px}' +
    '.sk14 .mn{flex:1;padding:26px 30px;display:flex;flex-direction:column;gap:16px;overflow:hidden}' +
    '.sk14 .row{display:flex;gap:16px}.sk14 .row>*{flex:1}' +
    '.sk14 i{display:block;border-radius:12px;background:linear-gradient(90deg,' + shim + ' 25%,' + card + ' 45%,' + shim + ' 65%);background-size:300% 100%;animation:sk14 1.3s linear infinite}' +
    '@keyframes sk14{0%{background-position:100% 0}100%{background-position:0 0}}' +
    '@media (prefers-reduced-motion:reduce){.sk14 i{animation:none}}' +
    '@media (max-width:760px){.sk14 .sb{display:none}.sk14 .mn{padding:16px}}';
  var st = document.createElement('style'); st.textContent = css;
  var el = document.createElement('div'); el.className = 'sk14'; el.setAttribute('aria-hidden', 'true');
  var nav = ''; for (var n = 0; n < 8; n++) nav += '<i style="height:36px"></i>';
  var bar = '<i style="height:34px;width:220px"></i>';
  var cards = '<div class="row"><i style="height:92px"></i><i style="height:92px"></i><i style="height:92px"></i></div>';
  var rows = ''; for (var r = 0; r < 6; r++) rows += '<i style="height:46px"></i>';
  el.innerHTML = '<div class="sb"><i style="height:40px;width:120px"></i>' + nav + '</div><div class="mn">' + bar + cards + '<i style="height:220px"></i>' + rows + '</div>';
  var t0 = Date.now(), done = false, held = false, cap = null;
  function mount() { (document.head || document.documentElement).appendChild(st); document.documentElement.appendChild(el); }
  function hide() {
    if (done) return; done = true;
    var wait = Math.max(0, 260 - (Date.now() - t0));
    setTimeout(function () { el.classList.add('out'); setTimeout(function () { el.remove(); }, 260); }, wait);
  }
  // A page whose numbers arrive after `load` (every screen here reads the
  // database first) calls __sk14Hold() at once and __sk14Ready() when its data
  // is on screen. Without this the skeleton vanished at load and he watched an
  // empty page until the numbers came, which read as the window going blank.
  window.__sk14Ready = hide;
  window.__sk14Hold = function () {
    held = true;
    clearTimeout(cap);
    cap = setTimeout(hide, 5000); // never cover a page that never reports
  };
  mount();
  window.addEventListener('load', function () { setTimeout(function () { if (!held) hide(); }, 120); });
  setTimeout(hide, 6000); // never block the page
})();
