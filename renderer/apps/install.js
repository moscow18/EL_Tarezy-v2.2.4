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
  if ('serviceWorker' in navigator) addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
})();
