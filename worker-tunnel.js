'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { getCloudflaredPath } = require('./whatsapp/webhook-tunnel');

const logFile = path.join(os.homedir(), 'Desktop', 'eltarzy-error.txt');
function logWorkerTunnel(msg) {
  try { fs.appendFileSync(logFile, `\n[${new Date().toISOString()}] [WorkerTunnel] ${msg}`); } catch (e) {}
  console.log('[WorkerTunnel]', msg);
}

let proc = null;
let status = 'stopped'; // 'stopped' | 'starting' | 'connected' | 'error'
let mode = 'quick';     // 'quick' | 'named'
let url = null;
let lastError = null;
let onStatusCb = null;
let manualStop = false;
let restartTimer = null;

function emitStatus() {
  if (typeof onStatusCb === 'function') {
    try { onStatusCb(getWorkerTunnelStatus()); } catch (e) {}
  }
}

function getWorkerTunnelStatus() {
  return {
    status,
    mode,
    url,
    workerUrl: url ? (url.replace(/\/+$/, '') + '/worker.html') : null,
    error: lastError,
    binFound: !!getCloudflaredPath()
  };
}

function stopWorkerTunnel() {
  manualStop = true;
  if (restartTimer) { clearTimeout(restartTimer); restartTimer = null; }
  if (proc) {
    try { proc.kill('SIGTERM'); } catch (e) { try { proc.kill('SIGKILL'); } catch {} }
    proc = null;
  }
  status = 'stopped';
  url = null;
  lastError = null;
  emitStatus();
  return getWorkerTunnelStatus();
}

function startWorkerTunnel(port = 3737, opts = {}) {
  if (process.env.ELTARZY_TEST_MODE === '1') {
    return Promise.resolve({ ...getWorkerTunnelStatus(), error: 'TEST MODE: disabled' });
  }
  if (typeof opts.onStatus === 'function') onStatusCb = opts.onStatus;

  const binPath = getCloudflaredPath();
  if (!binPath) {
    status = 'error';
    lastError = 'ملف cloudflared.exe غير موجود في مسار البرنامج';
    logWorkerTunnel('⚠️ ' + lastError);
    emitStatus();
    return Promise.resolve(getWorkerTunnelStatus());
  }

  stopWorkerTunnel();
  manualStop = false;

  const namedToken = String(opts.token || '').trim();
  const publicUrl = String(opts.publicUrl || '').trim().replace(/\/+$/, '');
  mode = namedToken ? 'named' : 'quick';
  status = 'starting';
  url = null;
  lastError = null;
  emitStatus();

  const args = namedToken
    ? ['tunnel', '--no-autoupdate', 'run', '--token', namedToken]
    : ['tunnel', '--no-autoupdate', '--url', 'http://127.0.0.1:' + (parseInt(port, 10) || 3737)];

  logWorkerTunnel(`🚀 بدء نفق الصنايعي (${mode}) على المنفذ ${port}`);

  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (!settled) {
        settled = true;
        resolve(getWorkerTunnelStatus());
      }
    };

    const timeout = setTimeout(() => {
      if (status === 'starting') {
        if (mode === 'named' && publicUrl) {
          url = /^https?:\/\//i.test(publicUrl) ? publicUrl : ('https://' + publicUrl);
          status = 'connected';
          emitStatus();
        } else {
          status = 'error';
          lastError = 'انتهت مهلة الاتصال بـ Cloudflare (تأكد من وجود إنترنت على الجهاز)';
          logWorkerTunnel('⏰ ' + lastError);
          emitStatus();
        }
        finish();
      }
    }, 30000);

    try {
      proc = spawn(binPath, args, {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe']
      });

      const handleOutput = (data) => {
        const text = data.toString();
        if (mode === 'quick') {
          const match = text.match(/https:\/\/(?!api\.)[a-zA-Z0-9-]+\.trycloudflare\.com/);
          if (match && !url) {
            url = match[0];
            status = 'connected';
            lastError = null;
            clearTimeout(timeout);
            logWorkerTunnel('🟢 نفق الصنايعي جاهز: ' + url);
            emitStatus();
            finish();
          }
        } else if (/Registered tunnel connection|Connection .* registered/i.test(text)) {
          if (status !== 'connected') {
            url = publicUrl ? (/^https?:\/\//i.test(publicUrl) ? publicUrl : ('https://' + publicUrl)) : null;
            status = 'connected';
            lastError = null;
            clearTimeout(timeout);
            logWorkerTunnel('🟢 نفق الصنايعي الثابت متصل: ' + (url || '(بدون دومين محدد)'));
            emitStatus();
            finish();
          }
        }
      };

      proc.stdout.on('data', handleOutput);
      proc.stderr.on('data', handleOutput);

      proc.on('error', (err) => {
        clearTimeout(timeout);
        status = 'error';
        lastError = err.message;
        logWorkerTunnel('❌ خطأ في تشغيل cloudflared: ' + err.message);
        emitStatus();
        finish();
      });

      proc.on('close', (code) => {
        clearTimeout(timeout);
        const wasLive = (status === 'connected' || status === 'starting');
        proc = null;
        if (manualStop) {
          status = 'stopped';
          emitStatus();
          finish();
          return;
        }
        status = 'stopped';
        url = null;
        lastError = code !== 0 ? ('انقطع الاتصال بنفق Cloudflare (رمز ' + code + ')') : null;
        logWorkerTunnel('ℹ️ توقف نفق الصنايعي برمز: ' + code);
        emitStatus();
        finish();

        if (wasLive && !manualStop) {
          restartTimer = setTimeout(() => {
            if (!manualStop && status === 'stopped') {
              startWorkerTunnel(port, opts).catch(() => {});
            }
          }, 8000);
        }
      });
    } catch (err) {
      clearTimeout(timeout);
      status = 'error';
      lastError = err.message;
      logWorkerTunnel('💥 استثناء في نفق الصنايعي: ' + err.message);
      emitStatus();
      finish();
    }
  });
}

async function restartWorkerTunnel(port = 3737, opts = {}) {
  stopWorkerTunnel();
  return await startWorkerTunnel(port, opts);
}

module.exports = {
  startWorkerTunnel,
  stopWorkerTunnel,
  restartWorkerTunnel,
  getWorkerTunnelStatus
};
