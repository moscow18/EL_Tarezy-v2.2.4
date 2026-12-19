'use strict';

/**
 * ============================================================
 * whatsapp-manager.js — المنسّق الرئيسي لخدمة الواتساب
 * ============================================================
 * هو نقطة الدخول الوحيدة التي يتعامل معها باقي النظام.
 * يقرأ إعدادات العميل من قاعدة البيانات ويحمّل المزوّد المناسب.
 *
 * آلية التبديل الآمن (Rollback):
 *   1. يحتفظ بالـ provider الحالي حتى يتأكد من نجاح الجديد
 *   2. إذا فشل تهيئة الجديد → يبقى القديم شغالاً
 *   3. إذا نجح → يُوقف القديم ويُشغّل الجديد
 */

const CloudAPIProvider = require('./providers/cloud-api-provider');
const WebJSProvider    = require('./providers/web-js-provider');

let activeProvider = null;
let mainWindowRef  = null;
let dbRef          = null;

// ──────────────────────────────────────────────
// تهيئة المدير عند بدء التطبيق
// ──────────────────────────────────────────────
async function initWhatsAppManager(db, mainWindow) {
  if (process.env.ELTARZY_TEST_MODE === '1') return { success: false, error: 'TEST MODE: messaging disabled' };
  dbRef          = db;
  mainWindowRef  = mainWindow;

  const settings = getWhatsAppSettings(db);

  try {
    if (settings.provider === 'cloud_api') {
      const newProvider = new CloudAPIProvider();
      const templateMap = getTemplateMap(db);
      await newProvider.initialize({
        phoneNumberId:     settings.wa_phone_number_id,
        accessToken:       settings.wa_access_token_plain, // مفكوك مسبقاً
        businessAccountId: settings.wa_business_account_id,
        apiVersion:        settings.wa_api_version || 'v20.0',
        templateMap,
      });
      activeProvider = newProvider;
      console.log('[Manager] ✅ تم تشغيل Cloud API Provider');

    } else {
      // web_js هو الافتراضي (للعملاء الحاليين وعند عدم وجود إعدادات)
      const newProvider = new WebJSProvider();
      await newProvider.initialize({
        mainWindow,
        sessionPath: mainWindow.webContents.getOwnerBrowserWindow()
          ? require('electron').app.getPath('userData')
          : settings.web_session_path,
        clientId: settings.web_session_client_id || 'el-tarzy-whatsapp',
      });
      activeProvider = newProvider;
      console.log('[Manager] ✅ تم تشغيل Web.js Provider');
    }

  } catch (err) {
    console.error('[Manager] ❌ فشل تشغيل المزوّد:', err.message);
    // إذا كان Cloud API وفشل، لا نترك النظام بدون مزوّد
    // نُسجّل الخطأ ونُبقي activeProvider = null — الـ handlers ستُعيد خطأ واضح
    activeProvider = null;
    sendToRenderer('whatsapp:error', `فشل تشغيل مزوّد الواتساب: ${err.message}`);
  }

  return activeProvider;
}

// ──────────────────────────────────────────────
// تهيئة المدير لـ Web.js (مُبسَّطة — تُستدعى من main.js مع app)
// ──────────────────────────────────────────────
async function initWhatsAppManagerWithApp(db, mainWindow, app) {
  if (process.env.ELTARZY_TEST_MODE === '1') return { success: false, error: 'TEST MODE: messaging disabled' };
  dbRef         = db;
  mainWindowRef = mainWindow;

  const settings = getWhatsAppSettings(db);

  try {
    if (settings.provider === 'cloud_api') {
      const newProvider = new CloudAPIProvider();
      const templateMap = getTemplateMap(db);
      await newProvider.initialize({
        phoneNumberId:     settings.wa_phone_number_id,
        accessToken:       settings.wa_access_token_plain,
        businessAccountId: settings.wa_business_account_id,
        apiVersion:        settings.wa_api_version || 'v20.0',
        templateMap,
      });
      activeProvider = newProvider;
      console.log('[Manager] ✅ Cloud API Provider نشط');

    } else {
      const newProvider = new WebJSProvider();
      await newProvider.initialize({
        mainWindow,
        sessionPath: app.getPath('userData'),
        clientId:    settings.web_session_client_id || 'el-tarzy-whatsapp',
      });
      activeProvider = newProvider;
      console.log('[Manager] ✅ Web.js Provider نشط');
    }

  } catch (err) {
    console.error('[Manager] ❌ فشل التشغيل:', err.message);
    activeProvider = null;
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('whatsapp:error', `فشل تشغيل الواتساب: ${err.message}`);
    }
  }

  return activeProvider;
}

// ──────────────────────────────────────────────
// التشغيل عند الحاجة فقط (on demand)
// The web_js provider runs a real Chrome through whatsapp-web.js. Starting it
// with the app meant that Chrome opened on the shop screen by itself on every
// launch. It now starts the first time something really needs it: a send, or
// opening the WhatsApp screen to connect.
// ──────────────────────────────────────────────
let appRef = null;
let startingPromise = null;
function setAppRef(app) { appRef = app; }
async function ensureStarted(opts) {
  let startedNow = false;
  if (!activeProvider) {
    startedNow = true;
    if (!startingPromise) {
      if (!dbRef || !mainWindowRef || !appRef) return null;
      startingPromise = initWhatsAppManagerWithApp(dbRef, mainWindowRef, appRef)
        .catch((err) => { console.warn('[Manager] start on demand failed:', err.message); return null; })
        .finally(() => { startingPromise = null; });
    }
    await startingPromise;
  }
  if (!activeProvider) return null;
  // Only a session that was started by this very call is worth waiting for: the
  // first message after a restart can arrive before WhatsApp finished loading.
  // A session that was already up and is not ready (not linked, or dropped) is
  // reported to the caller at once instead of hanging the screen.
  if (!startedNow) return activeProvider;
  const waitMs = (opts && Number(opts.waitMs)) || 20000;
  const t0 = Date.now();
  while (Date.now() - t0 < waitMs) {
    try { const st = await activeProvider.getStatus(); if (st && st.ready) break; } catch (e) {}
    await new Promise((r) => setTimeout(r, 1000));
  }
  return activeProvider;
}

// ──────────────────────────────────────────────
// التبديل بين المزوّدين — مع Rollback آمن
// ──────────────────────────────────────────────
async function switchProvider(newProviderType, newConfig, db, app) {
  if (process.env.ELTARZY_TEST_MODE === '1') return { success: false, error: 'TEST MODE: messaging disabled' };
  const oldProvider = activeProvider;
  const oldSettings = getWhatsAppSettings(db);

  console.log(`[Manager] 🔄 التبديل من "${oldSettings.provider}" إلى "${newProviderType}"`);

  let newProvider = null;

  try {
    if (newProviderType === 'cloud_api') {
      newProvider = new CloudAPIProvider();
      const templateMap = getTemplateMap(db);
      const token = newConfig.wa_access_token_plain || oldSettings.wa_access_token_plain;
      const phoneId = newConfig.wa_phone_number_id || oldSettings.wa_phone_number_id;
      if (!phoneId || !token) {
        throw new Error('Meta Cloud API يتطلب Phone Number ID و Access Token');
      }
      await newProvider.initialize({
        phoneNumberId:     phoneId,
        accessToken:       token,
        businessAccountId: newConfig.wa_business_account_id || oldSettings.wa_business_account_id,
        apiVersion:        newConfig.wa_api_version || oldSettings.wa_api_version || 'v20.0',
        templateMap,
      });

    } else if (newProviderType === 'web_js') {
      newProvider = new WebJSProvider();
      await newProvider.initialize({
        mainWindow: mainWindowRef,
        sessionPath: app ? app.getPath('userData') : newConfig.web_session_path,
        clientId:    newConfig.web_session_client_id || 'el-tarzy-whatsapp',
      });

    } else {
      throw new Error(`نوع مزوّد غير معروف: ${newProviderType}`);
    }

    // ✅ نجح التهيئة — نُوقف القديم ونُشغّل الجديد
    if (oldProvider) {
      try {
        await oldProvider.destroy();
        console.log('[Manager] ✅ تم إيقاف المزوّد القديم');
      } catch (e) {
        console.warn('[Manager] تحذير: فشل إيقاف المزوّد القديم:', e.message);
      }
    }

    activeProvider = newProvider;
    console.log(`[Manager] ✅ تم التبديل بنجاح إلى "${newProviderType}"`);
    return { success: true };

  } catch (err) {
    console.error(`[Manager] ❌ فشل التبديل إلى "${newProviderType}":`, err.message);

    // ❌ فشل — نُبقي المزوّد القديم شغالاً
    if (newProvider) {
      try { await newProvider.destroy(); } catch {}
    }

    activeProvider = oldProvider; // Rollback
    return {
      success: false,
      error: `فشل التبديل إلى ${newProviderType === 'cloud_api' ? 'Meta Cloud API' : 'WhatsApp Web'}: ${err.message}`,
    };
  }
}

// ──────────────────────────────────────────────
// الحصول على المزوّد النشط
// ──────────────────────────────────────────────
async function enqueueMessage(phone, type, payload, manualPriority = false) {
  if (process.env.ELTARZY_TEST_MODE === '1') return { success: false, error: 'TEST MODE: messaging disabled' };
  if (!activeProvider) return { success: false, error: 'Provider not initialized' };
  
  const settings = getWhatsAppSettings(dbRef);
  return await activeProvider.enqueue(phone, type, payload, settings, manualPriority);
}

async function sendFile(phone, caption, filePath, extraData = {}) {
  if (process.env.ELTARZY_TEST_MODE === '1') return { success: false, error: 'TEST MODE: messaging disabled' };
  if (!activeProvider) return { success: false, error: 'Provider not initialized' };
  if (typeof activeProvider.sendFile !== 'function') {
    return { success: false, error: 'Current provider does not support sending files directly' };
  }
  return await activeProvider.sendFile(phone, caption, filePath, extraData);
}

// ──────────────────────────────────────────────
// إرسال رسالة نصية حرة (للمحادثات والردود المباشرة)
// ──────────────────────────────────────────────
async function sendTextMessage(phone, text) {
  if (process.env.ELTARZY_TEST_MODE === '1') return { success: false, error: 'TEST MODE: messaging disabled' };
  if (!activeProvider) return { success: false, error: 'خدمة الواتساب غير مهيأة' };
  
  let result = null;
  if (typeof activeProvider.sendTextMessage === 'function') {
    result = await activeProvider.sendTextMessage(phone, text);
  } else if (typeof activeProvider.sendMessage === 'function') {
    const settings = getWhatsAppSettings(dbRef);
    result = await activeProvider.sendMessage({ type: 'free_text', phone, payload: { message: text }, settings });
  } else {
    return { success: false, error: 'المزوّد الحالي لا يدعم إرسال الرسائل النصية' };
  }

  // حفظ الرسالة كـ outbound عند النجاح
  if (result && result.success && dbRef) {
    try {
      const { saveWhatsAppMessage } = require('../database/db');
      saveWhatsAppMessage({
        wa_message_id: result.messageId || null,
        phone,
        direction: 'outbound',
        message_type: 'text',
        message_body: text,
        status: 'sent',
        is_read: 1
      });
    } catch (e) {
      console.warn('[Manager] فشل حفظ الرسالة الصادرة في قاعدة البيانات:', e.message);
    }
  }

  return result;
}

// ──────────────────────────────────────────────
// حالة الاتصال والـ QR
// ──────────────────────────────────────────────
function getActiveProvider() {
  if (!activeProvider) {
    throw new Error('خدمة الواتساب غير مهيأة — راجع إعدادات الواتساب');
  }
  return activeProvider;
}

function getActiveProviderSafe() {
  if (!activeProvider && dbRef) {
    try {
      const settings = getWhatsAppSettings(dbRef);
      if (settings.provider === 'cloud_api' && settings.wa_phone_number_id && settings.wa_access_token_plain) {
        const p = new CloudAPIProvider();
        p.initialize({
          phoneNumberId:     settings.wa_phone_number_id,
          accessToken:       settings.wa_access_token_plain,
          businessAccountId: settings.wa_business_account_id,
          apiVersion:        settings.wa_api_version || 'v20.0',
          templateMap:       getTemplateMap(dbRef),
        }).catch(err => console.warn('[Manager] Lazy init warning:', err.message));
        activeProvider = p;
      }
    } catch (e) {}
  }
  return activeProvider; // بدون رمي خطأ
}

// ──────────────────────────────────────────────
// قراءة وكتابة إعدادات الواتساب من DB
// ──────────────────────────────────────────────
function getWhatsAppSettings(db) {
  try {
    const row = db.prepare(`
      SELECT * FROM whatsapp_settings WHERE id = 1
    `).get();

    if (!row) {
      // قيمة افتراضية: web_js
      return { provider: 'web_js', web_session_client_id: 'el-tarzy-whatsapp' };
    }

    // فكّ تشفير الـ Access Token مع معالجة كافة الحالات لضمان عدم ضياعه
    let accessTokenPlain = null;
    if (row.wa_access_token) {
      if (typeof row.wa_access_token === 'string' && row.wa_access_token.startsWith('EAA')) {
        accessTokenPlain = row.wa_access_token;
      } else {
        try {
          const { safeStorage } = require('electron');
          if (safeStorage && typeof safeStorage.isEncryptionAvailable === 'function' && safeStorage.isEncryptionAvailable()) {
            const buffer = Buffer.from(row.wa_access_token, 'base64');
            accessTokenPlain = safeStorage.decryptString(buffer);
          }
        } catch (e) {
          // لم يتم فك التشفير عبر safeStorage
        }

        // Fallback: فك base64 المباشر
        if (!accessTokenPlain) {
          try {
            const decoded = Buffer.from(row.wa_access_token, 'base64').toString('utf8');
            if (decoded && (decoded.startsWith('EAA') || decoded.length > 30)) {
              accessTokenPlain = decoded;
            }
          } catch (e) {}
        }

        if (!accessTokenPlain && row.wa_access_token && row.wa_access_token.startsWith('EAA')) {
          accessTokenPlain = row.wa_access_token;
        }
      }
    }

    return { ...row, wa_access_token_plain: accessTokenPlain };
  } catch (e) {
    console.error('[Manager] خطأ في قراءة إعدادات الواتساب:', e.message);
    return { provider: 'web_js', web_session_client_id: 'el-tarzy-whatsapp' };
  }
}

function saveWhatsAppSettings(db, settings) {
  const existing = db.prepare('SELECT id, wa_access_token, wa_phone_number_id, wa_business_account_id FROM whatsapp_settings WHERE id = 1').get();

  // تشفير الـ Access Token إن كان موجوداً، أو الحفاظ على المشفر المخزن مسبقاً
  let encryptedToken = existing ? existing.wa_access_token : null;
  if (settings.wa_access_token_plain) {
    try {
      const { safeStorage } = require('electron');
      if (safeStorage && typeof safeStorage.isEncryptionAvailable === 'function' && safeStorage.isEncryptionAvailable()) {
        encryptedToken = safeStorage.encryptString(settings.wa_access_token_plain).toString('base64');
      } else {
        encryptedToken = Buffer.from(settings.wa_access_token_plain).toString('base64');
      }
    } catch (e) {
      console.warn('[Manager] safeStorage encrypt failed, falling back to base64:', e.message);
      encryptedToken = Buffer.from(settings.wa_access_token_plain).toString('base64');
    }
  }

  const data = {
    provider:               settings.provider || 'web_js',
    wa_phone_number_id:     settings.wa_phone_number_id !== undefined && settings.wa_phone_number_id !== '' ? settings.wa_phone_number_id : (existing ? existing.wa_phone_number_id : null),
    wa_access_token:        encryptedToken,
    wa_business_account_id: settings.wa_business_account_id !== undefined && settings.wa_business_account_id !== '' ? settings.wa_business_account_id : (existing ? existing.wa_business_account_id : null),
    wa_api_version:         settings.wa_api_version || 'v20.0',
    web_session_client_id:  settings.web_session_client_id || 'el-tarzy-whatsapp',
    web_session_path:       settings.web_session_path || null,
    webhook_port:           settings.webhook_port !== undefined ? Number(settings.webhook_port) : 3000,
    webhook_verify_token:   settings.webhook_verify_token || 'eltarzy_wa_token',
    webhook_custom_url:     settings.webhook_custom_url || '',
    webhook_auto_tunnel:    settings.webhook_auto_tunnel !== undefined ? (settings.webhook_auto_tunnel ? 1 : 0) : 1
  };

  if (existing) {
    db.prepare(`
      UPDATE whatsapp_settings SET
        provider               = @provider,
        wa_phone_number_id     = @wa_phone_number_id,
        wa_access_token        = @wa_access_token,
        wa_business_account_id = @wa_business_account_id,
        wa_api_version         = @wa_api_version,
        web_session_client_id  = @web_session_client_id,
        web_session_path       = @web_session_path,
        webhook_port           = @webhook_port,
        webhook_verify_token   = @webhook_verify_token,
        webhook_custom_url     = @webhook_custom_url,
        webhook_auto_tunnel    = @webhook_auto_tunnel,
        updated_at             = CURRENT_TIMESTAMP
      WHERE id = 1
    `).run(data);
  } else {
    db.prepare(`
      INSERT INTO whatsapp_settings
        (id, provider, wa_phone_number_id, wa_access_token, wa_business_account_id,
         wa_api_version, web_session_client_id, web_session_path,
         webhook_port, webhook_verify_token, webhook_custom_url, webhook_auto_tunnel)
      VALUES
        (1, @provider, @wa_phone_number_id, @wa_access_token, @wa_business_account_id,
         @wa_api_version, @web_session_client_id, @web_session_path,
         @webhook_port, @webhook_verify_token, @webhook_custom_url, @webhook_auto_tunnel)
    `).run(data);
  }
}

// ──────────────────────────────────────────────
// خريطة القوالب
// ──────────────────────────────────────────────
function getTemplateMap(db) {
  try {
    const rows = db.prepare('SELECT logical_key, actual_template_name, language_code FROM whatsapp_template_map').all();
    const map = {};
    for (const row of rows) {
      map[row.logical_key] = {
        actual_template_name: row.actual_template_name,
        language_code:        row.language_code || 'ar',
      };
    }
    return map;
  } catch (e) {
    console.error('[Manager] خطأ في قراءة خريطة القوالب:', e.message);
    return {};
  }
}

function saveTemplateMap(db, templateMap) {
  const upsert = db.prepare(`
    INSERT INTO whatsapp_template_map (logical_key, actual_template_name, language_code)
    VALUES (@logical_key, @actual_template_name, @language_code)
    ON CONFLICT(logical_key) DO UPDATE SET
      actual_template_name = excluded.actual_template_name,
      language_code        = excluded.language_code
  `);

  const tx = db.transaction((entries) => {
    for (const entry of entries) {
      upsert.run(entry);
    }
  });

  const entries = Object.entries(templateMap).map(([key, val]) => ({
    logical_key:          key,
    actual_template_name: typeof val === 'string' ? val : val.actual_template_name,
    language_code:        typeof val === 'object' ? (val.language_code || 'ar') : 'ar',
  }));

  tx(entries);
}

// ──────────────────────────────────────────────
// مساعد: إرسال للـ renderer
// ──────────────────────────────────────────────
function sendToRenderer(channel, data) {
  if (mainWindowRef && !mainWindowRef.isDestroyed()) {
    mainWindowRef.webContents.send(channel, data);
  }
}

const https = require('https');

async function waitForTunnelReady(webhookUrl, verifyToken, maxAttempts = 7) {
  for (let i = 1; i <= maxAttempts; i++) {
    try {
      const probeUrl = `${webhookUrl}?hub.mode=subscribe&hub.verify_token=${encodeURIComponent(verifyToken)}&hub.challenge=probe_${Date.now()}`;
      const ok = await new Promise((resolve) => {
        const req = https.get(probeUrl, { timeout: 4000 }, (res) => {
          if (res.statusCode === 200) resolve(true);
          else resolve(false);
        });
        req.on('error', () => resolve(false));
        req.on('timeout', () => { req.destroy(); resolve(false); });
      });
      if (ok) {
        console.log(`[Manager] 🟢 النفق جاهز ومستقر عبر الإنترنت بعد ${i} محاولة فحص`);
        return true;
      }
    } catch(e) {}
    await new Promise(r => setTimeout(r, 2000));
  }
  console.warn('[Manager] ⚠️ استغرق فحص النفق وقتاً، سيتم تجربة المزامنة مع Meta مباشرة');
  return false;
}

/**
 * مزامنة رابط النفق تلقائياً مع Meta
 */
async function syncTunnelUrlWithMeta(webhookUrl) {
  if (!dbRef) {
    try {
      const { getDb } = require('../database/db');
      const { app } = require('electron');
      if (app) dbRef = getDb(app);
    } catch(e){}
  }
  const settings = dbRef ? getWhatsAppSettings(dbRef) : {};
  const verifyToken = settings.webhook_verify_token || 'eltarzy_wa_token';

  // أولاً: التأكد من انتشار رابط النفق في خوادم Cloudflare واستجابته
  await waitForTunnelReady(webhookUrl, verifyToken);

  let provider = activeProvider;
  if (!provider || typeof provider.syncWebhookUrlToMeta !== 'function') {
    if (settings.wa_phone_number_id && settings.wa_access_token_plain && settings.wa_business_account_id) {
      try {
        const p = new CloudAPIProvider();
        await p.initialize({
          phoneNumberId:     settings.wa_phone_number_id,
          accessToken:       settings.wa_access_token_plain,
          businessAccountId: settings.wa_business_account_id,
          apiVersion:        settings.wa_api_version || 'v20.0',
        });
        activeProvider = p;
        provider = p;
      } catch (err) {
        return { success: false, error: err.message };
      }
    } else {
      return { success: false, error: 'بيانات Meta Cloud API غير مكتملة للمزامنة' };
    }
  }

  // محاولة المزامنة مع Meta مع إعادة المحاولة الذكية إذا كانت شبكة Meta تتأخر
  let res = await provider.syncWebhookUrlToMeta(webhookUrl, verifyToken);
  if (!res.success && res.error && (res.error.includes('502') || res.error.includes('resolve host') || res.error.includes('ECONNRESET'))) {
    console.log('[Manager] ⏳ إعادة محاولة المزامنة مع Meta بعد 3 ثوان...');
    await new Promise(r => setTimeout(r, 3000));
    res = await provider.syncWebhookUrlToMeta(webhookUrl, verifyToken);
  }

  return res;
}


// ──────────────────────────────────────────────────────────────────────────────
// مجلد تخزين وكاش ملفات وسائط الواتساب محلياً
// ──────────────────────────────────────────────────────────────────────────────
function getMediaCacheDir() {
  const fs = require('fs');
  const path = require('path');
  let baseDir = process.env.APPDATA ? path.join(process.env.APPDATA, 'el-tarzy') : process.cwd();
  try {
    const { app } = require('electron');
    if (app && typeof app.getPath === 'function') {
      baseDir = app.getPath('userData');
    }
  } catch (e) {}
  const mediaDir = path.join(baseDir, 'whatsapp_media');
  if (!fs.existsSync(mediaDir)) {
    try {
      fs.mkdirSync(mediaDir, { recursive: true });
    } catch (e) {
      console.warn('[Manager] تعذر إنشاء مجلد وسائط الواتساب:', e.message);
    }
  }
  return mediaDir;
}

function getExtensionFromMime(mimeType) {
  if (!mimeType) return '.bin';
  const clean = mimeType.toLowerCase().split(';')[0].trim();
  const map = {
    'image/jpeg':       '.jpg',
    'image/jpg':        '.jpg',
    'image/png':        '.png',
    'image/webp':       '.webp',
    'image/gif':        '.gif',
    'audio/ogg':        '.ogg',
    'audio/opus':       '.ogg',
    'audio/mp4':        '.m4a',
    'audio/aac':        '.aac',
    'audio/mpeg':       '.mp3',
    'audio/mp3':        '.mp3',
    'audio/amr':        '.amr',
    'video/mp4':        '.mp4',
    'application/pdf':  '.pdf',
  };
  return map[clean] || '.bin';
}

function getMediaFilePath(mediaId) {
  if (!mediaId) return null;
  const fs = require('fs');
  const path = require('path');
  const cacheDir = getMediaCacheDir();
  try {
    if (!fs.existsSync(cacheDir)) return null;
    const files = fs.readdirSync(cacheDir);
    const found = files.find(f => f.startsWith(mediaId + '.') && !f.endsWith('.meta.json'));
    return found ? path.join(cacheDir, found) : null;
  } catch (e) {
    return null;
  }
}

/**
 * تحميل بافر الملف مع تتبع مسارات إعادة التوجيه (301, 302, 307, 308) من CDN
 */
function downloadBufferWithRedirects(initialUrl, headers, maxRedirects = 5) {
  return new Promise((resolve, reject) => {
    function get(currentUrl, currentHeaders, redirectsLeft) {
      if (redirectsLeft <= 0) {
        return reject(new Error('تجاوز الحد الأقصى لإعادة التوجيه من خوادم Meta'));
      }

      let parsed;
      try {
        parsed = new URL(currentUrl);
      } catch (e) {
        return reject(new Error('رابط تحميل غير صالح: ' + e.message));
      }

      const client = parsed.protocol === 'http:' ? require('http') : require('https');
      const req = client.request(currentUrl, {
        method: 'GET',
        headers: currentHeaders || {},
        timeout: 35000
      }, (res) => {
        // فحص إعادة التوجيه
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          let nextUrl = res.headers.location;
          if (!nextUrl.startsWith('http')) {
            nextUrl = new URL(nextUrl, currentUrl).toString();
          }
          const nextHeaders = { ...currentHeaders };
          try {
            const nextParsed = new URL(nextUrl);
            // عند الانتقال لـ CDN خارجي (S3 أو Facebook CDN)، نسقط الـ Authorization header لتجنب رفض الطلب
            if (nextParsed.hostname !== parsed.hostname) {
              delete nextHeaders['Authorization'];
              delete nextHeaders['authorization'];
            }
          } catch(e) {}
          res.resume();
          return get(nextUrl, nextHeaders, redirectsLeft - 1);
        }

        if (res.statusCode < 200 || res.statusCode >= 300) {
          res.resume();
          return reject(new Error(`فشل التحميل من خادم Meta (HTTP ${res.statusCode})`));
        }

        const chunks = [];
        res.on('data', chunk => chunks.push(chunk));
        res.on('end', () => resolve(Buffer.concat(chunks)));
        res.on('error', reject);
      });

      req.on('error', reject);
      req.on('timeout', () => {
        req.destroy();
        reject(new Error('انتهت مهلة تحميل الملف من خوادم Meta (Timeout)'));
      });
      req.end();
    }

    get(initialUrl, headers, maxRedirects);
  });
}

// ──────────────────────────────────────────────────────────────────────────────
// جلب أي وسائط (صور، تسجيلات صوتية، مستندات) من Meta أو من الكاش المحلي
// ──────────────────────────────────────────────────────────────────────────────
async function fetchMediaAsBase64(mediaId) {
  if (!mediaId || String(mediaId).trim() === '') {
    return { success: false, error: 'معرّف الميديا مفقود' };
  }

  const fs = require('fs');
  const path = require('path');
  const cacheDir = getMediaCacheDir();

  // 1. فحص الكاش المحلي أولاً (لأقصى سرعة وتوفير الإنترنت ومنع انتهاء صلاحية الروابط)
  try {
    if (fs.existsSync(cacheDir)) {
      const files = fs.readdirSync(cacheDir);
      const existingFile = files.find(f => f.startsWith(mediaId + '.') && !f.endsWith('.meta.json'));
      if (existingFile) {
        const fullPath = path.join(cacheDir, existingFile);
        const metaPath = path.join(cacheDir, `${mediaId}.meta.json`);
        let mimeType = 'application/octet-stream';
        if (fs.existsSync(metaPath)) {
          try {
            const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
            mimeType = meta.mimeType || mimeType;
          } catch(e) {}
        } else {
          const ext = path.extname(existingFile).toLowerCase();
          if (['.jpg', '.jpeg'].includes(ext)) mimeType = 'image/jpeg';
          else if (ext === '.png') mimeType = 'image/png';
          else if (ext === '.webp') mimeType = 'image/webp';
          else if (ext === '.ogg') mimeType = 'audio/ogg';
          else if (ext === '.mp3') mimeType = 'audio/mpeg';
          else if (ext === '.m4a') mimeType = 'audio/mp4';
        }
        const buffer = fs.readFileSync(fullPath);
        return {
          success: true,
          base64: buffer.toString('base64'),
          mimeType,
          filePath: fullPath,
          cached: true
        };
      }
    }
  } catch (e) {
    console.warn('[Manager] تعذر قراءة الكاش المحلي:', e.message);
  }

  // 2. إذا لم يكن محفوظاً محلياً، نجلبه من Meta Cloud API
  let settings;
  try {
    if (!dbRef) {
      const { getDb } = require('../database/db');
      const { app } = require('electron');
      if (app) dbRef = getDb(app);
    }
    settings = dbRef ? getWhatsAppSettings(dbRef) : {};
  } catch (e) {
    return { success: false, error: 'تعذر قراءة إعدادات Meta: ' + e.message };
  }

  const accessToken = settings.wa_access_token_plain;
  const apiVersion  = settings.wa_api_version || 'v20.0';

  if (!accessToken) {
    return { success: false, error: 'لم يتم ضبط Access Token في إعدادات Meta' };
  }

  // الخطوة أ: جلب رابط الميديا ونوع الملف من Meta Graph API
  let mediaDownloadUrl, mimeType;
  try {
    const metaInfoRaw = await new Promise((resolve, reject) => {
      const req = https.request({
        hostname: 'graph.facebook.com',
        path: `/${apiVersion}/${mediaId}`,
        method: 'GET',
        headers: {
          'Authorization': `Bearer ${accessToken}`,
          'User-Agent': 'EL-Tarzy-App/2.2'
        },
        timeout: 15000
      }, (res) => {
        let data = '';
        res.on('data', chunk => { data += chunk; });
        res.on('end', () => resolve(data));
      });
      req.on('error', reject);
      req.on('timeout', () => { req.destroy(); reject(new Error('انتهت مهلة جلب بيانات الميديا من Meta')); });
      req.end();
    });

    const info = JSON.parse(metaInfoRaw);
    if (info.error) {
      return { success: false, error: `Meta API: ${info.error.message || 'خطأ في جلب بيانات الملف'}` };
    }
    mediaDownloadUrl = info.url;
    mimeType = info.mime_type || 'application/octet-stream';
  } catch (e) {
    return { success: false, error: 'فشل جلب رابط الملف من Meta: ' + e.message };
  }

  // الخطوة ب: تحميل البافر مع تتبع التحويلات لـ CDN
  try {
    const fileBuffer = await downloadBufferWithRedirects(mediaDownloadUrl, {
      'Authorization': `Bearer ${accessToken}`,
      'User-Agent': 'EL-Tarzy-App/2.2'
    });

    // الخطوة ج: الحفظ في الكاش المحلي لضمان عدم الحاجة للتحميل مرة أخرى
    const ext = getExtensionFromMime(mimeType);
    const saveFilePath = path.join(cacheDir, `${mediaId}${ext}`);
    const metaFilePath = path.join(cacheDir, `${mediaId}.meta.json`);

    try {
      fs.writeFileSync(saveFilePath, fileBuffer);
      fs.writeFileSync(metaFilePath, JSON.stringify({
        mediaId,
        mimeType,
        cachedAt: new Date().toISOString()
      }, null, 2), 'utf8');
      console.log(`[Manager] ✅ تم حفظ الملف في الكاش المحلي بنجاح: ${saveFilePath}`);
    } catch (saveErr) {
      console.warn('[Manager] تعذر كتابة الملف في الكاش المحلي:', saveErr.message);
    }

    return {
      success: true,
      base64: fileBuffer.toString('base64'),
      mimeType,
      filePath: saveFilePath,
      cached: false
    };
  } catch (e) {
    return { success: false, error: 'فشل تحميل الملف: ' + e.message };
  }
}

// دالة التوافق الخلفي للتسجيلات الصوتية
async function fetchAudioAsBase64(mediaId) {
  return await fetchMediaAsBase64(mediaId);
}

module.exports = {
  initWhatsAppManager,
  initWhatsAppManagerWithApp,
  setAppRef,
  ensureStarted,
  switchProvider,
  getActiveProvider,
  getActiveProviderSafe,
  enqueueMessage,
  sendFile,
  sendTextMessage,
  getWhatsAppSettings,
  saveWhatsAppSettings,
  getTemplateMap,
  saveTemplateMap,
  syncTunnelUrlWithMeta,
  fetchAudioAsBase64,
  fetchMediaAsBase64,
  getMediaFilePath,
  getMediaCacheDir,
};
