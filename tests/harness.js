// Loads database/db.js with a fake ipcMain/app so real handlers run without Electron.
const path = require('path');
module.exports = function load(root, userData, opts) {
  const handlers = {};
  const ipcMain = { handle: (n, f) => { handlers[n] = f; }, on() {} };
  const app = { getPath: () => userData, getVersion: () => 'test' };
  const dbm = require(path.join(root, 'database/db.js'));
  dbm.setupIpcHandlers(ipcMain, app);
  const db = dbm.getDb(app);
  const call = (n, ...a) => handlers[n]({}, ...a);
  // كل اختبار بيشتغل كأن صاحب المحل فاتح البرنامج: من غير جلسة، أي handler
  // محمي بيرجع ACCESS_DENIED والاختبار بيفشل على حاجة مالهاش علاقة بالكود.
  let session = null;
  const wantLogin = !(opts && opts.login === false);
  if (wantLogin) try {
    const bcrypt = require('bcryptjs');
    let emp = db.prepare("SELECT id FROM employees WHERE is_active = 1 LIMIT 1").get();
    if (!emp) emp = { id: Number(db.prepare("INSERT INTO employees (name, job_title, employee_type, is_active) VALUES ('صاحب المحل','مالك','مالك',1)").run().lastInsertRowid) };
    let user = db.prepare("SELECT id, username FROM users WHERE role = 'owner' LIMIT 1").get();
    if (!user) {
      const username = 'owner-test';
      db.prepare("INSERT INTO users (employee_id, username, password_hash, role, is_active) VALUES (?,?,?,?,1)")
        .run(emp.id, username, bcrypt.hashSync('1234', 4), 'owner');
      user = { username };
    }
    session = call('auth:login', user.username, '1234');
    if (!session || !session.success) session = call('auth:login', user.username, '1234');
  } catch (e) { /* قاعدة قديمة من غير users: الاختبار هيقول */ }
  return { handlers, db, session, call };
};
