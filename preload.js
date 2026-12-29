'use strict';

const { contextBridge, ipcRenderer } = require('electron');

// ─── Navigation paint guard ────────────────────────────────────────────────
// Every screen change is a real page load. Until the new page's own CSS lands,
// the window had nothing to paint: it went white and the desktop showed
// through, which reads as the program closing. This runs before any page
// script, so the very first frame is already the app's own background, and the
// cover the main process dropped over the old screen is lifted only once the
// new page has something to show.
(function navPaintGuard() {
  try {
    const style = document.createElement('style');
    style.id = '__navBase';
    style.textContent = 'html{background:#F0F2F7!important}';
    (document.head || document.documentElement).appendChild(style);
  } catch (e) {}
  const lift = () => {
    try {
      const cover = document.getElementById('__navCurtain');
      if (cover) cover.remove();
      window.__navCurtain = null;
    } catch (e) {}
  };
  window.addEventListener('load', () => setTimeout(lift, 60));
  setTimeout(lift, 2500); // never hold the cover over a slow page
})();

// Fix Windows focus issue by requesting the main process to natively refocus
window.addEventListener('DOMContentLoaded', () => {
  setTimeout(() => {
    ipcRenderer.invoke('window:requestFocus').catch(() => {});
  }, 100);
});


contextBridge.exposeInMainWorld('auth', {
  login: (username, password) => ipcRenderer.invoke('auth:login', username, password),
  logout: () => ipcRenderer.invoke('auth:logout'),
  getSession: () => ipcRenderer.invoke('auth:getSession'),
});

contextBridge.exposeInMainWorld('shift', {
  start: (openingCash) => ipcRenderer.invoke('shift:start', openingCash),
  end: (shiftId, actualCash, actualVodafone, actualInstapay, notes) => ipcRenderer.invoke('shift:end', shiftId, actualCash, actualVodafone, actualInstapay, notes),
  getSummary: (shiftId) => ipcRenderer.invoke('shift:getSummary', shiftId),
  getCurrent: () => ipcRenderer.invoke('shift:getCurrent'),
});

contextBridge.exposeInMainWorld('users', {
  list: () => ipcRenderer.invoke('users:list'),
  create: (userData) => ipcRenderer.invoke('users:create', userData),
  toggleActive: (userId) => ipcRenderer.invoke('users:toggleActive', userId),
  resetPassword: (userId, newPassword) => ipcRenderer.invoke('users:resetPassword', userId, newPassword),
  setRole: (userId, role) => ipcRenderer.invoke('users:setRole', userId, role),

});

contextBridge.exposeInMainWorld('imports', {
  preview: (filePath) => ipcRenderer.invoke('import:preview', filePath),
  commit: (filePath) => ipcRenderer.invoke('import:commit', filePath),
});

contextBridge.exposeInMainWorld('mywork', {
  list: (status) => ipcRenderer.invoke('mywork:list', status || null),
});

contextBridge.exposeInMainWorld('audit', {
  list: (filters) => ipcRenderer.invoke('audit:list', filters || {}),
  facets: () => ipcRenderer.invoke('audit:facets'),
});

contextBridge.exposeInMainWorld('backup', {
  create: (type) => ipcRenderer.invoke('backup:create', type),
  list: () => ipcRenderer.invoke('backup:list'),
  restore: (filePath) => ipcRenderer.invoke('backup:restore', filePath),
  inspect: (filePath) => ipcRenderer.invoke('backup:inspect', filePath),
  cloudList: () => ipcRenderer.invoke('backup:cloudList'),
  cloudInspect: (name) => ipcRenderer.invoke('backup:cloudInspect', name),
  getExternalPath: () => ipcRenderer.invoke('backup:getExternalPath'),
  setExternalPath: (dir) => ipcRenderer.invoke('backup:setExternalPath', dir),
  clearExternalPath: () => ipcRenderer.invoke('backup:clearExternalPath'),
});

contextBridge.exposeInMainWorld('db', {
  // Generic SQL operations
  query: (sql, params) => ipcRenderer.invoke('db:query', sql, params),
  // CRM: كشف الحساب والرصيد المحسوب من الليدجر
  crmLedger: (customerId, from, to) => ipcRenderer.invoke('crm:ledger', customerId, from, to),
  crmCustomers: (opts) => ipcRenderer.invoke('crm:customers', opts),
  crmLapsed: (opts) => ipcRenderer.invoke('crm:lapsed', opts),
  crmAging: () => ipcRenderer.invoke('crm:aging'),
  // نسبة عمولة الخياط على الفاتورة + دمج حسابات الصنايعية
  hrCommission: (employeeId, month) => ipcRenderer.invoke('hr:commission', employeeId, month),
  hrPercentSettings: (patch) => ipcRenderer.invoke('hr:percentSettings', patch),
  hrCommissionBackfill: (opts) => ipcRenderer.invoke('hr:commissionBackfill', opts),
  hrMergeDuplicates: () => ipcRenderer.invoke('hr:mergeDuplicates'),
  hrMergePreview: (keepId, dropId, month) => ipcRenderer.invoke('hr:mergePreview', keepId, dropId, month),
  hrMerge: (opts) => ipcRenderer.invoke('hr:merge', opts),
  // صيانة: العملاء الوهميين (فحص + مسح بنسخة احتياطية)
  loyaltyResetScan: () => ipcRenderer.invoke('loyalty:resetScan'),
  loyaltyResetApply: (opts) => ipcRenderer.invoke('loyalty:resetApply', opts),
  maintFakeScan: () => ipcRenderer.invoke('maint:fakeScan'),
  maintFakeDelete: (ids) => ipcRenderer.invoke('maint:fakeDelete', ids),
  crmRefresh: (customerId) => ipcRenderer.invoke('crm:refresh', customerId),
  crmSummary: (customerId) => ipcRenderer.invoke('crm:summary', customerId),
  crmBalances: () => ipcRenderer.invoke('crm:balances'),
  crmRebuild: (dryRun) => ipcRenderer.invoke('crm:rebuild', dryRun),
  queryOne: (sql, params) => ipcRenderer.invoke('db:queryOne', sql, params),
  run: (sql, params) => ipcRenderer.invoke('db:run', sql, params),
  getDailyReport: (date) => ipcRenderer.invoke('db:getDailyReport', date),
  // مصروف أو سلفة: الصف وحركة الخزينة في نداء واحد، جوه transaction واحدة
  addExpense: (data) => ipcRenderer.invoke('expenses:add', data),
  addAdvance: (data) => ipcRenderer.invoke('advances:add', data),
  costTotals: (startDate, endDate, month) => ipcRenderer.invoke('report:costTotals', startDate, endDate, month),

  // Invoice
  generateInvoiceNumber: () => ipcRenderer.invoke('db:previewInvoiceNumber'),
  saveInvoice: (invoiceData, items) => ipcRenderer.invoke('db:saveInvoice', invoiceData, items),
  updateInvoiceStatus: (invoiceId, status) => ipcRenderer.invoke('db:updateInvoiceStatus', invoiceId, status),
  updateInvoiceTailor: (data) => ipcRenderer.invoke('db:updateInvoiceTailor', data),
  saveTailorChangePin: (pin) => ipcRenderer.invoke('db:saveTailorChangePin', pin),
  changeTailorPin: (data) => ipcRenderer.invoke('db:changeTailorPin', data),
  payInvoiceRemaining: (invoiceId, amount, safeType) => ipcRenderer.invoke('db:payInvoiceRemaining', invoiceId, amount, safeType),
  reversePayment: (invoiceId, amount) => ipcRenderer.invoke('db:reversePayment', invoiceId, amount),

  // V14
  tailorAccessList: () => ipcRenderer.invoke('v14:tailorAccessList'),
  tailorGrant: (id) => ipcRenderer.invoke('v14:tailorGrant', id),
  tailorRevoke: (id) => ipcRenderer.invoke('v14:tailorRevoke', id),
  tailorUnlockDevice: (id) => ipcRenderer.invoke('v14:tailorUnlockDevice', id),
  tailorQrLogin: (id) => ipcRenderer.invoke('v14:tailorQrLogin', id),
  craftsmanList: () => ipcRenderer.invoke('v14:craftsmanList'),
  craftsmanPrice: (id, prices, customerId) => ipcRenderer.invoke('v14:craftsmanPrice', id, prices, customerId),
  craftsmanDelete: (id) => ipcRenderer.invoke('v14:craftsmanDelete', id),
  onCraftsmanInvoice: (cb) => {
    const h = (_, data) => cb(data);
    ipcRenderer.on('craftsman:new-invoice', h);
    return () => ipcRenderer.removeListener('craftsman:new-invoice', h);
  },
  qrDataUrl: (id) => ipcRenderer.invoke('v14:qrDataUrl', id),
  appConfigGet: () => ipcRenderer.invoke('v14:appConfigGet'),
  appConfigSet: (c) => ipcRenderer.invoke('v14:appConfigSet', c),
  appQr: (w) => ipcRenderer.invoke('v14:appQr', w),
  ownerCloudToken: () => ipcRenderer.invoke('v14:ownerCloudToken'),
  ownerQr: () => ipcRenderer.invoke('v14:ownerQr'),
  ownerStatus: () => ipcRenderer.invoke('v14:ownerStatus'),
  ownerUnpair: () => ipcRenderer.invoke('v14:ownerUnpair'),
  appUrl: () => ipcRenderer.invoke('v14:appUrl'),
  appDevices: () => ipcRenderer.invoke('v14:appDevices'),
  appChatThreads: () => ipcRenderer.invoke('v14:appChatThreads'),
  appChatMessages: (id) => ipcRenderer.invoke('v14:appChatMessages', id),
  appChatReply: (id, body, media) => ipcRenderer.invoke('v14:appChatReply', id, body, media),
  chatMedia: (req) => ipcRenderer.invoke('v14:chatMedia', req),
  chatTyping: (id) => ipcRenderer.invoke('v14:chatTyping', id),
  onAppChatTyping: (cb) => ipcRenderer.on('app-chat:typing', (e, p) => cb(p)),
  appChatUnreadTotal: () => ipcRenderer.invoke('v14:appChatUnreadTotal'),
  onAppChatMessage: (cb) => {
    const h = (_, data) => cb(data);
    ipcRenderer.on('app-chat:new-message', h);
    return () => ipcRenderer.removeListener('app-chat:new-message', h);
  },
  loyaltyGet: () => ipcRenderer.invoke('v14:loyaltyGet'),
  loyaltyLadder: (customerId) => ipcRenderer.invoke('v14:loyaltyLadder', customerId),
  loyaltySave: (d) => ipcRenderer.invoke('v14:loyaltySave', d),

  // Returns
  saveReturn: (returnData, items) => ipcRenderer.invoke('db:saveReturn', returnData, items),

  // Treasury
  getTreasuryBalance: (type) => ipcRenderer.invoke('db:getTreasuryBalance', type),
  addTreasuryEntry: (type, desc, amount, tType) => ipcRenderer.invoke('db:addTreasuryEntry', type, desc, amount, tType),

  // Salary
  paySalary: (data) => ipcRenderer.invoke('db:paySalary', data),
  reverseSalaryPayment: (employeeId, month) => ipcRenderer.invoke('db:reverseSalaryPayment', employeeId, month),

  // Settings
  getSettings: () => ipcRenderer.invoke('db:getSettings'),
  updateSettings: (data) => ipcRenderer.invoke('db:updateSettings', data),
  releasePhone: (customerId) => ipcRenderer.invoke('customers:releasePhone', customerId),
  payPending: () => ipcRenderer.invoke('pay:pending'),
  payConfirm: (invoiceCloudId) => ipcRenderer.invoke('pay:confirm', invoiceCloudId),
  payReject: (invoiceCloudId, reason) => ipcRenderer.invoke('pay:reject', invoiceCloudId, reason),

  expressPending: () => ipcRenderer.invoke('express:pending'),
  expressDecide: (invoiceCloudId, accept, percent) => ipcRenderer.invoke('express:decide', invoiceCloudId, accept, percent),
  copyLogo: (sourcePath) => ipcRenderer.invoke('settings:copyLogo', sourcePath),

  // Backup (legacy)
  backup: (destPath) => ipcRenderer.invoke('db:backup', destPath),

  // Selective Reset
  selectiveReset: (options) => ipcRenderer.invoke('db:selectiveReset', options),

  // WhatsApp Messages & Conversations
  getWhatsAppConversations: (query) => ipcRenderer.invoke('db:getWhatsAppConversations', query),
  getWhatsAppMessages: (phone) => ipcRenderer.invoke('db:getWhatsAppMessages', phone),
  saveWhatsAppMessage: (msg) => ipcRenderer.invoke('db:saveWhatsAppMessage', msg),
  markWhatsAppConversationAsRead: (phone) => ipcRenderer.invoke('db:markWhatsAppConversationAsRead', phone),
  getWhatsAppUnreadTotal: () => ipcRenderer.invoke('db:getWhatsAppUnreadTotal'),
  deleteWhatsAppConversation: (phone) => ipcRenderer.invoke('db:deleteWhatsAppConversation', phone),
  deleteWhatsAppMessage: (id) => ipcRenderer.invoke('db:deleteWhatsAppMessage', id),
});

// ─── اسأل نظامك ───────────────────────────────────────────────────────────────
// سؤال بالمصري، وإجابة من داتابيز المحل نفسها + الاستعلام اللي جابها.
contextBridge.exposeInMainWorld('ask', {
  question: (q) => ipcRenderer.invoke('ask:question', q),
  suggest: () => ipcRenderer.invoke('ask:suggest'),
});

// ─── Live data ──────────────────────────────────────────────────────────────
// Every screen that registers here is redrawn when the data changes anywhere:
// a craftsman scanning on his phone, a pull from the cloud, or a save made on
// another screen. The pages already called window.onCloudChange; it was never
// defined anywhere, so none of those hooks ever fired and he had to leave the
// screen and come back to see a scan.
const __liveHandlers = [];
let __liveTimer = null;
function __liveFire() {
  clearTimeout(__liveTimer);
  __liveTimer = setTimeout(() => {
    for (const h of __liveHandlers) { try { h(); } catch (e) { console.warn('[live]', e && e.message); } }
  }, 350);
}
contextBridge.exposeInMainWorld('onCloudChange', (h) => {
  if (typeof h === 'function') __liveHandlers.push(h);
  return h;
});
ipcRenderer.on('data:changed', __liveFire);
ipcRenderer.on('sync:changed', __liveFire);
window.addEventListener('focus', __liveFire);
window.addEventListener('DOMContentLoaded', () => {
  document.addEventListener('visibilitychange', () => { if (!document.hidden) __liveFire(); });
});

contextBridge.exposeInMainWorld('electron', {
  // Navigation
  navigate: (page) => ipcRenderer.invoke('navigate', page),

  // Request keyboard focus back (fix Windows focus loss)
  requestFocus: () => ipcRenderer.invoke('window:requestFocus'),

  // Printing & Cash Drawer
  print: (options) => ipcRenderer.invoke('print', options),
  printReceipt: (payload) => ipcRenderer.invoke('print:receipt', payload),
  printRuler: (payload) => ipcRenderer.invoke('print:ruler', payload),
  getPrinters: () => ipcRenderer.invoke('print:getPrinters'),
  openCashDrawer: () => ipcRenderer.invoke('app:openCashDrawer'),

  // Dialogs
  showSaveDialog: (options) => ipcRenderer.invoke('dialog:showSaveDialog', options),
  showOpenDialog: (options) => ipcRenderer.invoke('dialog:showOpenDialog', options),

  // External
  openExternal: (url) => ipcRenderer.invoke('shell:openExternal', url),

  // App info
  getVersion: () => ipcRenderer.invoke('app:getVersion'),
  getUserDataPath: () => ipcRenderer.invoke('app:getUserDataPath'),
  getLogoPath: (dbPath) => ipcRenderer.invoke('app:getLogoPath', dbPath),
  restart: () => ipcRenderer.invoke('app:restart'),
  factoryReset: () => ipcRenderer.invoke('app:factoryReset'),
  printToPDF: (path) => ipcRenderer.invoke('app:printToPDF', path),
  selectFolder: () => ipcRenderer.invoke('app:selectFolder'),
  apkInfo: () => ipcRenderer.invoke('app:apkInfo'),

  importApk: () => ipcRenderer.invoke('app:importApk'),
  generateAndSendReport: (opts) => ipcRenderer.invoke('app:generateAndSendReport', opts),

  // Quit flow — listen for backup confirmation from main process
  onConfirmBackupBeforeQuit: (callback) => {
    ipcRenderer.on('confirm-backup-before-quit', () => callback());
  },
  quitWithBackup: () => ipcRenderer.send('quit-with-backup'),
  quitWithoutBackup: () => ipcRenderer.send('quit-without-backup'),
  cancelQuit: () => ipcRenderer.send('cancel-quit'),
});

// ─── WhatsApp API ──────────────────────────────────────────────────────────────
contextBridge.exposeInMainWorld('whatsapp', {
  // الحالة والـ QR
  getStatus:                   () => ipcRenderer.invoke('whatsapp:getStatus'),
  getQR:                       () => ipcRenderer.invoke('whatsapp:getQR'),
  start:                       () => ipcRenderer.invoke('whatsapp:start'),

  // إرسال الرسائل (الـ channels القديمة — لا تتغير)
  send:            (phone, msg) => ipcRenderer.invoke('whatsapp:send', phone, msg),
  sendInvoiceConfirm:       (d) => ipcRenderer.invoke('whatsapp:sendInvoiceConfirm', d),
  sendOrderReady:           (d) => ipcRenderer.invoke('whatsapp:sendOrderReady', d),
  sendDelivered:            (d) => ipcRenderer.invoke('whatsapp:sendDelivered', d),
  sendDeliveredWithFullPayment: (d) => ipcRenderer.invoke('whatsapp:sendDeliveredWithFullPayment', d),
  sendPartialPayment:       (d) => ipcRenderer.invoke('whatsapp:sendPartialPayment', d),
  sendFullPayment:          (d) => ipcRenderer.invoke('whatsapp:sendFullPayment', d),
  sendReminder:             (d) => ipcRenderer.invoke('whatsapp:sendReminder', d),
  disconnect:               () => ipcRenderer.invoke('whatsapp:disconnect'),

  // ─── إدارة المزوّدين (Multi-Provider) ───────────────────────────────────────
  getProviderSettings: ()    => ipcRenderer.invoke('whatsapp:getSettings'),
  saveProviderSettings: (s)  => ipcRenderer.invoke('whatsapp:saveSettings', s),
  testConnection: (cfg)      => ipcRenderer.invoke('whatsapp:testConnection', cfg),
  getTemplateMap: ()         => ipcRenderer.invoke('whatsapp:getTemplates'),
  saveTemplateMap: (map)     => ipcRenderer.invoke('whatsapp:saveTemplates', map),
  verifyTemplates: (cfg)     => ipcRenderer.invoke('whatsapp:verifyTemplates', cfg),

  // إرسال حر لرقم محدد (for admin report etc.)
  sendMessage:     (phone, msg)              => ipcRenderer.invoke('whatsapp:send', phone, msg),
  sendFile:        (phone, caption, filePath, extraData) => ipcRenderer.invoke('whatsapp:sendFile', phone, caption, filePath, extraData),

  // ─── محادثات الواتساب والـ Webhook ──────────────────────────────────────────
  sendChatMessage: (phone, text)             => ipcRenderer.invoke('whatsapp:sendChatMessage', phone, text),
  getWebhookInfo:  ()                        => ipcRenderer.invoke('whatsapp:getWebhookInfo'),
  restartTunnel:   ()                        => ipcRenderer.invoke('whatsapp:restartTunnel'),
  testWebhookPing: (phone)                   => ipcRenderer.invoke('whatsapp:testWebhookPing', phone),
  deleteConversation: (phone)                => ipcRenderer.invoke('db:deleteWhatsAppConversation', phone),
  deleteMessage: (id)                        => ipcRenderer.invoke('db:deleteWhatsAppMessage', id),

  syncMetaWebhook: (url)                     => ipcRenderer.invoke('whatsapp:syncMetaWebhook', url),

  // جلب الوسائط والتسجيلات من Meta كـ base64
  fetchAudio:      (mediaId)                 => ipcRenderer.invoke('whatsapp:fetchAudio', mediaId),
  fetchMedia:      (mediaId)                 => ipcRenderer.invoke('whatsapp:fetchMedia', mediaId),
  openMediaFile:   (mediaIdOrPath)           => ipcRenderer.invoke('whatsapp:openMediaFile', mediaIdOrPath),
  saveMediaFileAs: (data)                    => ipcRenderer.invoke('whatsapp:saveMediaFileAs', data),

  // أحداث واتساب من Main → Renderer
  onQR:           (cb) => ipcRenderer.on('whatsapp:qr',            (_, data)   => cb(data)),
  onReady:        (cb) => ipcRenderer.on('whatsapp:ready',          ()         => cb()),
  onAuthenticated:(cb) => ipcRenderer.on('whatsapp:authenticated',  ()         => cb()),
  onDisconnected: (cb) => ipcRenderer.on('whatsapp:disconnected',   (_, reason)=> cb(reason)),
  onLoading:      (cb) => ipcRenderer.on('whatsapp:loading',        (_, pct)   => cb(pct)),
  onError:        (cb) => ipcRenderer.on('whatsapp:error',          (_, msg)   => cb(msg)),
  onNewMessage:   (cb) => {
    const h = (_, data) => cb(data);
    ipcRenderer.on('whatsapp:new-message', h);
    return () => ipcRenderer.removeListener('whatsapp:new-message', h);
  },
  onStatusUpdate: (cb) => {
    const h = (_, data) => cb(data);
    ipcRenderer.on('whatsapp:status-update', h);
    return () => ipcRenderer.removeListener('whatsapp:status-update', h);
  },
  onTunnelStatus: (cb) => {
    const h = (_, data) => cb(data);
    ipcRenderer.on('whatsapp:tunnel-status', h);
    return () => ipcRenderer.removeListener('whatsapp:tunnel-status', h);
  },
  onMetaSynced:   (cb) => {
    const h = (_, data) => cb(data);
    ipcRenderer.on('whatsapp:meta-synced', h);
    return () => ipcRenderer.removeListener('whatsapp:meta-synced', h);
  },
});

// ─── Activation API ────────────────────────────────────────────────────────────
contextBridge.exposeInMainWorld('activation', {
  getStatus:     ()       => ipcRenderer.invoke('activation:getStatus'),
  activate:      (serial) => ipcRenderer.invoke('activation:activate', serial),
  getHwId:       ()       => ipcRenderer.invoke('activation:getHwId'),
  getInstallId:  ()       => ipcRenderer.invoke('activation:getInstallId'),
});

// ─── V15 cloud mirror ─────────────────────────────────────────────────────────
contextBridge.exposeInMainWorld('cloudSync', {
  status:    ()      => ipcRenderer.invoke('sync:status'),
  now:       ()      => ipcRenderer.invoke('sync:now'),
  getConfig: ()      => ipcRenderer.invoke('sync:config:get'),
  setConfig: (patch) => ipcRenderer.invoke('sync:config:set', patch),
  backfill:  ()      => ipcRenderer.invoke('sync:backfill'),
  onChange:  (h)     => {
    const fn = () => { try { h(); } catch (e) {} };
    ipcRenderer.on('sync:changed', fn);
    return () => ipcRenderer.removeListener('sync:changed', fn);
  },
});

// ─── Worker App Cloudflare Tunnel & USB Hotspot Lock ──────────────────────────
contextBridge.exposeInMainWorld('workerTunnel', {
  status:        ()      => ipcRenderer.invoke('workerTunnel:status'),
  restart:       ()      => ipcRenderer.invoke('workerTunnel:restart'),
  getConfig:     ()      => ipcRenderer.invoke('workerTunnel:configGet'),
  setConfig:     (patch) => ipcRenderer.invoke('workerTunnel:configSet', patch),
  hotspotStatus: ()      => ipcRenderer.invoke('workerTunnel:hotspotStatus'),
  lockHotspot:   ()      => ipcRenderer.invoke('workerTunnel:lockHotspot'),
  unlockHotspot: ()      => ipcRenderer.invoke('workerTunnel:unlockHotspot'),
  onStatus:      (cb)    => {
    const h = (_, data) => cb(data);
    ipcRenderer.on('workerTunnel:status', h);
    return () => ipcRenderer.removeListener('workerTunnel:status', h);
  },
});
