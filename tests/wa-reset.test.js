// The shop side of the WhatsApp password reset: it asks the cloud what still
// needs a code, sends it from the shop's own WhatsApp, and pushes back only the
// hash. A send that fails must not be marked sent, or the customer waits for a
// code that never arrives.
const assert = require('assert'); const fs = require('fs'); const os = require('os'); const path = require('path');
const crypto = require('crypto');
const load = require('./harness.js');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'elt-wa-'));
const h = load(path.join(__dirname, '..'), dir); const db = h.db;
const runSafe = s => { try { db.exec(s); } catch (e) {} };
require('../database/redesign-v14').migrate(db, runSafe);
require('../database/sync-cloud').migrate(db, runSafe);
const { CloudSync } = require('../cloud-sync.js');

const sent = [];
let failNext = false;
const sync = new CloudSync(db, { logger: { log() {}, error() {} } });
sync.config = () => ({ shop_id: 'shop-1', sync_token: 'tok', cloud_url: 'x', anon_key: 'y', enabled: '1' });
sync.call = async (fn, args) => {
  if (fn === 'shop_pull_wa_codes') {
    return { codes: [
      { id: 'aaaaaaaa-1111-4111-8111-111111111111', phone: '01000000000', name: 'أحمد' },
      { id: 'bbbbbbbb-1111-4111-8111-111111111111', phone: '01111111111', name: 'منى' }
    ] };
  }
  if (fn === 'shop_set_wa_code') { sync.marked = sync.marked || []; sync.marked.push(args); return { ok: true }; }
  return {};
};
sync.sendWhatsApp = async (phone, text) => {
  if (failNext && phone === '01111111111') return { success: false, error: 'not on whatsapp' };
  sent.push({ phone, text });
  return { success: true };
};

(async () => {
  const r = await sync.pullWaCodes();
  assert.strictEqual(r.sent, 2, 'both codes should have been sent, got ' + r.sent);
  assert.strictEqual(sent.length, 2, 'sender called twice');
  assert.ok(/كود استرجاع كلمة المرور/.test(sent[0].text), 'the message is not the reset message');
  assert.strictEqual(sync.marked.length, 2, 'both sends should have been recorded');
  const code = sent[0].text.match(/(\d{6})/)[1];
  const expected = crypto.createHash('sha256').update(code).digest('hex');
  assert.strictEqual(sync.marked[0].p_hash, expected, 'the hash does not match the code that was sent');

  // A failed send must not be recorded as sent.
  sync.marked = []; sent.length = 0; failNext = true;
  const r2 = await sync.pullWaCodes();
  assert.strictEqual(r2.sent, 1, 'only the successful send counts');
  assert.strictEqual(sync.marked.length, 1, 'the failed number must not be marked sent');
  assert.strictEqual(sync.marked[0].p_id, 'aaaaaaaa-1111-4111-8111-111111111111', 'the wrong request was marked');

  // No sender wired (a build without WhatsApp) must do nothing at all.
  const quiet = new CloudSync(db, { logger: { log() {}, error() {} } });
  const r3 = await quiet.pullWaCodes();
  assert.strictEqual(r3.sent, 0, 'a sync without a WhatsApp sender should send nothing');
  console.log('ALL OK wa reset');
})().catch(e => { console.error('TEST FAILED: ' + e.message); process.exit(1); });
