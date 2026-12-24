'use strict';
// ── GitHub Releases 自动检测更新 & 软件内部下载（零第三方依赖） ──
// 每次启动时后台请求最新版本信息，支持应用内流式下载安装包并自动拉起安装。
const { app, dialog, shell, ipcMain } = require('electron');
const { spawn } = require('child_process');
const https = require('https');
const fs = require('fs');
const path = require('path');

const REPO = 'Eruihhh/quick-dialer';
const API_URL = `https://api.github.com/repos/${REPO}/releases/latest`;
const FALLBACK_URL = `https://github.com/${REPO}/releases/latest`;
const DEFAULT_TIMEOUT_MS = 5000;
const DOWNLOAD_IDLE_TIMEOUT_MS = 30000;

let activeDownloadReq = null;
let activeDownloadCancelled = false;

function parseVersion(v) {
  const cleaned = String(v || '').trim().replace(/^[vV]/, '').split('-', 1)[0];
  if (!cleaned) return [];
  return cleaned.split('.').map((p) => {
    const n = parseInt(p, 10);
    return Number.isFinite(n) ? n : 0;
  });
}

function compareVersions(a, b) {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const va = pa[i] || 0;
    const vb = pb[i] || 0;
    if (va > vb) return 1;
    if (va < vb) return -1;
  }
  return 0;
}

function stateFile() {
  return path.join(app.getPath('userData'), 'update-state.json');
}

function getIgnoredVersion() {
  try {
    const f = stateFile();
    if (!fs.existsSync(f)) return '';
    const data = JSON.parse(fs.readFileSync(f, 'utf8'));
    return String((data && data.ignoredVersion) || '');
  } catch (_) {
    return '';
  }
}

function setIgnoredVersion(version) {
  try {
    const dir = app.getPath('userData');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      stateFile(),
      JSON.stringify({ ignoredVersion: String(version || '') }, null, 2),
      'utf8'
    );
  } catch (_) {}
}

function httpsGetJson(url, timeoutMs, redirectsLeft) {
  return new Promise((resolve) => {
    let parsed;
    try {
      parsed = new URL(url);
    } catch (_) {
      resolve(null);
      return;
    }

    const req = https.request(
      {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port || 443,
        path: parsed.pathname + parsed.search,
        method: 'GET',
        timeout: timeoutMs || DEFAULT_TIMEOUT_MS,
        agent: false,
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': `quick-dialer/${app.getVersion()}`
        }
      },
      (res) => {
        if (
          res.statusCode >= 300 &&
          res.statusCode < 400 &&
          res.headers.location &&
          redirectsLeft > 0
        ) {
          res.resume();
          resolve(httpsGetJson(res.headers.location, timeoutMs, redirectsLeft - 1));
          return;
        }
        if (res.statusCode !== 200) {
          res.resume();
          resolve(null);
          return;
        }
        let buf = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => { buf += chunk; });
        res.on('end', () => {
          try {
            resolve(JSON.parse(buf));
          } catch (_) {
            resolve(null);
          }
        });
      }
    );

    req.on('timeout', () => {
      req.destroy();
      resolve(null);
    });
    req.on('error', () => resolve(null));
    req.end();
  });
}

function downloadFile(url, destPath, onProgress, redirectsLeft) {
  const maxRedirects = typeof redirectsLeft === 'number' ? redirectsLeft : 6;
  return new Promise((resolve) => {
    if (activeDownloadCancelled) {
      resolve({ ok: false, canceled: true, msg: '已取消下载' });
      return;
    }

    let parsed;
    try {
      parsed = new URL(url);
    } catch (_) {
      resolve({ ok: false, msg: '下载地址无效' });
      return;
    }

    const req = https.request(
      {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port || 443,
        path: parsed.pathname + parsed.search,
        method: 'GET',
        timeout: DOWNLOAD_IDLE_TIMEOUT_MS,
        agent: false,
        headers: {
          'User-Agent': `quick-dialer/${app.getVersion()}`
        }
      },
      (res) => {
        if (
          res.statusCode >= 300 &&
          res.statusCode < 400 &&
          res.headers.location &&
          maxRedirects > 0
        ) {
          res.resume();
          const nextUrl = new URL(res.headers.location, url).toString();
          resolve(downloadFile(nextUrl, destPath, onProgress, maxRedirects - 1));
          return;
        }
        if (res.statusCode !== 200) {
          res.resume();
          resolve({ ok: false, msg: `下载失败（HTTP ${res.statusCode}）` });
          return;
        }

        const total = parseInt(res.headers['content-length'] || '0', 10) || 0;
        let received = 0;
        let lastEmit = 0;
        const partPath = destPath + '.part';
        let settled = false;

        const finish = (result) => {
          if (settled) return;
          settled = true;
          activeDownloadReq = null;
          if (!result.ok) {
            try { if (fs.existsSync(partPath)) fs.unlinkSync(partPath); } catch (_) {}
          }
          resolve(result);
        };

        let out;
        try {
          out = fs.createWriteStream(partPath);
        } catch (e) {
          res.resume();
          finish({ ok: false, msg: '无法创建临时文件：' + e.message });
          return;
        }

        res.on('data', (chunk) => {
          received += chunk.length;
          const now = Date.now();
          if (typeof onProgress === 'function' && (now - lastEmit >= 120 || (total && received >= total))) {
            lastEmit = now;
            onProgress({ received, total, percent: total ? Math.min(100, Math.round((received / total) * 100)) : 0 });
          }
        });

        res.on('error', (e) => {
          out.destroy();
          finish({
            ok: false,
            canceled: activeDownloadCancelled,
            msg: activeDownloadCancelled ? '已取消下载' : ('下载中断：' + e.message)
          });
        });

        out.on('error', (e) => {
          res.destroy();
          finish({ ok: false, msg: '写入文件失败：' + e.message });
        });

        out.on('finish', () => {
          if (activeDownloadCancelled) {
            finish({ ok: false, canceled: true, msg: '已取消下载' });
            return;
          }
          try {
            if (fs.existsSync(destPath)) fs.unlinkSync(destPath);
            fs.renameSync(partPath, destPath);
            finish({ ok: true, filePath: destPath, size: received });
          } catch (e) {
            finish({ ok: false, msg: '保存安装包失败：' + e.message });
          }
        });

        res.pipe(out);
      }
    );

    activeDownloadReq = req;

    req.on('timeout', () => {
      req.destroy(new Error('下载超时'));
    });

    req.on('error', (e) => {
      activeDownloadReq = null;
      resolve({
        ok: false,
        canceled: activeDownloadCancelled,
        msg: activeDownloadCancelled ? '已取消下载' : ('网络连接失败：' + (e.message || e))
      });
    });

    req.end();
  });
}

function pickAsset(assets, matcher) {
  if (!Array.isArray(assets) || !assets.length) return null;
  if (typeof matcher === 'function') {
    const matched = assets.find((a) => matcher(a));
    if (matched) return matched;
  }
  return assets.find((a) => /\.exe$/i.test(a.name || '')) || null;
}

async function checkUpdate(opts) {
  const options = opts || {};
  const currentVersion = String(options.currentVersion || app.getVersion() || '0.0.0');
  const data = await httpsGetJson(API_URL, options.timeoutMs || DEFAULT_TIMEOUT_MS, 3);
  if (!data || !data.tag_name) {
    return { ok: false, hasUpdate: false, currentVersion };
  }

  const latestTag = String(data.tag_name).trim();
  const latestVersion = latestTag.replace(/^[vV]/, '');
  const hasUpdate = compareVersions(latestVersion, currentVersion) > 0;
  const assets = Array.isArray(data.assets)
    ? data.assets.map((a) => ({
        name: a.name || '',
        label: a.label || a.name || '',
        size: a.size || 0,
        downloadUrl: a.browser_download_url || ''
      }))
    : [];
  const preferred = pickAsset(assets, options.assetMatcher);

  return {
    ok: true,
    hasUpdate,
    currentVersion,
    latestTag,
    latestVersion,
    releaseUrl: data.html_url || FALLBACK_URL,
    downloadUrl: (preferred && preferred.downloadUrl) || '',
    assetName: (preferred && preferred.name) || '',
    assetSize: (preferred && preferred.size) || 0,
    notes: String(data.body || '').trim(),
    assets
  };
}

function sendToWin(win, channel, payload) {
  if (win && !win.isDestroyed()) {
    try { win.webContents.send(channel, payload); } catch (_) {}
  }
}

async function notifyIfUpdate(win, opts) {
  const options = opts || {};
  const manual = !!options.manual;
  const info = await checkUpdate(options);

  if (!info.ok || !info.hasUpdate) {
    return info;
  }
  if (!manual && getIgnoredVersion() === info.latestVersion) {
    return Object.assign({}, info, { ignored: true });
  }

  sendToWin(win, 'update-available', Object.assign({}, info, { manual }));
  return info;
}

function scheduleStartupCheck(getWin, opts) {
  const options = opts || {};
  const delay = typeof options.delayMs === 'number' ? options.delayMs : 1500;
  setTimeout(() => {
    const win = typeof getWin === 'function' ? getWin() : null;
    if (!win || win.isDestroyed()) return;
    notifyIfUpdate(win, Object.assign({}, options, { manual: false })).catch(() => {});
  }, delay);
}

function registerIpc(getWin, opts) {
  ipcMain.handle('check-update', async (_e, params) => {
    const manual = !!(params && params.manual);
    const win = typeof getWin === 'function' ? getWin() : null;
    return notifyIfUpdate(win, Object.assign({}, opts, { manual }));
  });

  ipcMain.handle('ignore-update', async (_e, version) => {
    setIgnoredVersion(version);
    return { ok: true };
  });

  ipcMain.handle('download-update', async (_e, payload) => {
    const p = payload || {};
    const url = String(p.downloadUrl || '');
    const assetName = String(p.assetName || 'QuickDial-Update.exe').replace(/[\\/:*?"<>|]/g, '_');
    if (!/^https:\/\//i.test(url)) {
      return { ok: false, msg: '无效的下载链接' };
    }
    const win = typeof getWin === 'function' ? getWin() : null;
    const destDir = path.join(app.getPath('temp'), 'quickdial-update');
    try { fs.mkdirSync(destDir, { recursive: true }); } catch (_) {}
    const destPath = path.join(destDir, assetName);

    activeDownloadCancelled = false;
    return downloadFile(url, destPath, (progress) => {
      sendToWin(win, 'update-progress', progress);
    });
  });

  ipcMain.handle('cancel-update-download', async () => {
    activeDownloadCancelled = true;
    if (activeDownloadReq) {
      try { activeDownloadReq.destroy(); } catch (_) {}
      activeDownloadReq = null;
    }
    return { ok: true };
  });

  ipcMain.handle('install-update', async (_e, filePath) => {
    if (!filePath || !fs.existsSync(filePath)) {
      return { ok: false, msg: '安装包不存在，请重新下载' };
    }
    if (process.platform === 'win32') {
      try {
        const currentExe = process.execPath;
        const batPath = path.join(app.getPath('temp'), 'quickdial-client-update.bat');
        const script = [
          '@echo off',
          'chcp 65001 >nul',
          'timeout /t 2 /nobreak >nul',
          `"${filePath}" /S`,
          'timeout /t 2 /nobreak >nul',
          `if exist "${currentExe}" start "" "${currentExe}"`,
          `del /f /q "${filePath}" >nul 2>nul`,
          'del "%~f0"'
        ].join('\r\n');
        fs.writeFileSync(batPath, script, 'utf8');
        const child = spawn('cmd.exe', ['/c', batPath], {
          detached: true,
          stdio: 'ignore',
          windowsHide: true
        });
        child.unref();
        setTimeout(() => {
          try { app.quit(); } catch (_) {}
        }, 400);
        return { ok: true };
      } catch (e) {
        return { ok: false, msg: '启动静默更新失败：' + e.message };
      }
    }
    const err = await shell.openPath(filePath);
    if (err) {
      return { ok: false, msg: '启动安装程序失败：' + err };
    }
    setTimeout(() => {
      try { app.quit(); } catch (_) {}
    }, 600);
    return { ok: true };
  });

  ipcMain.handle('app-version', async () => app.getVersion());

  ipcMain.handle('open-external', async (_e, url) => {
    if (typeof url === 'string' && /^https?:\/\//i.test(url)) {
      await shell.openExternal(url);
      return { ok: true };
    }
    return { ok: false };
  });
}

module.exports = {
  REPO,
  API_URL,
  parseVersion,
  compareVersions,
  checkUpdate,
  downloadFile,
  notifyIfUpdate,
  scheduleStartupCheck,
  registerIpc
};
