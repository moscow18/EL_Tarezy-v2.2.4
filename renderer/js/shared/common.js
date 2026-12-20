'use strict';

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[c]));
}

/**
 * دالة مشتركة لإظهار التنبيهات المنبثقة
 * @param {string} msg الرسالة
 * @param {string} type نوع التنبيه (success, error, warning, info)
 */
/**
 * تنسيق موعد الاستلام للعرض والطباعة: 07/12/2026 - 05:30 م
 * @param {string} v 'YYYY-MM-DD HH:MM'
 */
function fmtPickup(v) {
  if (!v) return '';
  const m = String(v).match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/);
  if (!m) return v;
  let h = Number(m[4]);
  const ap = h >= 12 ? 'م' : 'ص';
  h = h % 12 || 12;
  return `${m[3]}/${m[2]}/${m[1]} - ${String(h).padStart(2, '0')}:${m[5]} ${ap}`;
}

function showToast(msg, type = 'success') {
  if (typeof Swal !== 'undefined') {
    Swal.fire({
      toast: true,
      position: 'top-end',
      icon: type,
      title: msg,
      showConfirmButton: false,
      timer: 3500,
      timerProgressBar: true
    });
  } else {
    let container = document.getElementById('toastContainer');
    if (!container && document.body) {
      container = document.createElement('div');
      container.id = 'toastContainer';
      container.className = 'toast-container';
      document.body.appendChild(container);
    }
    if (container) {
      const t = document.createElement('div');
      t.className = `toast toast-${type}`;
      t.textContent = msg;
      container.appendChild(t);
      setTimeout(() => { t.style.animation = 'toastOut 0.25s ease forwards'; setTimeout(() => t.remove(), 250); }, 3500);
    } else {
      console.log(`[Toast ${type}] ${msg}`);
    }
  }
}

/**
 * فتح المودال بناء على الـ ID
 * @param {string} id 
 */
function openModal(id) {
  const el = document.getElementById(id);
  if (el) el.classList.add('open');
}

/**
 * إغلاق المودال بناء على الـ ID
 * @param {string} id 
 */
function closeModal(id) {
  const el = document.getElementById(id);
  if (el) el.classList.remove('open');
}

/**
 * الانتقال لصفحة أخرى مع تأثير انتقال ناعم
 * @param {string} page 
 */
function navigate(page) {
  // Fading the page to transparent is what showed an empty window, and on a
  // slow load the desktop behind it. Cover the screen with the app's own
  // background instead; the next page lifts the cover when it has content.
  try {
    if (!document.getElementById('__navCurtain')) {
      const d = document.createElement('div');
      d.id = '__navCurtain';
      d.style.cssText = 'position:fixed;inset:0;z-index:2147483600;background:#F0F2F7';
      document.documentElement.appendChild(d);
    }
  } catch (e) {}
  setTimeout(() => {
    if (window.electron && window.electron.navigate) {
      window.electron.navigate(page);
    } else {
      window.location.href = page;
    }
  }, 40);
}

/**
 * الرجوع للصفحة الرئيسية
 */
function goBack() {
  navigate('main-dashboard.html');
}

// ── live screens ─────────────────────────────────────────────────────────────
// The main process holds ONE socket for the whole shop. A screen that wants to
// stay fresh registers here instead of polling, so three open lists still cost
// the same single connection. This file loads before every page script, so a
// page can register the moment it starts.
(function () {
  if (window.onCloudChange) return;
  var listeners = [];
  window.onCloudChange = function (fn) { if (typeof fn === 'function') listeners.push(fn); };
  window.fireCloudChange = function () { listeners.forEach(function (fn) { try { fn(); } catch (e) {} }); };
  function hook() {
    if (window.cloudSync && typeof window.cloudSync.onChange === 'function') {
      window.cloudSync.onChange(function () { window.fireCloudChange(); });
      return true;
    }
    return false;
  }
  if (!hook()) {
    var tries = 0;
    var t = setInterval(function () { tries++; if (hook() || tries > 40) clearInterval(t); }, 250);
  }
})();

// ── the message sound, chosen by the shop ───────────────────────────────────
// One setting for the whole system: the chat, the dashboard and anything else
// that plays a message sound go through playWhatsAppChime, and it plays
// whatever was picked here.
var MESSAGE_SOUND_KEY = 'eltarzy.messageSound';
var MESSAGE_SOUNDS = [
  { id: 'chime', name: 'نغمة (الافتراضي)' },
  { id: 'pop', name: 'طرقة قصيرة' },
  { id: 'bell', name: 'جرس' },
  { id: 'off', name: 'صامت' }
];
function messageSoundId() {
  try { return localStorage.getItem(MESSAGE_SOUND_KEY) || 'chime'; } catch (e) { return 'chime'; }
}
function setMessageSound(id) {
  try { localStorage.setItem(MESSAGE_SOUND_KEY, id); } catch (e) {}
}
function messageSoundName() {
  var id = messageSoundId();
  var hit = MESSAGE_SOUNDS.filter(function (x) { return x.id === id; })[0];
  return hit ? hit.name : MESSAGE_SOUNDS[0].name;
}
function playMessageSound() {
  var id = messageSoundId();
  if (id === 'off') return;
  var AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx) return;
  try {
    var ctx = new AudioCtx();
    if (ctx.state === 'suspended') ctx.resume();
    var now = ctx.currentTime;
    var beep = function (freq, start, len, type, vol) {
      var o = ctx.createOscillator(), g = ctx.createGain();
      o.type = type || 'sine';
      o.frequency.setValueAtTime(freq, now + start);
      g.gain.setValueAtTime(vol == null ? 0.5 : vol, now + start);
      g.gain.exponentialRampToValueAtTime(0.001, now + start + len);
      o.connect(g); g.connect(ctx.destination);
      o.start(now + start); o.stop(now + start + len + 0.02);
    };
    if (id === 'pop') { beep(520, 0, 0.12, 'sine', 0.45); }
    else if (id === 'bell') { beep(1046.5, 0, 0.8, 'triangle', 0.35); beep(1568, 0.02, 0.6, 'sine', 0.15); }
    else { beep(880, 0, 0.3, 'sine', 0.6); beep(1318.5, 0.14, 0.32, 'triangle', 0.45); }
    setTimeout(function () { try { ctx.close(); } catch (e) {} }, 1400);
  } catch (e) {}
}

function playWhatsAppChime() { return playMessageSound(); }

/**
 * صوت تنبيه نقي وقوي جداً لمحادثات الواتساب (Loud & Clear 2-tone Notification Chime)
 */
function playWhatsAppChimeLegacy() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    if (ctx.state === 'suspended') {
      ctx.resume();
    }

    const now = ctx.currentTime;

    // النغمة الأولى (A5 - 880Hz) نغمة رنانة وواضحة
    const osc1 = ctx.createOscillator();
    const gain1 = ctx.createGain();
    osc1.type = 'sine';
    osc1.frequency.setValueAtTime(880, now);
    osc1.frequency.exponentialRampToValueAtTime(1046.5, now + 0.12);

    gain1.gain.setValueAtTime(0.9, now);
    gain1.gain.exponentialRampToValueAtTime(0.01, now + 0.35);

    osc1.connect(gain1);
    gain1.connect(ctx.destination);

    osc1.start(now);
    osc1.stop(now + 0.35);

    // النغمة الثانية (E6 - 1318Hz) عالية ومبهجة ونافذة جداً في المكان
    const osc2 = ctx.createOscillator();
    const gain2 = ctx.createGain();
    osc2.type = 'triangle'; // triangle يعطي طنيناً واضحاً يخترق الضوضاء
    osc2.frequency.setValueAtTime(1318.51, now + 0.14);

    gain2.gain.setValueAtTime(0, now);
    gain2.gain.setValueAtTime(1.0, now + 0.14);
    gain2.gain.exponentialRampToValueAtTime(0.001, now + 0.7);

    osc2.connect(gain2);
    gain2.connect(ctx.destination);

    osc2.start(now + 0.14);
    osc2.stop(now + 0.7);
  } catch (e) {
    console.warn('WhatsApp chime failed:', e);
  }
}

// ─── استقبال إشعارات الواتساب وتشغيل الصوت والتنبيه في جميع صفحات البرنامج ──
if (typeof window !== 'undefined') {
  document.addEventListener('DOMContentLoaded', () => {
    if (window.whatsapp && typeof window.whatsapp.onNewMessage === 'function') {
      const isDashboard = window.location.pathname.includes('main-dashboard.html');
      const isChat = window.location.pathname.includes('whatsapp-chat.html');
      if (!isDashboard && !isChat) {
        window.whatsapp.onNewMessage((msg) => {
          playWhatsAppChime();
          const sender = msg?.sender_name || msg?.phone || 'عميل';
          const text = msg?.message_body ? (msg.message_body.length > 40 ? msg.message_body.substring(0, 40) + '...' : msg.message_body) : 'رسالة جديدة';
          showToast(`💬 رسالة واتساب من [${sender}]: ${text}`, 'info');
        });
      }
    }
    if (window.db && typeof window.db.onAppChatMessage === 'function') {
      const isAppChat = window.location.pathname.includes('app-chat.html');
      if (!isAppChat) {
        window.db.onAppChatMessage((msg) => {
          playWhatsAppChime();
          const sender = msg?.customer_name || 'عميل التطبيق';
          const text = msg?.body ? (msg.body.length > 45 ? msg.body.substring(0, 45) + '...' : msg.body) : 'رسالة جديدة';
          showToast(`📱 رسالة من تطبيق العميل [${sender}]: ${text}`, 'info');
        });
      }
    }
  });
}

/**
 * تنسيق الأرقام لخانة عشرية واحدة أو اثنتين
 * @param {number|string} n 
 * @returns {string}
 */
function fmt(n) {
  return Number(n || 0).toFixed(2);
}

/**
 * التحقق مما إذا كان المستخدم مديراً بناءً على الـ Session Storage
 * @returns {boolean}
 */
function checkAdmin() {
  const role = sessionStorage.getItem('elTarzy_role');
  return role === 'admin' || role === 'owner';
}

/**
 * الصلاحيات اللي جاية من العملية الرئيسية مع الجلسة
 * @returns {string[]}
 */
function currentPerms() {
  try {
    const raw = sessionStorage.getItem('elTarzy_perms');
    return raw ? JSON.parse(raw) : [];
  } catch (e) { return []; }
}

/**
 * هل الدور الحالي مسموح له بالصلاحية دي؟ نفس القائمة اللي العملية
 * الرئيسية بترفض بيها، فإخفاء زرار ورفض نداء حاجة واحدة مش حاجتين.
 * @param {string} cap
 * @returns {boolean}
 */
function hasPerm(cap) {
  const perms = currentPerms();
  if (!perms.length) return true; // main process is still the gate
  return perms.indexOf('*') >= 0 || perms.indexOf(cap) >= 0;
}

function currentRole() {
  return sessionStorage.getItem('elTarzy_role') || '';
}

function currentRoleLabel() {
  return sessionStorage.getItem('elTarzy_roleLabel') || '';
}

/**
 * تطبيق قيود العرض للمدير فقط
 * إخفاء أي عنصر يحمل كلاس .admin-only لو لم يكن المستخدم مديراً
 */
function enforceAdminUI() {
  // Anything that names a capability follows the role's own list.
  document.querySelectorAll('[data-perm]').forEach(el => {
    if (!hasPerm(el.getAttribute('data-perm'))) el.style.display = 'none';
  });
  if (!checkAdmin()) {
    document.querySelectorAll('.admin-only').forEach(el => {
      el.style.display = 'none';
    });
    const userCheckName = (
      sessionStorage.getItem('elTarzy_username') ||
      sessionStorage.getItem('elTarzy_employeeName') ||
      ''
    ).toLowerCase();
    const isMoscow = userCheckName.includes('moscow') || userCheckName.includes('موسكو');
    if (isMoscow) {
      document.querySelectorAll('[onclick*="settings.html"]').forEach(el => {
        el.style.display = 'flex';
      });
    }
  }
}

async function sendDailyReportAndQuit() {
  try {
    const setRes = await window.db.getSettings();
    if (setRes && setRes.success && setRes.data) {
      sessionStorage.setItem('elTarzy_dayCutoffHour', setRes.data.day_cutoff_hour || 0);
    }
    const phone = setRes.data?.admin_wa_phone;
    const today = getLocalISODate();

    if (phone) {
      // ── جلب إعدادات المحل لاسم الملف ──
      const shopName = setRes.data?.company_name || 'EL-Tarzy';

      // ── مسار حفظ PDF ──
      const basePath = (setRes.data?.report_save_path || '').replace(/[/\\]+$/, '');
      let savePath;
      if (basePath) {
        savePath = basePath + '\\' + `تقرير-${today}.pdf`;
      } else {
        // استخدم مجلد AppData/Temp كمسار مؤقت
        const userData = await window.electron.getUserDataPath();
        savePath = userData + '\\تقرير-' + today + '.pdf';
      }

      // ── توليد الـ PDF من نافذة مخفية ──
      const pdfRes = await window.electron.generateAndSendReport({
        date: today,
        savePath: savePath,
        phone: phone
      });

      if (pdfRes && pdfRes.success) {
        // ── التحقق من حالة واتساب ──
        const waStatus = await window.whatsapp.getStatus().catch(() => ({ ready: false }));

        // ── نص الرسالة المرافقة ──
        const res = await window.db.getDailyReport(today);
        let caption = `📊 ${shopName} — تقرير يوم ${today}`;
        if (res && res.success) {
          const { summary, treasuryBalances } = res.data;
          const totInc = (summary.invoices_paid || 0) + (summary.revenues || 0);
          const totExp = (summary.expenses || 0) + (summary.returns || 0);
          const totAdv = (summary.advances || 0) + (summary.salaries || 0);
          const net = totInc - (totExp + totAdv);
          let netCash = 0, netVodafone = 0, netInstapay = 0;
          (treasuryBalances || []).forEach(t => {
            if (t.treasury_type === 'الخزينة') netCash = t.balance;
            else if (t.treasury_type === 'فودافون كاش') netVodafone = t.balance;
            else if (t.treasury_type === 'إنستا باي') netInstapay = t.balance;
          });
          caption = `📊 ${shopName} — تقرير يوم ${today}\n\n• إجمالي الدخل: ${fmt(totInc)} ج\n• المصروفات: ${fmt(totExp)} ج\n• السلف والرواتب: ${fmt(totAdv)} ج\n*• صافي اليوم: ${fmt(net)} ج*\n\n💳 الخزائن:\n• 💵 نقدي: ${fmt(netCash)} ج\n• 📱 فودافون: ${fmt(netVodafone)} ج\n• 💳 إنستا باي: ${fmt(netInstapay)} ج\n\n(أُرسل تلقائياً عند الإغلاق)`;
        }

        if (waStatus && waStatus.ready) {
          // إرسال الـ PDF عبر واتساب
          await window.whatsapp.sendFile(phone, caption, pdfRes.path).catch(e => {
            console.error('WhatsApp PDF send error:', e);
          });
        } else {
          // Fallback: إرسال نص فقط
          await window.whatsapp.sendMessage(phone, caption).catch(e => {
            console.error('WhatsApp text fallback error:', e);
          });
        }
      } else {
        // فشل توليد الـ PDF — fallback للنص فقط
        const res = await window.db.getDailyReport(today);
        if (res && res.success) {
          const { summary, treasuryBalances } = res.data;
          const totInc = (summary.invoices_paid || 0) + (summary.revenues || 0);
          const totExp = (summary.expenses || 0) + (summary.returns || 0);
          const totAdv = (summary.advances || 0) + (summary.salaries || 0);
          const net = totInc - (totExp + totAdv);
          let netCash = 0, netVodafone = 0, netInstapay = 0;
          (treasuryBalances || []).forEach(t => {
            if (t.treasury_type === 'الخزينة') netCash = t.balance;
            else if (t.treasury_type === 'فودافون كاش') netVodafone = t.balance;
            else if (t.treasury_type === 'إنستا باي') netInstapay = t.balance;
          });
          let text = `*📊 تقرير الإغلاق ليوم: ${today}*\n\n`;
          text += `• إجمالي الدخل: ${fmt(totInc)} ج\n`;
          text += `• إجمالي المصروفات: ${fmt(totExp)} ج\n`;
          text += `• السلف والرواتب: ${fmt(totAdv)} ج\n`;
          text += `• *صافي اليوم: ${fmt(net)} ج*\n\n`;
          text += `💳 الخزائن:\n• 💵 نقدي: ${fmt(netCash)} ج\n• 📱 فودافون: ${fmt(netVodafone)} ج\n• 💳 إنستا باي: ${fmt(netInstapay)} ج\n\n(أُرسل تلقائياً عند الإغلاق)`;
          await window.whatsapp.sendMessage(phone, text).catch(e => console.error(e));
        }
      }
    }
  } catch(e) {
    console.error('Error sending daily report:', e);
  }
  // ── نسخة احتياطية تلقائية قبل الإغلاق ──
  if (typeof showToast === 'function') {
    showToast('✅ تم الإرسال — جاري أخذ نسخة احتياطية...', 'success');
  }
  await new Promise(r => setTimeout(r, 1500)); // انتظر عشان تظهر الرسالة
  window.electron.quitWithBackup();
}

function getLocalISODate(d = new Date()) {
  const cutoffHour = parseInt(sessionStorage.getItem('elTarzy_dayCutoffHour') || '0', 10);
  const offset = d.getTimezoneOffset() * 60000;
  const localDate = new Date(d.getTime() - offset);
  const currentHour = localDate.getUTCHours();
  if (cutoffHour > 0 && currentHour < cutoffHour) {
    localDate.setUTCDate(localDate.getUTCDate() - 1);
  }
  return localDate.toISOString().split('T')[0];
}

// Auto-sync dayCutoffHour on startup
(async function autoSyncCutoffHour() {
  try {
    if (window.db && window.db.getSettings) {
      const setRes = await window.db.getSettings();
      if (setRes && setRes.success && setRes.data) {
        sessionStorage.setItem('elTarzy_dayCutoffHour', setRes.data.day_cutoff_hour || 0);
      }
    }
  } catch (e) {}
})();
