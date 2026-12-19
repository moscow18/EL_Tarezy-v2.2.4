// Smart install bar: offers direct APK download if bundled on the shop PC,
// or Android Chrome native PWA install / iOS Add-to-Home-Screen hint.
(function () {
  if (matchMedia('(display-mode: standalone)').matches || navigator.standalone) return;
  let deferred = null;
  let hasApk = false;
  const bar = document.createElement('div');
  bar.style.cssText = 'position:sticky;top:0;z-index:50;background:#111;color:#fff;padding:8px 12px;display:none;align-items:center;justify-content:space-between;gap:8px;font-size:12px;line-height:1.4;direction:rtl';
  bar.innerHTML = '<span id="ibmsg" style="flex:1">ثبّت تطبيق الصنايعي على موبايلك</span><span style="display:flex;gap:4px;align-items:center"><a id="ibapk" href="/app.apk" download="El-Tarzy-Craftsman.apk" style="display:none;padding:6px 11px;border-radius:8px;background:#f26b3a;color:#fff;font-weight:700;text-decoration:none;white-space:nowrap">⬇ تنزيل APK</a><button id="ibgo" style="width:auto;margin:0;padding:6px 11px;border-radius:8px;background:#fff;color:#111;font-size:12px">تثبيت</button><button id="ibx" style="width:auto;margin:0;padding:4px 8px;background:none;color:#aaa;font-size:13px">✕</button></span>';
  document.addEventListener('DOMContentLoaded', () => document.body.prepend(bar));
  const hidden = () => localStorage.ibhide === '1';
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent);

  fetch('/api/app-meta').then(r => r.json()).then(m => {
    if (m && m.hasApk && !ios) {
      hasApk = true;
      const a = bar.querySelector('#ibapk');
      if (a) a.style.display = 'inline-block';
      const msg = bar.querySelector('#ibmsg');
      if (msg) msg.textContent = 'نزّل تطبيق الصنايعي مباشرة على موبايلك';
      if (!hidden()) bar.style.display = 'flex';
    }
  }).catch(() => {});

  addEventListener('beforeinstallprompt', e => {
    e.preventDefault();
    deferred = e;
    if (!hidden()) bar.style.display = 'flex';
  });
  setTimeout(() => {
    if (!hidden() && !deferred && !hasApk) {
      bar.style.display = 'flex';
      bar.querySelector('#ibmsg').textContent = ios
        ? 'تثبيت: زر المشاركة ثم «إضافة للشاشة الرئيسية»'
        : 'تثبيت التطبيق: من قائمة المتصفح (⋮) اختار «إضافة إلى الشاشة الرئيسية»';
      bar.querySelector('#ibgo').style.display = 'none';
    }
  }, 1500);
  document.addEventListener('click', async e => {
    if (e.target.id === 'ibgo' && deferred) {
      deferred.prompt();
      await deferred.userChoice;
      deferred = null;
      bar.style.display = 'none';
    }
    if (e.target.id === 'ibx') {
      localStorage.ibhide = '1';
      bar.style.display = 'none';
    }
  });
  // ── Self-update ──────────────────────────────────────────────────────────
  // The shortcut kept the build it was installed with until he deleted it and
  // added it again. Now the worker is checked on every open and every time the
  // app comes back to the front, and a new build takes over and reloads once.
  const base = (localStorage.getItem('apiBase') || '').replace(/\/+$/, '');
  function reloadOnce() {
    if (window.__appReloading) return;
    window.__appReloading = 1;
    location.reload();
  }
  if ('serviceWorker' in navigator) {
    try { navigator.serviceWorker.addEventListener('controllerchange', reloadOnce); } catch (e) {}
    addEventListener('load', async () => {
      try {
        const reg = await navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' });
        reg.update().catch(() => {});
        document.addEventListener('visibilitychange', () => {
          if (!document.hidden) reg.update().catch(() => {});
        });
      } catch (e) {}
    });
  }
  // If the screen came from an older build (served by the old cache), the page
  // notices the shop is newer and reloads itself once, from the network.
  (function checkBuild() {
    const meta = document.querySelector('meta[name="app-build"]');
    if (!meta) return;
    const mine = (meta.getAttribute('content') || '').trim();
    if (!mine || mine.indexOf('__BUILD__') >= 0) return;
    fetch(base + '/api/app-version', { cache: 'no-store' })
      .then(r => r.json())
      .then(j => {
        if (!j || !j.build || j.build === mine) return;
        if (sessionStorage.getItem('__buildTried') === j.build) return;
        sessionStorage.setItem('__buildTried', j.build);
        location.replace(location.pathname + '?b=' + encodeURIComponent(j.build));
      })
      .catch(() => {});
  })();
})();
