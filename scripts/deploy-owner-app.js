// ينشر تطبيق صاحب المحل على فيرسيل كمشروع مستقل.
// الاستخدام: node scripts/deploy-owner-app.js
// التوكن بيتقرأ من ملف (مش من الأمر) وبيتبعت في الهيدر بس.
const fs = require('fs');
const path = require('path');
const https = require('https');

const ROOT = path.join(__dirname, '..');
const DIR = path.join(ROOT, 'owner-app');
const PROJECT = process.env.VERCEL_PROJECT || 'eltarezy-owner';
const TOKEN_FILE = process.env.VERCEL_TOKEN_FILE || '';

const FILES = [
  'index.html', 'owner.js', 'owner.css', 'config.js', 'owner-sw.js', 'skeleton.js',
  'manifest-owner.webmanifest', 'el-tarzy-logo.svg',
  'icon-owner-192.png', 'icon-owner-512.png', 'icon-owner-maskable.png', 'apple-owner.png'
];
// خطوط الهوية (Reem Kufi / IBM Plex) — نفس ملفات التطبيق المحلي.
function fontFiles(dir, base) {
  const out = [];
  for (const f of fs.readdirSync(dir)) {
    const full = path.join(dir, f);
    const rel = base ? base + '/' + f : f;
    if (fs.statSync(full).isDirectory()) out.push(...fontFiles(full, rel));
    else out.push(rel);
  }
  return out;
}

function api(method, urlPath, body) {
  const token = fs.readFileSync(TOKEN_FILE, 'utf8').trim();
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
    const req = https.request({
      hostname: 'api.vercel.com', path: urlPath, method,
      headers: Object.assign({
        Authorization: 'Bearer ' + token,
        'Content-Type': 'application/json'
      }, payload ? { 'Content-Length': Buffer.byteLength(payload) } : {})
    }, (res) => {
      let d = '';
      res.on('data', (c) => d += c);
      res.on('end', () => {
        let j = {};
        try { j = JSON.parse(d || '{}'); } catch (e) { j = { raw: d }; }
        if (res.statusCode >= 200 && res.statusCode < 300) return resolve(j);
        reject(new Error('Vercel ' + res.statusCode + ': ' + (j.error && j.error.message || d).slice(0, 300)));
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

(async () => {
  if (!TOKEN_FILE || !fs.existsSync(TOKEN_FILE)) {
    console.error('حدد VERCEL_TOKEN_FILE بملف التوكن');
    process.exit(1);
  }
  // الملفات النصية بتترفع زي ما هي؛ الصور بس هي اللي بتبقى base64.
  const BINARY = ['.png', '.jpg', '.jpeg', '.webp', '.ico', '.woff2', '.ttf'];
  const fontsDir = path.join(DIR, 'fonts');
  const all = FILES.concat(fs.existsSync(fontsDir) ? fontFiles(fontsDir, 'fonts') : []);
  const files = all.filter((f) => fs.existsSync(path.join(DIR, f))).map((f) => {
    const buf = fs.readFileSync(path.join(DIR, f));
    if (BINARY.includes(path.extname(f).toLowerCase())) {
      return { file: f, data: buf.toString('base64'), encoding: 'base64' };
    }
    return { file: f, data: buf.toString('utf8') };
  });
  console.log('deploying ' + files.length + ' files to ' + PROJECT);
  const dep = await api('POST', '/v13/deployments?forceNew=1', {
    name: PROJECT,
    files,
    target: 'production',
    projectSettings: { framework: null, buildCommand: null, outputDirectory: null, installCommand: null }
  });
  console.log('created deployment ' + dep.id + ' (' + (dep.url || '') + ')');
  let state = dep.readyState || dep.status;
  for (let i = 0; i < 60 && state !== 'READY' && state !== 'ERROR'; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    const cur = await api('GET', '/v13/deployments/' + dep.id);
    state = cur.readyState || cur.status;
    if (state === 'ERROR') {
      console.error('deployment failed: ' + JSON.stringify(cur.error || cur).slice(0, 400));
      process.exit(1);
    }
  }
  console.log('state: ' + state);
  console.log('url: https://' + (dep.url || (PROJECT + '.vercel.app')));
})().catch((e) => { console.error('FAILED: ' + e.message); process.exit(1); });
