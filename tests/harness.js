// Loads database/db.js with a fake ipcMain/app so real handlers run without Electron.
const path = require('path');
module.exports = function load(root, userData) {
  const handlers = {};
  const ipcMain = { handle: (n, f) => { handlers[n] = f; }, on() {} };
  const app = { getPath: () => userData, getVersion: () => 'test' };
  const dbm = require(path.join(root, 'database/db.js'));
  dbm.setupIpcHandlers(ipcMain, app);
  return { handlers, db: dbm.getDb(app), call: (n, ...a) => handlers[n]({}, ...a) };
};
