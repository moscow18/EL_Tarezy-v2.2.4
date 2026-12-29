// شاشة الإعدادات: كود ربط تطبيق صاحب المحل وحالته وفك الربط، من الـ main process
// نفسه (مش من الشاشة)، وبصلاحيات الإعدادات.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const load = require('./harness.js');
const ownerApp = require('../database/owner-app');

const root = path.join(__dirname, '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'elt-owner-'));
const h = load(root, dir);
const db = h.db;

(async () => {

// مستخدم مالك (بياخد كل الصلاحيات) ومستخدم كاشير (مفيهوش settings.edit)
assert.ok(h.call('auth:login', 'admin', '1234').success, 'default admin login failed');
const owner = h.call('users:create', { username: 'owner', password: 'pass1234', role: 'owner', employee_id: null });
assert.ok(owner.success, 'owner user: ' + JSON.stringify(owner));
assert.ok(h.call('auth:login', 'owner', 'pass1234').success, 'owner login failed');

const qr = await h.call('v14:ownerQr');
assert.ok(qr.success, 'ownerQr failed: ' + JSON.stringify(qr));
assert.ok(/^data:image\/png;base64,/.test(qr.data.qrDataUrl), 'الكود مش صورة QR');
assert.ok(qr.data.url.includes('/owner.html?pair='), 'الرابط مش رابط التطبيق: ' + qr.data.url);
assert.strictEqual(qr.data.status.paired, false, 'لسه مفيش موبايل مربوط');
console.log('PASS  الإعدادات بتطلع كود QR ورابط لتطبيق صاحب المحل');

// الكود اللي في الرابط هو اللي بيتربط بيه الموبايل فعلاً.
const token = decodeURIComponent(qr.data.url.split('pair=')[1]);
const claim = ownerApp.claimPairToken(db, token, 'phone-1', 'iPhone');
assert.ok(claim.token, 'الربط بالكود فشل: ' + JSON.stringify(claim));
const st = h.call('v14:ownerStatus');
assert.strictEqual(st.success, true);
assert.strictEqual(st.data.paired, true);
assert.strictEqual(st.data.deviceLabel, 'iPhone');
console.log('PASS  الكود اللي في الإعدادات بيربط الموبايل، والحالة بتتحدّث');

// الكاشير مابيشوفش ولا يغيّر حاجة في ربط صاحب المحل.
const cash = h.call('users:create', { username: 'cash', password: 'pass1234', role: 'cashier', employee_id: null });
assert.ok(cash.success, 'cashier user: ' + JSON.stringify(cash));
h.call('auth:logout');
assert.ok(h.call('auth:login', 'cash', 'pass1234').success, 'cashier login failed');
const cashQr = await h.call('v14:ownerQr');
assert.strictEqual(cashQr.success, false, 'الكاشير ممنوع يطلع كود ربط');
const cashUnpair = await h.call('v14:ownerUnpair');
assert.strictEqual(cashUnpair.success, false, 'الكاشير ممنوع يفك الربط');
console.log('PASS  الكاشير مابيقدرش يطلع كود ولا يفك ربط صاحب المحل');

h.call('auth:logout');
assert.ok(h.call('auth:login', 'owner', 'pass1234').success);
const unpair = await h.call('v14:ownerUnpair');
assert.strictEqual(unpair.success, true, 'فك الربط فشل: ' + JSON.stringify(unpair));
assert.strictEqual(h.call('v14:ownerStatus').data.paired, false);
console.log('PASS  فك الربط من الإعدادات بيقفل الموبايل');

// الشاشة نفسها فيها القسم والزرارين
const html = fs.readFileSync(path.join(root, 'renderer', 'settings.html'), 'utf8');
for (const id of ['qr_owner', 'ownerPairedLine', 'ownerPairedMeta']) {
  assert.ok(html.includes('id="' + id + '"'), 'settings.html: مفيش ' + id);
}
assert.ok(html.includes('regenOwnerQr()') && html.includes('unpairOwner()'), 'settings.html: أزرار صاحب المحل مش موصولة');
const js = fs.readFileSync(path.join(root, 'renderer', 'js', 'settings.js'), 'utf8');
assert.ok(/window\.db\.ownerQr\(\)/.test(js) && /window\.db\.ownerUnpair\(\)/.test(js), 'settings.js مش بينادي على ربط صاحب المحل');
const preload = fs.readFileSync(path.join(root, 'preload.js'), 'utf8');
assert.ok(preload.includes('ownerQr:') && preload.includes('ownerStatus:') && preload.includes('ownerUnpair:'), 'preload ناقص');
console.log('PASS  الشاشة والـ preload موصولين');

console.log('\nALL OK (owner settings)');
})().catch((e) => { console.error('FAIL:', e.message); process.exit(1); });
