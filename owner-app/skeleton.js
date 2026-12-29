// Skeleton placeholders for the phone apps (flat gray shimmer, no color).
(function () {
  var css = '.skw i{display:block;border-radius:14px;margin-bottom:12px;background:linear-gradient(90deg,#ececec 25%,#f6f6f6 45%,#ececec 65%);background-size:300% 100%;animation:skm 1.3s linear infinite}@keyframes skm{0%{background-position:100% 0}100%{background-position:0 0}}@media (prefers-reduced-motion:reduce){.skw i{animation:none}}';
  var st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);
  var HTML = '<div class="skw"><i style="height:26px;width:55%"></i><i style="height:110px"></i><i style="height:64px"></i><i style="height:64px"></i><i style="height:64px"></i></div>';
  function app() { return document.getElementById('app'); }
  function init() { var a = app(); if (a && !a.innerHTML.trim()) a.innerHTML = HTML; }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
  // data loads (GET) show a skeleton if they take more than 250 ms; background polls never do
  var of = window.fetch;
  window.fetch = function (u, o) {
    var p = of.apply(this, arguments);
    var m = ((o && o.method) || 'GET').toUpperCase(), url = String(u && u.url || u);
    if (m !== 'GET' || url.indexOf('/api/') < 0 || /notifications|qrsvg|poll/.test(url)) return p;
    var a = app(), saved = null, timer = setTimeout(function () {
      var ae = document.activeElement;
      if (!a || (ae && /INPUT|TEXTAREA|SELECT/.test(ae.tagName))) return;
      saved = a.innerHTML; a.innerHTML = HTML;
    }, 250);
    function end() { clearTimeout(timer); setTimeout(function () { if (saved !== null && a.querySelector('.skw') && a.children.length === 1) a.innerHTML = saved; }, 50); }
    p.then(end, end);
    return p;
  };
})();
