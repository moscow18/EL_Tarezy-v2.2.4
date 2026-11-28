// Install button: Android/Chrome shows the native prompt; iOS shows the manual hint.
(function () {
  if (matchMedia('(display-mode: standalone)').matches || navigator.standalone) return;
  let deferred = null;
  const bar = document.createElement('div');
  bar.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:50;background:#111;color:#fff;padding:10px 14px;display:none;align-items:center;justify-content:space-between;gap:10px;font-size:14px;direction:rtl';
  bar.innerHTML = '<span id="ibmsg">ثبّت التطبيق على موبايلك</span><span><button id="ibgo" style="width:auto;margin:0;padding:8px 14px;background:#fff;color:#111">تثبيت</button> <button id="ibx" style="width:auto;margin:0;padding:8px 10px;background:none;color:#aaa">✕</button></span>';
  document.addEventListener('DOMContentLoaded', () => document.body.appendChild(bar));
  const hidden = () => localStorage.ibhide === '1';
  addEventListener('beforeinstallprompt', e => { e.preventDefault(); deferred = e; if (!hidden()) bar.style.display = 'flex'; });
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent);
  setTimeout(() => { if (!hidden() && !deferred) { bar.style.display = 'flex'; bar.querySelector('#ibmsg').textContent = ios ? 'للتثبيت: اضغط زر المشاركة ثم "إضافة إلى الشاشة الرئيسية"' : 'للتثبيت: من قائمة المتصفح اختر "إضافة إلى الشاشة الرئيسية"'; if (ios || !deferred) bar.querySelector('#ibgo').style.display = 'none'; } }, 1500);
  document.addEventListener('click', async e => {
    if (e.target.id === 'ibgo' && deferred) { deferred.prompt(); await deferred.userChoice; deferred = null; bar.style.display = 'none'; }
    if (e.target.id === 'ibx') { localStorage.ibhide = '1'; bar.style.display = 'none'; }
  });
  if ('serviceWorker' in navigator) addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
})();
