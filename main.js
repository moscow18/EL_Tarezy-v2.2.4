'use strict';
const dns = require('dns');
if (typeof dns.setDefaultResultOrder === 'function') {
  dns.setDefaultResultOrder('ipv4first');
}
const fs = require('fs');
const os = require('os');
const logPath = require('path').join(os.homedir(), 'Desktop', 'eltarzy-error.txt');
function logError(msg) {
  try { fs.appendFileSync(logPath, `\n[${new Date().toISOString()}] ${msg}`); } catch(e){}
}
process.on('uncaughtException', (err) => {
  logError('UNCAUGHT EXCEPTION: ' + err.stack);
});
process.on('unhandledRejection', (err) => {
  logError('UNHANDLED REJECTION: ' + (err ? err.stack : err));
});
logError('=== APP STARTING ===');

const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
// Native date inputs follow the app locale. en-GB gives day/month/year and
// 24-hour times, matching the printed receipt and the sales report.
app.commandLine.appendSwitch('lang', 'en-GB');
// TEST MODE (fail closed): run against a copy of the data, with all outside contact disabled.
// Enable with ELTARZY_DATA_DIR=<folder> or --data-dir=<folder>.
const TEST_MODE = (() => {
  const argDir = (process.argv.find(a => a.startsWith('--data-dir=')) || '').slice(11);
  const testDir = process.env.ELTARZY_DATA_DIR || argDir;
  if (!testDir) return false;
  const nodePath = require('path'), nodeFs = require('fs');
  const die = (msg) => { try { dialog.showErrorBox('TEST MODE', msg); } catch (e) {} console.error('[TEST MODE] ' + msg); app.exit(1); process.exit(1); };
  try {
    const realDir = nodePath.resolve(app.getPath('userData'));
    const want = nodePath.resolve(testDir);
    if (want.toLowerCase() === realDir.toLowerCase()) { die('Test folder is the REAL data folder. Refusing to start.'); return true; }
    nodeFs.mkdirSync(want, { recursive: true });
    app.setPath('userData', want);
    if (nodePath.resolve(app.getPath('userData')).toLowerCase() !== want.toLowerCase()) { die('Could not switch to the test data folder. Refusing to start.'); return true; }
  } catch (e) { die('Could not set the test data folder: ' + e.message + '. Refusing to start.'); return true; }
  process.env.ELTARZY_TEST_MODE = '1';
  // Block all network except this computer (Chromium side) and http/https/fetch (Node side).
  app.commandLine.appendSwitch('host-resolver-rules', 'MAP * ~NOTFOUND , EXCLUDE localhost , EXCLUDE 127.0.0.1');
  // Fail closed, with one narrow escape hatch for tests: an explicit host allowlist.
  // Only the Stage 2 sync test uses it, to prove a copy of the data reaches the cloud.
  const allowHosts = String(process.env.ELTARZY_TEST_ALLOW_HOSTS || '')
    .split(',').map(x => x.trim().toLowerCase()).filter(Boolean);
  const isLocal = (h) => /^(localhost|127\.0\.0\.1|\[?::1\]?)$/i.test(String(h || ''))
    || allowHosts.includes(String(h || '').toLowerCase());
  for (const name of ['http', 'https']) {
    const m = require(name);
    for (const fn of ['request', 'get']) {
      const orig = m[fn];
      m[fn] = function (a, b, c) {
        let host = '';
        try { host = typeof a === 'string' ? new URL(a).hostname : (a && (a.hostname || a.host || (a.href && new URL(a.href).hostname))) || ''; } catch (e) {}
        if (!isLocal(String(host).split(':')[0])) throw new Error('TEST MODE: outside network blocked (' + host + ')');
        return orig.apply(this, arguments);
      };
    }
  }
  if (typeof global.fetch === 'function') {
    const of = global.fetch;
    global.fetch = (u, o) => { let h = ''; try { h = new URL(typeof u === 'string' ? u : (u.url || String(u))).hostname; } catch (e) {} if (!isLocal(h)) return Promise.reject(new Error('TEST MODE: outside network blocked (' + h + ')')); return of(u, o); };
  }
  app.on('web-contents-created', (_, wc) => {
    wc.on('did-finish-load', () => { wc.executeJavaScript("(function(){if(document.getElementById('__testbanner'))return;var d=document.createElement('div');d.id='__testbanner';d.textContent='TEST MODE - نسخة تجربة - لا واتساب ولا إنترنت';d.style.cssText='position:fixed;top:0;left:0;right:0;z-index:2147483647;background:#111;color:#fff;font:700 12px sans-serif;text-align:center;padding:3px;pointer-events:none';document.body.appendChild(d);})()").catch(() => {}); });
  });
  console.log('[TEST MODE] data dir:', app.getPath('userData'));
  return true;
})();
const path = require('path');
const { setupIpcHandlers, createBackup, copyBackupToExternal, saveWhatsAppMessage, deleteWhatsAppConversation, deleteWhatsAppMessage } = require('./database/db');
const {
  initWhatsAppManagerWithApp,
  setAppRef,
  ensureStarted,
  switchProvider,
  getActiveProvider,
  getActiveProviderSafe,
  getWhatsAppSettings,
  saveWhatsAppSettings,
  getTemplateMap,
  saveTemplateMap,
  sendTextMessage,
  syncTunnelUrlWithMeta,
} = require('./whatsapp/whatsapp-manager');
const {
  startWebhookServer,
  stopWebhookServer,
  getWebhookServerStatus,
  processIncomingWebhook,
} = require('./whatsapp/webhook-server');
const {
  startTunnel,
  stopTunnel,
  getTunnelStatus,
  restartTunnel,
} = require('./whatsapp/webhook-tunnel');
const {
  startWorkerTunnel,
  stopWorkerTunnel,
  restartWorkerTunnel,
  getWorkerTunnelStatus,
} = require('./worker-tunnel');
const { setupActivationIpc, getActivationStatus } = require('./activation');
const { startPerformanceManager, stopPerformanceManager } = require('./performance-manager');

let mainWindow = null;
let allowQuit = false;

async function initWebhookAndTunnel(db, win) {
  try {
    const settings = getWhatsAppSettings(db);
    const port = settings.webhook_port || 3000;
    const verifyToken = settings.webhook_verify_token || 'eltarzy_wa_token';

    const serverRes = await startWebhookServer({
      port,
      verifyToken,
      mainWindow: win,
      saveMessageFn: saveWhatsAppMessage
    });

    if (serverRes.success && settings.webhook_auto_tunnel !== 0) {
      startTunnel(port, win).then(tunnelStatus => {
        if (tunnelStatus && tunnelStatus.status === 'connected' && tunnelStatus.webhookUrl) {
          syncTunnelUrlWithMeta(tunnelStatus.webhookUrl).then(syncRes => {
            if (syncRes && syncRes.success) {
              logError('ðŸŽ¯ [Main] ØªÙ… ØªØ­Ø¯ÙŠØ« Ø±Ø§Ø¨Ø· Ø§Ù„Ù€ Webhook ÙÙŠ Meta ØªÙ„Ù‚Ø§Ø¦ÙŠØ§Ù‹: ' + tunnelStatus.webhookUrl);
              if (win && !win.isDestroyed()) {
                win.webContents.send('whatsapp:meta-synced', { success: true, url: tunnelStatus.webhookUrl });
              }
            } else {
              logError('âš ï¸ [Main] ÙØ´Ù„Øª Ù…Ø²Ø§Ù…Ù†Ø© Ø±Ø§Ø¨Ø· Ø§Ù„Ù†ÙÙ‚ Ù…Ø¹ Meta: ' + (syncRes ? syncRes.error : 'Ø®Ø·Ø£ ØºÙŠØ± Ù…Ø¹Ø±ÙˆÙ'));
              if (win && !win.isDestroyed()) {
                win.webContents.send('whatsapp:meta-synced', { success: false, error: syncRes ? syncRes.error : 'ØªØ¹Ø°Ø± Ø§Ù„ØªØ­Ù‚Ù‚ ÙÙŠ Meta' });
              }
            }
          }).catch(err => {
            if (win && !win.isDestroyed()) {
              win.webContents.send('whatsapp:meta-synced', { success: false, error: err.message });
            }
          });
        }
      }).catch(e => console.warn('[Tunnel] Warning:', e.message));
    }
  } catch (err) {
    console.error('[Main] Failed to initialize webhook/tunnel:', err.message);
  }
}

// After a verified QR scan: also send the "order ready" WhatsApp message to the customer (never in test mode).
async function sendReadyWhatsApp(db, r) {
  try {
    // logged before the test-mode guard so the trigger list stays provable in a test copy
    waTriggerLog('order_ready', { invoiceNumber: r && r.invoice_number });
    if (TEST_MODE) { console.log('[TEST MODE] ready message not sent for', r && r.invoice_number); return; }
    const row = db.prepare('SELECT c.name, c.phone, i.invoice_number FROM invoices i JOIN customers c ON c.id=i.customer_id WHERE i.id=?').get(r.id);
    if (!row || !row.phone || !String(row.phone).trim()) return;
    const provider = getActiveProviderSafe() || await ensureStarted();
    if (!provider) return;
    const st = await provider.getStatus();
    if (!st || !st.ready) return;
    waTriggerLog('order_ready', { phone: row.phone, invoiceNumber: row.invoice_number });
    await provider.sendMessage({ type: 'order_ready', phone: row.phone, payload: { phone: row.phone, customerName: row.name, invoiceNumber: row.invoice_number }, settings: getShopSettings() });
  } catch (e) { logError('[V14] ready whatsapp failed: ' + e.message); }
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 1024,
    minHeight: 700,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    },
    frame: true,
    titleBarStyle: 'default',
    backgroundColor: '#F0F2F7',  // Ø§Ù„Ù…Ø·Ø§Ø¨Ù‚Ø© Ø§Ù„ØªØ§Ù…Ø© Ù„Ù„ÙˆÙ† Ø®Ù„ÙÙŠØ© Ø§Ù„ØªØ·Ø¨ÙŠÙ‚ Ù„Ù…Ø­Ùˆ Ø£ÙŠ ÙˆÙ…ÙŠØ¶
    title: 'الترزي — نظام إدارة محل الترزي',
    ...(fs.existsSync(path.join(__dirname, 'assets', 'icon.png')) ? { icon: path.join(__dirname, 'assets', 'icon.png') } : {}),
    show: false  // Ù†Ø®ÙÙŠÙ‡Ø§ Ø­ØªÙ‰ ØªÙƒØªÙ…Ù„ Ù„Ù…Ù†Ø¹ Ø§Ù„ÙˆÙ…ÙŠØ¶
  });
  logError('BrowserWindow created.');

  // Ø¯Ø§Ø¦Ù…Ø§Ù‹ Ø§ÙØªØ­ ØµÙØ­Ø© Ø§Ù„Ø¯Ø®ÙˆÙ„ â€” Ø§Ù„Ø¯Ø§Ø´Ø¨ÙˆØ±Ø¯ ÙŠØªØ­ÙƒÙ… ÙÙŠ ÙˆØ¶Ø¹ Ø§Ù„ØªØ¬Ø±Ø¨Ø©/Ø§Ù„Ù‚Ø±Ø§Ø¡Ø© ÙÙ‚Ø·
  mainWindow.loadFile(path.join(__dirname, 'renderer', 'login.html'));

  let windowShown = false;
  mainWindow.once('ready-to-show', () => {
    if (!windowShown) {
      windowShown = true;
      mainWindow.show();
      mainWindow.maximize();
    }
  });

  // Fallback for Windows 7: Ø§Ù„Ø¥Ø¬Ø¨Ø§Ø± Ø¹Ù„Ù‰ Ø¥Ø¸Ù‡Ø§Ø± Ø§Ù„Ù†Ø§ÙØ°Ø© Ø¥Ø°Ø§ Ù„Ù… ÙŠÙØ·Ù„Ù‚ Ø§Ù„Ø­Ø¯Ø«
  setTimeout(() => {
    if (!windowShown && mainWindow) {
      windowShown = true;
      mainWindow.show();
      mainWindow.maximize();
    }
  }, 1500);

  mainWindow.webContents.once('did-finish-load', () => {
    // ØªØ£Ø®ÙŠØ± 5 Ø«ÙˆØ§Ù†Ù ÙÙ‚Ø· â€” ÙˆÙ‚Øª ÙƒØ§ÙÙ Ù„ØªØ³Ø¬ÙŠÙ„ Ø§Ù„Ø¯Ø®ÙˆÙ„
    setTimeout(() => {
      const { getDb } = require('./database/db');
      const db = getDb(app);
      try {
        const resolveCraftsmanApk = () => {
          try {
            const candidates = [
              path.join(app.getPath('userData'), 'El-Tarzy-Craftsman.apk'),
              path.join(process.resourcesPath || '', 'apk', 'El-Tarzy-Craftsman.apk'),
              path.join(__dirname, 'apk', 'El-Tarzy-Craftsman.apk')
            ];
            return candidates.find(f => f && fs.existsSync(f)) || null;
          } catch (e) { return null; }
        };
        global.__resolveCraftsmanApk = resolveCraftsmanApk;
        const apiPort = (() => { try { const r = db.prepare("SELECT value FROM app_config WHERE key='app_port'").get(); return parseInt(r && r.value) || 3737; } catch (e) { return 3737; } })();
        global.__v14Api = require('./api-server').startApiServer(db, {
          onNotify: (r) => { sendReadyWhatsApp(db, r); },
          onChat: (msg) => {
            try { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('app-chat:new-message', msg); } catch (e) {}
          },
          onCraftsmanInvoice: (info) => {
            try { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('craftsman:new-invoice', info); } catch (e) {}
            broadcastDataChanged('craftsman:invoice');
          },
          onDataChanged: (scope) => broadcastDataChanged(scope || 'craftsman:scan'),
          // تطبيق صاحب المحل بيعرض حالة السحابة والنسخة، من غير ما ياخد أي
          // صلاحية كتابة أو يوصل لحاجة في السيستم.
          ownerStatus: () => {
            try {
              return { cloud: global.__cloudSync ? global.__cloudSync.status() : null };
            } catch (e) { return { cloud: null }; }
          },
          port: apiPort,
          apkPath: resolveCraftsmanApk
        });
        // Auto-start Cloudflare Tunnel for the craftsman app so tailors work on
        // their own mobile data while the shop PC is running, and lose access the
        // instant the shop closes the app.
        if (!TEST_MODE) {
          const readCfg = (k, def = '') => { try { const r = db.prepare('SELECT value FROM app_config WHERE key=?').get(k); return r ? String(r.value || '') : def; } catch (e) { return def; } };
          const enabled = readCfg('worker_tunnel_enabled', '1') !== '0';
          if (enabled) {
            startWorkerTunnel(apiPort, {
              token: readCfg('worker_tunnel_token', ''),
              publicUrl: readCfg('worker_tunnel_url', ''),
              onStatus: (st) => {
                global.__workerTunnelUrl = st && st.status === 'connected' ? st.url : null;
                for (const w of BrowserWindow.getAllWindows()) {
                  if (!w.isDestroyed()) w.webContents.send('workerTunnel:status', st);
                }
              }
            }).then((st) => {
              global.__workerTunnelUrl = st && st.status === 'connected' ? st.url : null;
            }).catch((e) => console.warn('[WorkerTunnel] start failed:', e.message));
          }
        }
      } catch (e) { console.error('[V14] api server failed', e.message); }
      if (TEST_MODE) { console.log('[TEST MODE] WhatsApp, webhook and tunnel are disabled'); return; }
      // Not started here on purpose: the web_js provider launches Chrome, and it
      // used to open a browser window by itself on the shop screen. It starts on
      // the first send or when he opens the WhatsApp screen.
      setAppRef(app);
      initWebhookAndTunnel(db, mainWindow).catch(err => {
        logError('[Main] ÙØ´Ù„ ØªØ´ØºÙŠÙ„ Webhook/Tunnel: ' + err.message);
      });
    }, 5000);
  });

  // â”€â”€â”€ Graceful Shutdown â€” Backup Confirmation â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  mainWindow.webContents.on('console-message', (event, level, message, line, sourceId) => {
    console.log(`[Renderer] ${message}`);
  });

  mainWindow.on('close', (e) => {
    if (!allowQuit) {
      e.preventDefault();
      mainWindow.webContents.send('confirm-backup-before-quit');
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

// â”€â”€â”€ App Lifecycle â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// Ø¥Ø¹Ø§Ø¯Ø© ØªÙØ¹ÙŠÙ„ disableHardwareAcceleration Ù„Ù…Ù†Ø¹ Ø¸Ù‡ÙˆØ± ÙˆÙ…ÙŠØ¶ Ø§Ù„Ø¯ÙŠØ³ÙƒØªÙˆØ¨ Ø¹Ù†Ø¯ Ø§Ù„ØªÙ†Ù‚Ù„ ÙÙŠ ÙˆÙŠÙ†Ø¯ÙˆØ²
app.disableHardwareAcceleration();

// â”€â”€â”€ إعدادات الأداء + Windows 10 â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
app.commandLine.appendSwitch('no-sandbox');
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');

// ─── Live data ──────────────────────────────────────────────────────────────
// A screen reads the database once, when it opens. A scan by the craftsman, a
// pull from the cloud, or a save made on another screen used to leave the open
// screen showing old numbers until he left it and came back. Every write below
// now tells the open screens to re-read what they show.
function broadcastDataChanged(scope) {
  try {
    for (const w of BrowserWindow.getAllWindows()) {
      if (!w.isDestroyed()) w.webContents.send('data:changed', { scope: scope || 'all', at: Date.now() });
    }
  } catch (e) {}
}
global.__broadcastDataChanged = broadcastDataChanged;

const LIVE_WRITE_CHANNELS = new Set([
  'db:saveInvoice', 'db:updateInvoiceStatus', 'db:updateInvoiceTailor', 'db:payInvoiceRemaining',
  'db:reversePayment', 'db:run', 'db:deleteInvoice', 'db:addReturn', 'db:saveCustomer',
  'shift:start', 'shift:end',
  'v14:craftsmanPrice', 'v14:craftsmanDelete', 'v14:tailorGrant', 'v14:tailorRevoke'
]);
const _ipcHandleOriginal = ipcMain.handle.bind(ipcMain);
ipcMain.handle = (channel, fn) => _ipcHandleOriginal(channel, async (...args) => {
  const res = await fn(...args);
  if (LIVE_WRITE_CHANNELS.has(channel)) broadcastDataChanged(channel);
  return res;
});

app.whenReady().then(() => {
  setupIpcHandlers(ipcMain, app);
  setupActivationIpc(ipcMain, app);

  // ─── V15 cloud mirror: push/pull with Supabase ────────────────────────────
  try {
    const { getDb } = require('./database/db');
    // The shop's own WhatsApp is what carries the password-reset code, so the
    // sync loop is handed the sender the rest of the app already uses.
    const cloudSync = require('./cloud-sync').create(getDb(), {
      sendWhatsApp: (phone, text) => sendTextMessage(phone, text),
      onChat: (msg) => {
        try { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('app-chat:new-message', msg); } catch (e) {}
      }
    });
    global.__cloudSync = cloudSync;
    // One copy a day, without anyone pressing anything. Started after the sync
    // exists so the copy can leave the machine in the same breath.
    try { require('./database/db').startDailyBackup(); } catch (e) { console.error('[Backup] daily scheduler not started:', e.message); }
    // The live socket is the shop's ear: a customer message pulls itself in and
    // every open screen is told to redraw, so nobody refreshes by hand.
    cloudSync.onLiveChange = (payload) => {
      try {
        const p = payload || {};
        // «بيكتب…» is a hint, not a change: it goes straight to the open chat and
        // never causes a pull.
        if (p.type === 'typing' && p.who === 'customer') {
          for (const w of BrowserWindow.getAllWindows()) {
            if (!w.isDestroyed()) w.webContents.send('app-chat:typing', p);
          }
          return;
        }
      } catch (e) {}
      try {
        for (const w of BrowserWindow.getAllWindows()) {
          if (!w.isDestroyed()) w.webContents.send('sync:changed');
        }
      } catch (e) {}
    };
    ipcMain.handle('sync:status', () => cloudSync.status());
    ipcMain.handle('pay:pending', () => cloudSync.pendingPayments());
    ipcMain.handle('express:pending', () => cloudSync.expressRequests());
    ipcMain.handle('express:decide', async (_, invoiceCloudId, accept, percent) => {
      try { return await cloudSync.decideExpress(invoiceCloudId, accept, percent); }
      catch (e) { return { success: false, error: e.message }; }
    });
    ipcMain.handle('pay:confirm', async (_, invoiceCloudId) => {
      try {
        const res = await cloudSync.confirmPayment(invoiceCloudId);
        if (res && res.success) {
          for (const w of BrowserWindow.getAllWindows()) {
            if (!w.isDestroyed()) w.webContents.send('data:changed');
          }
        }
        return res;
      }
      catch (err) { return { success: false, error: err.message }; }
    });
    ipcMain.handle('pay:reject', async (_, invoiceCloudId, reason) => {
      try {
        const res = await cloudSync.rejectPayment(invoiceCloudId, reason);
        if (res && res.success) {
          for (const w of BrowserWindow.getAllWindows()) {
            if (!w.isDestroyed()) w.webContents.send('data:changed');
          }
        }
        return res;
      }
      catch (err) { return { success: false, error: err.message }; }
    });
    ipcMain.handle('customers:releasePhone', async (_, customerId) => {
      try { return await cloudSync.releasePhone(customerId); }
      catch (err) { return { success: false, error: err.message }; }
    });
    ipcMain.handle('sync:now', async () => {
      try { return { success: true, ...(await cloudSync.syncNow()) }; }
      catch (err) { return { success: false, error: err.message }; }
    });
    ipcMain.handle('sync:config:get', () => cloudSync.config());
    ipcMain.handle('sync:config:set', (_, patch) => {
      cloudSync.setConfig(patch || {});
      return cloudSync.status();
    });
    ipcMain.handle('sync:backfill', () => ({ success: true, queued: cloudSync.backfill() }));
    cloudSync.start();
  } catch (err) {
    logError('[sync] start failed: ' + (err && err.message ? err.message : err));
  }  // â† Ù†Ø¸Ø§Ù… Ø§Ù„ØªÙØ¹ÙŠÙ„
  createWindow();

  // Ø¨Ø¯Ø¡ Performance Manager Ø¨Ø¹Ø¯ Ø¥Ù†Ø´Ø§Ø¡ Ø§Ù„Ù†Ø§ÙØ°Ø©
  startPerformanceManager(__dirname);

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  stopPerformanceManager();
  stopWebhookServer();
  stopTunnel();
  stopWorkerTunnel();
  if (process.platform !== 'darwin') app.quit();
});

// â”€â”€â”€ Quit flow IPC handlers â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
ipcMain.on('quit-with-backup', async () => {
  try {
    await createBackup('تلقائي عند الخروج');
  } catch (e) {
    logError('Backup before quit failed: ' + e.message);
  }
  allowQuit = true;
  app.quit();
});

ipcMain.on('quit-without-backup', () => {
  allowQuit = true;
  app.quit();
});

ipcMain.on('cancel-quit', () => {
  // Do nothing â€” the quit was already prevented
});

// â”€â”€â”€ Navigation IPC â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
ipcMain.handle('navigate', async (_, page) => {
  if (!mainWindow) return;
  // A screen can be handed a query (customers.html?q=...): the query belongs to
  // the address, not to the file name. Left in the path it resolved to a file
  // called "customers.html?q=...", the load failed with ERR_FILE_NOT_FOUND and
  // the window sat on the error page.
  const target = String(page || '');
  const qAt = target.indexOf('?');
  const filePart = qAt === -1 ? target : target.slice(0, qAt);
  const search = qAt === -1 ? '' : target.slice(qAt);
  const pagePath = path.join(__dirname, 'renderer', filePart);
  // Paint the app's own background over the old screen before the new page
  // starts loading, so the switch never shows a white window or the desktop.
  try {
    await mainWindow.webContents.executeJavaScript(
      "(function(){try{if(document.getElementById('__navCurtain'))return;" +
      "var d=document.createElement('div');d.id='__navCurtain';" +
      "d.style.cssText='position:fixed;inset:0;z-index:2147483600;background:#F0F2F7';" +
      "document.documentElement.appendChild(d);}catch(e){}})()"
    );
  } catch (e) {}
  try {
    await mainWindow.loadFile(pagePath, search ? { search } : undefined);
  } catch (err) {
    // Never leave the cover over a screen that failed to open.
    try {
      await mainWindow.webContents.executeJavaScript(
        "(function(){try{var d=document.getElementById('__navCurtain');if(d)d.remove();}catch(e){}})()"
      );
    } catch (e) {}
    logError('[Main] navigate failed: ' + err.message);
  }
});

// â”€â”€â”€ Focus Recovery IPC (Windows keyboard fix) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
ipcMain.handle('window:requestFocus', () => {
  if (!mainWindow) return;
  if (process.platform === 'win32') {
    // Ø§Ù„Ø·Ø±ÙŠÙ‚Ø© Ø§Ù„Ø£ÙƒØ«Ø± ÙØ¹Ø§Ù„ÙŠØ© Ù„ÙÙƒ ØªØ¹Ù„ÙŠÙ‚ Ø§Ù„ÙƒÙŠØ¨ÙˆØ±Ø¯ ÙÙŠ ÙˆÙŠÙ†Ø¯ÙˆØ²
    mainWindow.blur();
    mainWindow.focus();
  } else {
    mainWindow.focus();
  }
  mainWindow.webContents.focus();
});

// â”€â”€â”€ Print IPC â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

// ─── Open Cash Drawer Helper & IPC ──────────────────────────────────────────
let lastDrawerKickTime = 0;
async function openCashDrawer() {
  const now = Date.now();
  if (now - lastDrawerKickTime < 1500) {
    return { success: true, message: 'تم فتح الدرج' };
  }
  lastDrawerKickTime = now;

  const fs = require('fs');
  const path = require('path');
  const { exec } = require('child_process');

  const psScriptContent = `# Open Cash Drawer via Windows Spooler API (RAW mode)
$ErrorActionPreference = "Stop"

$p = (Get-CimInstance Win32_Printer | Where-Object { $_.Default -eq $true }).Name
if (-not $p) {
    $p = (Get-CimInstance Win32_Printer | Select-Object -First 1).Name
}

if (-not $p) {
    Write-Error "No printer found on system."
    exit 1
}

$csharpSource = @'
using System;
using System.Runtime.InteropServices;

public class RawPrinterHelper {
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Ansi)]
    public class DOCINFOA {
        [MarshalAs(UnmanagedType.LPStr)] public string pDocName;
        [MarshalAs(UnmanagedType.LPStr)] public string pOutputFile;
        [MarshalAs(UnmanagedType.LPStr)] public string pDataType;
    }

    [DllImport("winspool.Drv", EntryPoint = "OpenPrinterA", SetLastError = true, CharSet = CharSet.Ansi, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
    public static extern bool OpenPrinter([MarshalAs(UnmanagedType.LPStr)] string szPrinter, out IntPtr hPrinter, IntPtr pd);

    [DllImport("winspool.Drv", EntryPoint = "ClosePrinter", SetLastError = true, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
    public static extern bool ClosePrinter(IntPtr hPrinter);

    [DllImport("winspool.Drv", EntryPoint = "StartDocPrinterA", SetLastError = true, CharSet = CharSet.Ansi, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
    public static extern bool StartDocPrinter(IntPtr hPrinter, Int32 level, [In, MarshalAs(UnmanagedType.LPStruct)] DOCINFOA di);

    [DllImport("winspool.Drv", EntryPoint = "EndDocPrinter", SetLastError = true, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
    public static extern bool EndDocPrinter(IntPtr hPrinter);

    [DllImport("winspool.Drv", EntryPoint = "StartPagePrinter", SetLastError = true, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
    public static extern bool StartPagePrinter(IntPtr hPrinter);

    [DllImport("winspool.Drv", EntryPoint = "EndPagePrinter", SetLastError = true, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
    public static extern bool EndPagePrinter(IntPtr hPrinter);

    [DllImport("winspool.Drv", EntryPoint = "WritePrinter", SetLastError = true, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
    public static extern bool WritePrinter(IntPtr hPrinter, IntPtr pBytes, Int32 dwCount, out Int32 dwWritten);

    public static bool SendBytes(string printerName, byte[] bytes) {
        IntPtr hPrinter = IntPtr.Zero;
        DOCINFOA di = new DOCINFOA { pDocName = "Open Drawer", pDataType = "RAW" };
        if (!OpenPrinter(printerName, out hPrinter, IntPtr.Zero)) return false;
        if (!StartDocPrinter(hPrinter, 1, di)) { ClosePrinter(hPrinter); return false; }
        if (!StartPagePrinter(hPrinter)) { EndDocPrinter(hPrinter); ClosePrinter(hPrinter); return false; }
        IntPtr pUnmanagedBytes = Marshal.AllocCoTaskMem(bytes.Length);
        Marshal.Copy(bytes, 0, pUnmanagedBytes, bytes.Length);
        int dwWritten = 0;
        bool success = WritePrinter(hPrinter, pUnmanagedBytes, bytes.Length, out dwWritten);
        Marshal.FreeCoTaskMem(pUnmanagedBytes);
        EndPagePrinter(hPrinter);
        EndDocPrinter(hPrinter);
        ClosePrinter(hPrinter);
        return success;
    }
}
'@

if (-not ([System.Management.Automation.PSTypeName]'RawPrinterHelper').Type) {
    Add-Type -TypeDefinition $csharpSource
}

# Single standard ESC/POS pulse (Pin 2: 50ms)
$drawerKickBytes = [byte[]]@(
    0x1B, 0x70, 0x00, 0x19, 0xFA
)

$res = [RawPrinterHelper]::SendBytes($p, $drawerKickBytes)
if ($res) {
    Write-Output "SUCCESS: $p"
} else {
    Write-Error "FAILED: $p"
    exit 1
}
`;

  try {
    const userDataPath = app.getPath('userData');
    const psScriptFile = path.join(userDataPath, 'open-drawer.ps1');
    fs.writeFileSync(psScriptFile, psScriptContent, 'utf8');

    return new Promise((resolve) => {
      const cmd = `powershell.exe -NoProfile -ExecutionPolicy Bypass -File "${psScriptFile}"`;
      exec(cmd, { timeout: 6000 }, (error, stdout, stderr) => {
        if (!error && stdout && stdout.includes('SUCCESS')) {
          console.log('[Drawer] ✅ تم إرسال نبضة فتح الدرج بنجاح عبر RAW Spooler:', stdout.trim());
          resolve({ success: true, message: 'تم فتح الدرج بنجاح', method: 'raw' });
        } else {
          console.warn('[Drawer] ⚠️ جاري تجربة فتح الدرج عبر الطباعة الصامتة...', error || stderr);
          if (mainWindow && !mainWindow.isDestroyed()) {
            try {
              mainWindow.webContents.print({
                silent: true,
                printBackground: false,
                color: false,
                margins: { marginType: 'none' }
              }, (printSuccess) => {
                if (printSuccess) {
                  resolve({ success: true, message: 'تم إرسال أمر فتح الدرج', method: 'print_fallback' });
                } else {
                  resolve({ success: false, error: 'تعذر إرسال أمر فتح الدرج للطابعة' });
                }
              });
            } catch (err) {
              resolve({ success: false, error: err.message });
            }
          } else {
            resolve({ success: false, error: error ? error.message : 'فشل الاتصال بالطابعة' });
          }
        }
      });
    });
  } catch (err) {
    return { success: false, error: err.message };
  }
}

ipcMain.handle('app:openCashDrawer', async () => {
  return await openCashDrawer();
});

ipcMain.handle('print:getPrinters', async () => {
  try {
    if (!mainWindow || mainWindow.isDestroyed()) return [];
    const list = await mainWindow.webContents.getPrintersAsync();
    return list.map(p => ({
      name: p.name,
      displayName: p.displayName || p.name,
      isDefault: !!p.isDefault
    }));
  } catch (e) {
    return [];
  }
});

async function printSlip(rawHtml, payload) {
  const html = rawHtml ? String(rawHtml) : '';
  if (!html) return { success: false, error: 'Empty receipt HTML' };

  // The page is drawn at the printer's safe width, not the paper's width: an
  // 80mm roll only prints about 72mm, so anything wider loses its right edge
  // whatever the Windows driver claims. receipt-doc.js owns those numbers so
  // the same ones can be measured afterwards.
  const geo = require('./receipt-doc').geometry(payload.paperWidthMM, payload.printWidthMM);
  const pageW = geo.pageW;
  const contentW = geo.contentW;
  const winW = geo.winW;

  const fontDir = path.join(__dirname, 'renderer', 'fonts').replace(/\\/g, '/');
  const docHtml = require('./receipt-doc').document(html, pageW, contentW, fontDir);

  const tmpFile = path.join(app.getPath('temp'), `eltarzy-receipt-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.html`);
  fs.writeFileSync(tmpFile, docHtml, 'utf8');

  let printWin = null;
  try {
    printWin = new BrowserWindow({
      show: false,
      width: winW,
      height: 800,
      useContentSize: true,
      backgroundColor: '#ffffff',
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        zoomFactor: 1.0
      }
    });

    await printWin.loadFile(tmpFile);
    printWin.webContents.setZoomFactor(1.0);
    printWin.webContents.setZoomLevel(0);

    // Wait for local fonts & all images (logo + QR) to finish decoding
    const measuredPx = await printWin.webContents.executeJavaScript(`
      (async () => {
        try { if (document.fonts && document.fonts.ready) await document.fonts.ready; } catch (e) {}
        const imgs = Array.from(document.querySelectorAll('img'));
        await Promise.all(imgs.map(img => img.complete ? Promise.resolve() : new Promise(res => {
          img.onload = res; img.onerror = res; setTimeout(res, 1500);
        })));
        await new Promise(r => setTimeout(r, 60));
        const root = document.getElementById('receiptRoot');
        return Math.ceil(root ? root.getBoundingClientRect().height : document.body.scrollHeight);
      })()
    `);

    const heightMM = Math.max(48, Math.ceil((Number(measuredPx || 320) / 96) * 25.4) + 5);

    // Inject exact @page size matching measured receipt slip height
    await printWin.webContents.insertCSS(`@page { size: ${pageW}mm ${heightMM}mm; margin: 0; }`);
    await new Promise(r => setTimeout(r, 40));

    const printOptions = {
      silent: true,
      printBackground: true,
      color: false,
      scaleFactor: 100,
      margins: { marginType: 'none' },
      pageSize: {
        width: pageW * 1000,
        height: heightMM * 1000
      }
    };

    const requestedPrinter = payload.deviceName ? String(payload.deviceName).trim() : '';
    if (requestedPrinter) {
      try {
        const printers = await printWin.webContents.getPrintersAsync();
        if (printers.some(p => p.name === requestedPrinter)) {
          printOptions.deviceName = requestedPrinter;
        }
      } catch (e) {}
    }

    const ok = await new Promise((resolve) => {
      printWin.webContents.print(printOptions, (success, failureReason) => {
        if (!success) console.error('[PrintReceipt] failed:', failureReason);
        resolve(!!success);
      });
    });

    return { success: ok, widthMM: pageW, heightMM };
  } catch (err) {
    console.error('[PrintReceipt] error:', err);
    return { success: false, error: err.message };
  } finally {
    if (printWin && !printWin.isDestroyed()) {
      try { printWin.close(); } catch (e) {}
    }
    setTimeout(() => { try { fs.unlinkSync(tmpFile); } catch (e) {} }, 2000);
  }
}

ipcMain.handle('print:receipt', (_, payload) => printSlip(payload && payload.html, payload || {}));

// The ruler slip: the shop prints it on real paper to see where the head stops,
// then sets the width in بيانات المحل to match. Same print path as the invoice.
ipcMain.handle('print:ruler', async (_, payload) => {
  const p = payload || {};
  const g = require('./receipt-doc').geometry(p.paperWidthMM, p.printWidthMM);
  return printSlip(require('./receipt-doc').rulerHTML(g.contentW, g.pageW), p);
});


ipcMain.handle('print', async (_, options) => {
  if (!mainWindow) return false;

  const printOptions = {
    silent: true,
    printBackground: false,
    color: false,
    scaleFactor: 100,
    margins: { marginType: 'none' },
    ...(options || {})
  };

  return new Promise((resolve) => {
    mainWindow.webContents.print(printOptions, (success, errorType) => {
      resolve(success);
    });
  });
});

// â”€â”€â”€ File Dialog IPC â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
ipcMain.handle('dialog:showSaveDialog', async (_, options) => {
  return dialog.showSaveDialog(mainWindow, options);
});

ipcMain.handle('dialog:showOpenDialog', async (_, options) => {
  return dialog.showOpenDialog(mainWindow, options);
});

// â”€â”€â”€ Print to PDF â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
ipcMain.handle('app:printToPDF', async (event, savePath) => {
  try {
    const win = BrowserWindow.fromWebContents(event.sender);
    const pdfBuffer = await win.webContents.printToPDF({
      printBackground: true,
      pageSize: 'A4',
      landscape: false,
      marginsType: 1  // 0=default, 1=no margin, 2=minimum
    });
    fs.writeFileSync(savePath, pdfBuffer);
    return { success: true, path: savePath };
  } catch (e) {
    return { success: false, error: e.message };
  }
});

ipcMain.handle('app:selectFolder', async () => {
  const res = await dialog.showOpenDialog(mainWindow, {
    properties: ['openDirectory'],
    title: 'Ø§Ø®ØªØ± Ù…Ø¬Ù„Ø¯ Ø­ÙØ¸ Ø§Ù„ØªÙ‚Ø§Ø±ÙŠØ±'
  });
  if (res.canceled || !res.filePaths.length) return { success: false };
  return { success: true, path: res.filePaths[0] };
});

// â”€â”€â”€ Open External Link â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
ipcMain.handle('shell:openExternal', (_, url) => {
  shell.openExternal(url);
});

ipcMain.handle('app:apkInfo', () => {
  try {
    const p = typeof global.__resolveCraftsmanApk === 'function' ? global.__resolveCraftsmanApk() : null;
    return { success: true, available: Boolean(p), path: p || '' };
  } catch (e) {
    return { success: false, available: false };
  }
});

ipcMain.handle('app:importApk', async () => {
  try {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'اختر ملف تطبيق الصنايعي (APK)',
      filters: [{ name: 'Android APK', extensions: ['apk'] }],
      properties: ['openFile']
    });
    if (res.canceled || !res.filePaths || !res.filePaths.length) return { success: false, canceled: true };
    const dst = path.join(app.getPath('userData'), 'El-Tarzy-Craftsman.apk');
    fs.copyFileSync(res.filePaths[0], dst);
    return { success: true, path: dst };
  } catch (e) {
    return { success: false, error: e.message };
  }
});

// â”€â”€â”€ Generate Daily Report PDF in hidden window & send via WhatsApp â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
ipcMain.handle('app:generateAndSendReport', async (_, { date, savePath, phone }) => {
  return new Promise((resolve) => {
    try {
      const reportWin = new BrowserWindow({
        width: 1200,
        height: 900,
        show: false,
        webPreferences: {
          preload: path.join(__dirname, 'preload.js'),
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: false
        }
      });

      const reportUrl = path.join(__dirname, 'renderer', 'daily-report.html');
      reportWin.loadFile(reportUrl);

      // انتظر اكتمال التحميل وتحديد التاريخ
      reportWin.webContents.on('did-finish-load', () => {
        // أرسل للـ renderer التاريخ المطلوب ثم انتظر علامة "جاهز للـ PDF"
        reportWin.webContents.executeJavaScript(`
          (async () => {
            try {
              document.getElementById('reportDate').value = '${date}';
              await loadDailyReport();
              enablePrintMode();
              await new Promise(r => setTimeout(r, 600));
              return 'ready';
            } catch(e) {
              return 'error:' + e.message;
            }
          })()
        `).then(async (result) => {
          if (result && result.startsWith('error:')) {
            reportWin.destroy();
            return resolve({ success: false, error: result });
          }

          try {
            const pdfBuffer = await reportWin.webContents.printToPDF({
              printBackground: true,
              pageSize: 'A4',
              landscape: false,
              marginsType: 1
            });
            fs.writeFileSync(savePath, pdfBuffer);
            reportWin.destroy();
            resolve({ success: true, path: savePath });
          } catch (pdfErr) {
            reportWin.destroy();
            resolve({ success: false, error: pdfErr.message });
          }
        }).catch((err) => {
          reportWin.destroy();
          resolve({ success: false, error: err.message });
        });
      });

      reportWin.webContents.on('did-fail-load', (e, code, desc) => {
        reportWin.destroy();
        resolve({ success: false, error: 'ÙØ´Ù„ ØªØ­Ù…ÙŠÙ„ ØµÙØ­Ø© Ø§Ù„ØªÙ‚Ø±ÙŠØ±: ' + desc });
      });

      // حد أقصى 30 ثانية
      setTimeout(() => {
        if (!reportWin.isDestroyed()) {
          reportWin.destroy();
          resolve({ success: false, error: 'انتهت مهلة توليد التقرير' });
        }
      }, 30000);

    } catch (e) {
      resolve({ success: false, error: e.message });
    }
  });
});

// â”€â”€â”€ App info â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
ipcMain.handle('app:getVersion', () => app.getVersion());
ipcMain.handle('app:getUserDataPath', () => app.getPath('userData'));

// â”€â”€â”€ Restart app (for backup restore) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
ipcMain.handle('app:restart', () => {
  app.relaunch();
  allowQuit = true;
  app.quit();
});

// â”€â”€â”€ Get logo as file:// URL â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
ipcMain.handle('app:getLogoPath', (_, logoDbPath) => {
  if (!logoDbPath) return null;
  if (fs.existsSync(logoDbPath)) {
    return `file://${logoDbPath.replace(/\\/g, '/')}`;
  }
  return null;
});

// â”€â”€â”€ Helper: جلب إعدادات المحل من قاعدة البيانات â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
function getShopSettings() {
  try {
    const { getDb } = require('./database/db');
    const db  = getDb(app);
    const row = db.prepare('SELECT * FROM company_settings WHERE id = 1').get();
    return row || {};
  } catch (e) {
    return {};
  }
}

function getAppDb() {
  const { getDb } = require('./database/db');
  return getDb(app);
}

// â”€â”€â”€ WhatsApp IPC â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

// حالة المزوّد النشط
ipcMain.handle('whatsapp:getStatus', async () => {
  try {
    const provider = getActiveProviderSafe();
    if (!provider) return { ready: false, statusType: 'idle', label: 'الواتساب متوقف — بيشتغل من هنا أو عند أول رسالة', hasQR: false };
    const status = await provider.getStatus();
    return { ...status, hasQR: status.needsQR || false };
  } catch (e) {
    return { ready: false, statusType: 'disconnected', label: e.message, hasQR: false };
  }
});

// Ø¬Ù„Ø¨ QR (Ù„Ù„ØªÙˆØ§ÙÙ‚ Ù…Ø¹ Ø§Ù„ÙƒÙˆØ¯ Ø§Ù„Ù‚Ø¯ÙŠÙ… ÙÙŠ preload)
ipcMain.handle('whatsapp:start', async () => {
  try { const p = await ensureStarted(); return { success: Boolean(p) }; }
  catch (e) { return { success: false, error: e.message }; }
});

ipcMain.handle('whatsapp:getQR', async () => {
  try {
    const provider = getActiveProviderSafe() || await ensureStarted();
    if (!provider) return { success: false, qr: null };
    const status = await provider.getStatus();
    if (status.needsQR && status.qrImage) {
      return { success: true, qr: status.qrImage };
    }
    return { success: false, qr: null };
  } catch {
    return { success: false, qr: null };
  }
});

// ─── Customer WhatsApp: exactly three events ────────────────────────────────
// Order received, waiting for pickup, delivered. The craftsman's work-start
// scan must never add a fourth: it writes an in-app notification only.
// Payment receipts (full_payment / partial_payment) are their own feature and
// are logged here but not part of the three order events.
const CUSTOMER_ORDER_EVENTS = new Set(['invoice_confirm', 'order_ready', 'order_delivered']);
function waTriggerLog(type, data) {
  try {
    const p = String((data && data.phone) || '');
    const inv = (data && (data.invoiceNumber || data.invoice_number)) || '-';
    console.log('[WA-TRIGGER] event=' + type + ' invoice=' + inv + ' phone=***' + p.slice(-4));
  } catch (e) {}
}
async function sendCustomerEvent(type, data) {
  waTriggerLog(type, data);
  if (!data || !data.phone) return { success: false, error: 'لا يوجد رقم هاتف للعميل' };
  if (type !== 'full_payment' && type !== 'partial_payment' && !CUSTOMER_ORDER_EVENTS.has(type)) {
    console.log('[WA-BLOCKED] event=' + type + ' is not one of the three order messages');
    return { success: false, error: 'نوع الرسالة غير مسموح' };
  }
  try {
    await ensureStarted();
    return await getActiveProvider().sendMessage({ type, phone: data.phone, payload: data, settings: getShopSettings() });
  } catch (e) { return { success: false, error: e.message }; }
}

// Ø¥Ø±Ø³Ø§Ù„ Ù†ØµÙŠ Ø­Ø± (legacy â€” Ù„Ù„ØªÙˆØ§ÙÙ‚ Ù…Ø¹ Ø§Ù„ÙƒÙˆØ¯ Ø§Ù„Ù‚Ø¯ÙŠÙ…)
ipcMain.handle('whatsapp:send', async (_, phone, message) => {
  await ensureStarted();
  const manager = require('./whatsapp/whatsapp-manager');
  return await manager.enqueueMessage(phone, 'custom', { customText: message }, true);
});

ipcMain.handle('whatsapp:sendFile', async (_, phone, caption, filePath, extraData) => {
  await ensureStarted();
  const manager = require('./whatsapp/whatsapp-manager');
  return await manager.sendFile(phone, caption, filePath, extraData);
});

// ØªØ£ÙƒÙŠØ¯ Ø§Ù„ÙØ§ØªÙˆØ±Ø© Ø¹Ù†Ø¯ Ø§Ù„Ø­ÙØ¸
ipcMain.handle('whatsapp:sendInvoiceConfirm', async (_, data) => {
  return await sendCustomerEvent('invoice_confirm', data);
});

// الطلب جاهز للاستلام
ipcMain.handle('whatsapp:sendOrderReady', async (_, data) => {
  return await sendCustomerEvent('order_ready', data);
});

// تم التسليم
ipcMain.handle('whatsapp:sendDelivered', async (_, data) => {
  return await sendCustomerEvent('order_delivered', data);
});

// تسديد كامل + تسليم
ipcMain.handle('whatsapp:sendDeliveredWithFullPayment', async (_, data) => {
  return await sendCustomerEvent('full_payment', data);
});

// Ø¯ÙØ¹Ø© Ø¬Ø²Ø¦ÙŠØ©
ipcMain.handle('whatsapp:sendPartialPayment', async (_, data) => {
  return await sendCustomerEvent('partial_payment', data);
});

// Ø³Ø¯Ø§Ø¯ ÙƒØ§Ù…Ù„ Ø¨Ø¯ÙˆÙ† ØªØ³Ù„ÙŠÙ… (Ù†ÙØ³ Ù†ÙˆØ¹ full_payment)
ipcMain.handle('whatsapp:sendFullPayment', async (_, data) => {
  return await sendCustomerEvent('full_payment', data);
});

// Ù‚Ø·Ø¹ Ø§ØªØµØ§Ù„ Web.js (Ù„Ù„ØªÙˆØ§ÙÙ‚ Ù…Ø¹ Ø§Ù„ÙƒÙˆØ¯ Ø§Ù„Ù‚Ø¯ÙŠÙ…)
ipcMain.handle('whatsapp:disconnect', async () => {
  try {
    const provider = getActiveProviderSafe();
    if (!provider) return { success: false, error: 'لا يوجد مزوّد نشط' };
    await provider.destroy();
    return { success: true };
  } catch (e) {
    return { success: false, error: e.message };
  }
});

// â”€â”€â”€ إعدادات الواتساب (Multi-Provider) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

// جلب إعدادات المزوّد الحالية
ipcMain.handle('whatsapp:getSettings', () => {
  try {
    const db = getAppDb();
    const settings = getWhatsAppSettings(db);
    return {
      success: true,
      data: {
        ...settings,
        has_token: !!(settings.wa_access_token || settings.wa_access_token_plain),
        wa_access_token_plain: settings.wa_access_token_plain || null
      }
    };
  } catch (e) {
    return { success: false, error: e.message };
  }
});

// Ø­ÙØ¸ Ø§Ù„Ø¥Ø¹Ø¯Ø§Ø¯Ø§Øª ÙˆØ§Ù„ØªØ¨Ø¯ÙŠÙ„ Ø¨ÙŠÙ† Ø§Ù„Ù…Ø²ÙˆÙ‘Ø¯ÙŠÙ†
ipcMain.handle('whatsapp:saveSettings', async (_, newSettings) => {
  try {
    const db = getAppDb();
    // Ø­ÙØ¸ Ø§Ù„Ø¥Ø¹Ø¯Ø§Ø¯Ø§Øª ÙÙŠ DB Ø£ÙˆÙ„Ø§Ù‹
    const oldSettings = getWhatsAppSettings(db);
    if (!newSettings.wa_access_token_plain && oldSettings.wa_access_token_plain) {
      newSettings.wa_access_token_plain = oldSettings.wa_access_token_plain;
    }
    if (!newSettings.wa_phone_number_id && oldSettings.wa_phone_number_id) {
      newSettings.wa_phone_number_id = oldSettings.wa_phone_number_id;
    }
    saveWhatsAppSettings(db, newSettings);
    // Ø§Ù„ØªØ¨Ø¯ÙŠÙ„ Ù„Ù„Ù…Ø²ÙˆÙ‘Ø¯ Ø§Ù„Ø¬Ø¯ÙŠØ¯ Ù…Ø¹ Rollback ØªÙ„Ù‚Ø§Ø¦ÙŠ Ø¹Ù†Ø¯ Ø§Ù„ÙØ´Ù„
    const result = await switchProvider(newSettings.provider, newSettings, db, app);
    if (!result.success) {
      // Ø£Ø¹ÙØ¯ Ø§Ù„Ø¥Ø¹Ø¯Ø§Ø¯Ø§Øª Ø§Ù„Ù‚Ø¯ÙŠÙ…Ø© ÙÙŠ DB
      const oldSettings = getWhatsAppSettings(db);
      saveWhatsAppSettings(db, oldSettings);
    } else {
      initWebhookAndTunnel(db, mainWindow).catch(e => console.warn('[Main] Webhook restart error:', e.message));
    }
    return result;
  } catch (e) {
    return { success: false, error: e.message };
  }
});

// Ø§Ø®ØªØ¨Ø§Ø± Ø§Ù„Ø§ØªØµØ§Ù„ Ø¨Ù€ Cloud API â€” GET ÙÙ‚Ø·ØŒ Ø¨Ø¯ÙˆÙ† Ø±Ø³Ø§Ù„Ø©
ipcMain.handle('whatsapp:testConnection', async (_, cfg) => {
  try {
    const CloudAPIProvider = require('./whatsapp/providers/cloud-api-provider');
    const tempProvider = new CloudAPIProvider();
    const db = getAppDb();
    const saved = getWhatsAppSettings(db);
    const token = cfg.wa_access_token_plain || saved?.wa_access_token_plain;
    const phoneId = cfg.wa_phone_number_id || saved?.wa_phone_number_id;
    return await tempProvider.testConnection({
      phoneNumberId: phoneId,
      accessToken:   token,
      apiVersion:    cfg.wa_api_version || saved?.wa_api_version || 'v20.0',
    });
  } catch (e) {
    return { success: false, error: e.message };
  }
});

// جلب خريطة القوالب
ipcMain.handle('whatsapp:getTemplates', () => {
  try {
    const db = getAppDb();
    const map = getTemplateMap(db);
    return { success: true, data: map };
  } catch (e) {
    return { success: false, error: e.message };
  }
});

// Ø­ÙØ¸ Ø®Ø±ÙŠØ·Ø© Ø§Ù„Ù‚ÙˆØ§Ù„Ø¨
ipcMain.handle('whatsapp:saveTemplates', (_, templateMap) => {
  try {
    const db = getAppDb();
    saveTemplateMap(db, templateMap);
    // تحديث الـ provider النشط بخريطة القوالب الجديدة
    const provider = getActiveProviderSafe();
    if (provider && typeof provider.updateTemplateMap === 'function') {
      provider.updateTemplateMap(getTemplateMap(db));
    }
    return { success: true };
  } catch (e) {
    return { success: false, error: e.message };
  }
});

// Ø§Ù„ØªØ­Ù‚Ù‚ Ù…Ù† Ø§Ù„Ù‚ÙˆØ§Ù„Ø¨: Ø¬Ù„Ø¨ Ø§Ù„Ù‚ÙˆØ§Ù„Ø¨ Ø§Ù„ÙØ¹Ù„ÙŠØ© Ù…Ù† Meta ÙˆÙ…Ù‚Ø§Ø±Ù†ØªÙ‡Ø§ Ø¨Ø§Ù„Ø¥Ø¹Ø¯Ø§Ø¯Ø§Øª Ø§Ù„Ù…Ø­Ù„ÙŠØ©
ipcMain.handle('whatsapp:verifyTemplates', async (_, cfg) => {
  try {
    const CloudAPIProvider = require('./whatsapp/providers/cloud-api-provider');
    const tempProvider = new CloudAPIProvider();

    // Ø¨Ù†Ø§Ø¡ Ø§Ù„Ù€ config â€” Ù†Ø³ØªØ®Ø¯Ù… Access Token Ø§Ù„Ù…ÙÙ…Ø±ÙŽÙ‘Ø± Ø£Ùˆ Ø§Ù„Ù…ÙØ®Ø²ÙŽÙ‘Ù†
    const db = getAppDb();
    const saved = getWhatsAppSettings(db);
    const accessToken = cfg?.wa_access_token_plain || saved?.wa_access_token_plain;
    const businessAccountId = cfg?.wa_business_account_id || saved?.wa_business_account_id;
    const phoneNumberId = cfg?.wa_phone_number_id || saved?.wa_phone_number_id;
    const apiVersion = cfg?.wa_api_version || saved?.wa_api_version || 'v20.0';

    if (!accessToken) {
      return { success: false, error: 'يرجى إدخال Access Token وحفظ الإعدادات أولاً' };
    }
    if (!businessAccountId) {
      return { success: false, error: 'يرجى إدخال WhatsApp Business Account ID في الإعدادات لاستخدام ميزة جلب القوالب' };
    }

    // Ø¬Ù„Ø¨ Ø§Ù„Ù‚ÙˆØ§Ù„Ø¨ Ø§Ù„ÙØ¹Ù„ÙŠØ© Ù…Ù† Meta
    const metaTemplates = await tempProvider.fetchAccountTemplates({
      accessToken, businessAccountId, phoneNumberId, apiVersion,
    });

    // بناء خريطة للبحث السريع: { "template_name_ar": ["ar_EG", ...] }
    const metaMap = {};
    for (const tpl of metaTemplates) {
      const name = tpl.name.toLowerCase();
      if (!metaMap[name]) metaMap[name] = [];
      metaMap[name].push({ language: tpl.language, status: tpl.status });
    }

    // مقارنة مع الإعدادات المحلية
    const localTemplates = getTemplateMap(db);
    const results = [];

    for (const [logicalKey, localInfo] of Object.entries(localTemplates)) {
      if (!localInfo.actual_template_name) {
        results.push({ logicalKey, status: 'empty', message: 'لم يتم ربط هذا القالب بعد' });
        continue;
      }

      const localName = localInfo.actual_template_name.trim().toLowerCase();
      const localLang = (localInfo.language_code || 'ar_EG').trim().toLowerCase();

      const metaVersions = metaMap[localName];

      if (!metaVersions) {
        results.push({
          logicalKey,
          actual_template_name: localInfo.actual_template_name,
          language_code: localInfo.language_code,
          status: 'name_not_found',
          message: '❌ اسم القالب "' + localInfo.actual_template_name + '" غير موجود على حساب Meta',
        });
      } else {
        // الاسم موجود — نتحقق من اللغة
        const langMatch = metaVersions.find(v => v.language.toLowerCase() === localLang);
        if (!langMatch) {
          const availableLangs = metaVersions.map(v => v.language).join(', ');
          results.push({
            logicalKey,
            actual_template_name: localInfo.actual_template_name,
            language_code: localInfo.language_code,
            status: 'lang_mismatch',
            message: '⚠️ اسم القالب "' + localInfo.actual_template_name + '" موجود لكن كود اللغة المُدخَل "' + localInfo.language_code + '" غير صحيح — الأكواد المتاحة على Meta: ' + availableLangs,
            availableLangs,
          });
        } else {
          results.push({
            logicalKey,
            actual_template_name: localInfo.actual_template_name,
            language_code: localInfo.language_code,
            status: langMatch.status === 'APPROVED' ? 'ok' : 'not_approved',
            message: langMatch.status === 'APPROVED'
              ? '✅ القالب "' + localInfo.actual_template_name + '" مطابق ومعتمد'
              : '⚠️ القالب "' + localInfo.actual_template_name + '" موجود لكن حالته "' + langMatch.status + '" (غير معتمد بعد)',
          });
        }
      }
    }

    return {
      success: true,
      data: {
        results,
        metaTemplatesCount: metaTemplates.length,
      },
    };
  } catch (e) {
    return { success: false, error: e.message };
  }
});

// â”€â”€â”€ إرسال واستقبال رسائل الشات والـ Webhook â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

// إرسال رسالة نصية حرة لشات العميل
ipcMain.handle('whatsapp:sendChatMessage', async (_, phone, text) => {
  try {
    await ensureStarted();
    return await sendTextMessage(phone, text);
  } catch (e) {
    return { success: false, error: e.message };
  }
});

// Ù…Ø¹Ù„ÙˆÙ…Ø§Øª Ø­Ø§Ù„Ø© Ø§Ù„Ù€ Webhook ÙˆØ§Ù„Ù†ÙÙ‚
ipcMain.handle('whatsapp:getWebhookInfo', () => {
  try {
    const db = getAppDb();
    const settings = getWhatsAppSettings(db);
    const serverStatus = getWebhookServerStatus();
    const tunnelStatus = getTunnelStatus();
    return {
      success: true,
      data: {
        server: serverStatus,
        tunnel: tunnelStatus,
        settings: {
          port: settings.webhook_port || 3000,
          verifyToken: settings.webhook_verify_token || 'eltarzy_wa_token',
          customUrl: settings.webhook_custom_url || '',
          autoTunnel: settings.webhook_auto_tunnel !== 0,
          provider: settings.provider
        }
      }
    };
  } catch (e) {
    return { success: false, error: e.message };
  }
});

// Ø¥Ø¹Ø§Ø¯Ø© ØªØ´ØºÙŠÙ„ Ø§Ù„Ù†ÙÙ‚ ÙŠØ¯ÙˆÙŠØ§Ù‹
ipcMain.handle('whatsapp:restartTunnel', async () => {
  try {
    const db = getAppDb();
    const settings = getWhatsAppSettings(db);
    const port = settings.webhook_port || 3000;
    const res = await restartTunnel(port, mainWindow);
    if (res && res.status === 'connected' && res.webhookUrl) {
      syncTunnelUrlWithMeta(res.webhookUrl).then(syncRes => {
        if (syncRes && syncRes.success) {
          logError('ðŸŽ¯ [Main] ØªÙ… ØªØ­Ø¯ÙŠØ« Ø±Ø§Ø¨Ø· Ø§Ù„Ù€ Webhook ÙÙŠ Meta ØªÙ„Ù‚Ø§Ø¦ÙŠØ§Ù‹ Ø¨Ø¹Ø¯ Ø¥Ø¹Ø§Ø¯Ø© Ø§Ù„ØªØ´ØºÙŠÙ„: ' + res.webhookUrl);
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('whatsapp:meta-synced', { success: true, url: res.webhookUrl });
          }
        } else {
          logError('âš ï¸ [Main] ÙØ´Ù„Øª Ù…Ø²Ø§Ù…Ù†Ø© Ø±Ø§Ø¨Ø· Ø§Ù„Ù†ÙÙ‚ Ù…Ø¹ Meta Ø¨Ø¹Ø¯ Ø¥Ø¹Ø§Ø¯Ø© Ø§Ù„ØªØ´ØºÙŠÙ„: ' + (syncRes ? syncRes.error : 'Ø®Ø·Ø£ ØºÙŠØ± Ù…Ø¹Ø±ÙˆÙ'));
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('whatsapp:meta-synced', { success: false, error: syncRes ? syncRes.error : 'ØªØ¹Ø°Ø± Ø§Ù„ØªØ­Ù‚Ù‚ ÙÙŠ Meta' });
          }
        }
      }).catch(err => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('whatsapp:meta-synced', { success: false, error: err.message });
        }
      });
    }
    return { success: true, data: res };
  } catch (e) {
    return { success: false, error: e.message };
  }
});

// Ù…Ø²Ø§Ù…Ù†Ø© ÙŠØ¯ÙˆÙŠØ© Ø£Ùˆ ÙÙˆØ±ÙŠØ© Ù…Ø¹ Meta Graph API
// ─── Worker App Cloudflare Tunnel IPC ─────────────────────────────────────────
ipcMain.handle('workerTunnel:status', () => {
  try { return { success: true, data: getWorkerTunnelStatus() }; }
  catch (err) { return { success: false, error: err.message }; }
});

ipcMain.handle('workerTunnel:configGet', () => {
  try {
    const db = getAppDb();
    const readCfg = (k, def = '') => { try { const r = db.prepare('SELECT value FROM app_config WHERE key=?').get(k); return r ? String(r.value || '') : def; } catch (e) { return def; } };
    return {
      success: true,
      data: {
        enabled: readCfg('worker_tunnel_enabled', '1') !== '0',
        token: readCfg('worker_tunnel_token', ''),
        publicUrl: readCfg('worker_tunnel_url', ''),
        status: getWorkerTunnelStatus()
      }
    };
  } catch (err) { return { success: false, error: err.message }; }
});

ipcMain.handle('workerTunnel:configSet', async (_, patch) => {
  try {
    const db = getAppDb();
    const p = patch || {};
    const up = db.prepare('INSERT INTO app_config (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
    const enabled = p.enabled !== false;
    const token = String(p.token || '').trim();
    const publicUrl = String(p.publicUrl || '').trim().replace(/\/+$/, '');
    up.run('worker_tunnel_enabled', enabled ? '1' : '0');
    up.run('worker_tunnel_token', token);
    up.run('worker_tunnel_url', publicUrl);

    if (!enabled) {
      global.__workerTunnelUrl = null;
      return { success: true, data: stopWorkerTunnel() };
    }
    const apiPort = (() => { try { const r = db.prepare("SELECT value FROM app_config WHERE key='app_port'").get(); return parseInt(r && r.value) || 3737; } catch (e) { return 3737; } })();
    const st = await restartWorkerTunnel(apiPort, {
      token,
      publicUrl,
      onStatus: (s) => {
        global.__workerTunnelUrl = s && s.status === 'connected' ? s.url : null;
        for (const w of BrowserWindow.getAllWindows()) {
          if (!w.isDestroyed()) w.webContents.send('workerTunnel:status', s);
        }
      }
    });
    global.__workerTunnelUrl = st && st.status === 'connected' ? st.url : null;
    return { success: true, data: st };
  } catch (err) { return { success: false, error: err.message }; }
});

ipcMain.handle('workerTunnel:restart', async () => {
  try {
    const db = getAppDb();
    const readCfg = (k, def = '') => { try { const r = db.prepare('SELECT value FROM app_config WHERE key=?').get(k); return r ? String(r.value || '') : def; } catch (e) { return def; } };
    const apiPort = parseInt(readCfg('app_port', '3737'), 10) || 3737;
    const st = await restartWorkerTunnel(apiPort, {
      token: readCfg('worker_tunnel_token', ''),
      publicUrl: readCfg('worker_tunnel_url', ''),
      onStatus: (s) => {
        global.__workerTunnelUrl = s && s.status === 'connected' ? s.url : null;
        for (const w of BrowserWindow.getAllWindows()) {
          if (!w.isDestroyed()) w.webContents.send('workerTunnel:status', s);
        }
      }
    });
    global.__workerTunnelUrl = st && st.status === 'connected' ? st.url : null;
    return { success: true, data: st };
  } catch (err) { return { success: false, error: err.message }; }
});

function resolveHotspotScript(filename) {
  const candidates = [];
  if (app && app.isPackaged && process.resourcesPath) {
    candidates.push(path.join(process.resourcesPath, 'scripts', filename));
  }
  candidates.push(path.join(__dirname, 'scripts', filename));
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

function detectHotspotAdapter() {
  try {
    const os = require('os');
    const nets = os.networkInterfaces();
    for (const [alias, addrs] of Object.entries(nets)) {
      for (const a of (addrs || [])) {
        if (a && a.family === 'IPv4' && a.address === '192.168.137.1') {
          return { active: true, ip: '192.168.137.1', alias };
        }
      }
    }
  } catch (e) {}
  return { active: false, ip: '192.168.137.1', alias: null };
}

function runElevatedHotspotScript(filename) {
  return new Promise((resolve) => {
    const scriptPath = resolveHotspotScript(filename);
    if (!scriptPath) {
      return resolve({ success: false, error: 'ملف الإعداد غير موجود داخل البرنامج: ' + filename });
    }
    const { execFile } = require('child_process');
    const safePath = scriptPath.replace(/'/g, "''");
    const cmd = "$p = Start-Process powershell.exe -Verb RunAs -Wait -PassThru -ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-File','" + safePath + "'); exit $p.ExitCode";
    execFile('powershell.exe', ['-NoProfile', '-Command', cmd], { windowsHide: true }, (err, stdout, stderr) => {
      if (err) {
        const code = err.code;
        if (code === 1) {
          return resolve({ success: false, error: 'شغّل Windows Mobile Hotspot (الهوت سبوت) من إعدادات ويندوز الأول وبعدين اضغط الزر تاني' });
        }
        return resolve({ success: false, error: 'تم إلغاء الإذن أو حدث خطأ أثناء تطبيق القفل' });
      }
      resolve({ success: true, scriptPath });
    });
  });
}

ipcMain.handle('workerTunnel:hotspotStatus', () => {
  try {
    const db = getAppDb();
    const r = db.prepare("SELECT value FROM app_config WHERE key='app_port'").get();
    const port = parseInt((r && r.value) || '3737', 10) || 3737;
    const hs = detectHotspotAdapter();
    return {
      success: true,
      data: {
        ...hs,
        port,
        workerUrl: `http://192.168.137.1:${port}/worker.html`
      }
    };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('workerTunnel:lockHotspot', async () => {
  const hs = detectHotspotAdapter();
  if (!hs.active) {
    return { success: false, error: 'الهوت سبوت (Mobile Hotspot) مش شغال حالياً — شغّله من إعدادات ويندوز الأول وبعدين اضغط هنا' };
  }
  return await runElevatedHotspotScript('lock-workers-hotspot.ps1');
});

ipcMain.handle('workerTunnel:unlockHotspot', async () => {
  return await runElevatedHotspotScript('unlock-workers-hotspot.ps1');
});

ipcMain.handle('whatsapp:syncMetaWebhook', async (_, url) => {
  try {
    const targetUrl = url || getTunnelStatus()?.webhookUrl;
    if (!targetUrl) return { success: false, error: 'Ù„Ø§ ÙŠÙˆØ¬Ø¯ Ø±Ø§Ø¨Ø· Ù†ÙÙ‚ Ù†Ø´Ø· Ù„Ù„Ù…Ø²Ø§Ù…Ù†Ø©' };
    const res = await syncTunnelUrlWithMeta(targetUrl);
    if (res && res.success && mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('whatsapp:meta-synced', { success: true, url: targetUrl });
    }
    return res;
  } catch (e) {
    return { success: false, error: e.message };
  }
});

// Ø­Ø°Ù Ù…Ø­Ø§Ø¯Ø«Ø© ÙˆØ§ØªØ³Ø§Ø¨ ÙƒØ§Ù…Ù„Ø©
ipcMain.handle('whatsapp:deleteConversation', async (_, phone) => {
  return deleteWhatsAppConversation(phone);
});

// Ø­Ø°Ù Ø±Ø³Ø§Ù„Ø© ÙˆØ§Ø­Ø¯Ø©
ipcMain.handle('whatsapp:deleteMessage', async (_, id) => {
  return deleteWhatsAppMessage(id);
});

// اختبار استقبال رسالة تجريبية (Ping Test)
ipcMain.handle('whatsapp:testWebhookPing', (_, testPhone) => {
  try {
    const phone = testPhone || '201000000000';
    processIncomingWebhook({
      object: 'whatsapp_business_account',
      entry: [{
        changes: [{
          field: 'messages',
          value: {
            messaging_product: 'whatsapp',
            contacts: [{ profile: { name: 'عميل تجريبي' }, wa_id: phone }],
            messages: [{
              from: phone,
              id: 'test_' + Date.now(),
              type: 'text',
              text: { body: 'مرحباً! هذا اختبار فوري لاستقبال رسائل الواتساب بنجاح 🚀' }
            }]
          }
        }]
      }]
    });
    return { success: true };
  } catch (e) {
    return { success: false, error: e.message };
  }
});


// ─── جلب التسجيل الصوتي من Meta Graph API وتحويله لـ base64 ─────────────────
ipcMain.handle('whatsapp:fetchAudio', async (_, mediaId) => {
  try {
    const { fetchAudioAsBase64 } = require('./whatsapp/whatsapp-manager');
    return await fetchAudioAsBase64(mediaId);
  } catch (e) {
    return { success: false, error: e.message };
  }
});

// جلب أي ميديا (صور، تسجيلات، مستندات) كـ base64 مع كاش محلي
ipcMain.handle('whatsapp:fetchMedia', async (_, mediaId) => {
  try {
    const { fetchMediaAsBase64 } = require('./whatsapp/whatsapp-manager');
    return await fetchMediaAsBase64(mediaId);
  } catch (e) {
    return { success: false, error: e.message };
  }
});

// فتح ملف الميديا في المشغل الافتراضي للويندوز (Photos, Media Player, VLC)
ipcMain.handle('whatsapp:openMediaFile', async (_, mediaIdOrPath) => {
  try {
    const fs = require('fs');
    let filePath = mediaIdOrPath;
    if (!fs.existsSync(filePath)) {
      const { getMediaFilePath } = require('./whatsapp/whatsapp-manager');
      filePath = getMediaFilePath(mediaIdOrPath);
    }
    if (!filePath || !fs.existsSync(filePath)) {
      const { fetchMediaAsBase64 } = require('./whatsapp/whatsapp-manager');
      const fetchRes = await fetchMediaAsBase64(mediaIdOrPath);
      if (fetchRes.success && fetchRes.filePath && fs.existsSync(fetchRes.filePath)) {
        filePath = fetchRes.filePath;
      } else {
        return { success: false, error: 'الملف غير متوفر على جهازك بعد' };
      }
    }
    const openErr = await shell.openPath(filePath);
    if (openErr) {
      return { success: false, error: openErr };
    }
    return { success: true, filePath };
  } catch (e) {
    return { success: false, error: e.message };
  }
});

// حفظ الملف على الجهاز في مجلد يختاره المستخدم
ipcMain.handle('whatsapp:saveMediaFileAs', async (_, { mediaId, defaultName }) => {
  try {
    const fs = require('fs');
    const path = require('path');
    const { getMediaFilePath, fetchMediaAsBase64 } = require('./whatsapp/whatsapp-manager');
    let srcPath = getMediaFilePath(mediaId);
    if (!srcPath || !fs.existsSync(srcPath)) {
      const fetchRes = await fetchMediaAsBase64(mediaId);
      if (fetchRes.success && fetchRes.filePath && fs.existsSync(fetchRes.filePath)) {
        srcPath = fetchRes.filePath;
      } else {
        return { success: false, error: 'تعذر العثور على الملف لحفظه' };
      }
    }
    const ext = path.extname(srcPath);
    const saveName = defaultName ? (defaultName.includes('.') ? defaultName : defaultName + ext) : ('whatsapp_' + mediaId + ext);
    const result = await dialog.showSaveDialog(mainWindow, {
      title: 'حفظ الملف',
      defaultPath: saveName,
    });
    if (result.canceled || !result.filePath) {
      return { success: false, canceled: true };
    }
    fs.copyFileSync(srcPath, result.filePath);
    return { success: true, savedPath: result.filePath };
  } catch (e) {
    return { success: false, error: e.message };
  }
});
