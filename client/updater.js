'use strict';
// ── GitHub Releases 自动检测更新 & 镜像加速 & asar 增量热更新（零依赖） ──
const { app, shell, ipcMain } = require('electron');
const { spawn } = require('child_process');
const https = require('https');
const fs = require('fs');
const path = require('path');

const REPO = 'Eruihhh/quick-dialer';
const MIRRORS = [
  'https://gh-proxy.com/',
  'https://ghproxy.net/',
  '' // GitHub 直连兜底
];
const API_URL = `https://api.github.com/repos/${REPO}/releases/latest`;
const FALLBACK_URL = `https://github.com/${REPO}/releases/latest`;
const CHECK_TIMEOUT_MS = 6000;
const DOWNLOAD_IDLE_TIMEOUT_MS = 20000;

let activeDownloadReq = null;
let activeDownloadCancelled = false;
let activeDownloadDest = '';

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

function buildCandidates(rawUrl) {
  const u = String(rawUrl || '').trim();
  if (!u) return [];
  if (!/^https:\/\/github\.com\//i.test(u)) return [u];
  return MIRRORS.map((prefix) => prefix + u);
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
        timeout: timeoutMs || CHECK_TIMEOUT_MS,
        agent: false,
        headers: {
          Accept: 'application/vnd.github+json, application/json',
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
          const next = new URL(res.headers.location, url).toString();
          resolve(httpsGetJson(next, timeoutMs, redirectsLeft - 1));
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

async function fetchJsonWithMirrors(urls) {
  for (const url of urls) {
    const data = await httpsGetJson(url, CHECK_TIMEOUT_MS, 4);
    if (data) return data;
  }
  return null;
}

function downloadSingle(url, destPath, onProgress, redirectsLeft) {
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
          resolve(downloadSingle(nextUrl, destPath, onProgress, maxRedirects - 1));
          return;
        }
        if (res.statusCode !== 200) {
          res.resume();
          resolve({ ok: false, msg: `HTTP ${res.statusCode}` });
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
            finish({ ok: false, msg: '保存更新包失败：' + e.message });
          }
        });

        res.pipe(out);
      }
    );

    activeDownloadReq = req;
    req.on('timeout', () => req.destroy(new Error('下载超时')));
    req.on('error', (e) => {
      activeDownloadReq = null;
      resolve({
        ok: false,
        canceled: activeDownloadCancelled,
        msg: activeDownloadCancelled ? '已取消下载' : ('连接失败：' + (e.message || e))
      });
    });
    req.end();
  });
}

async function downloadWithMirrors(rawUrl, destPath, onProgress) {
  const candidates = buildCandidates(rawUrl);
  let lastRes = { ok: false, msg: '没有可用下载源' };
  for (let i = 0; i < candidates.length; i++) {
    if (activeDownloadCancelled) return { ok: false, canceled: true, msg: '已取消下载' };
    const res = await downloadSingle(candidates[i], destPath, onProgress);
    if (res.ok || res.canceled) return res;
    lastRes = res;
  }
  return lastRes;
}

function canPatchAsar() {
  try {
    const asarPath = path.join(process.resourcesPath, 'app.asar');
    if (!fs.existsSync(asarPath)) return false;
    fs.accessSync(path.dirname(asarPath), fs.constants.W_OK);
    return true;
  } catch (_) {
    return false;
  }
}

function extractVersionFromName(name, pattern) {
  const m = String(name || '').match(pattern);
  return m ? m[1] : '';
}

async function checkUpdate(opts) {
  const options = opts || {};
  const currentVersion = String(options.currentVersion || app.getVersion() || '0.0.0');
  const data = await fetchJsonWithMirrors([API_URL]);
  if (!data || !data.tag_name) {
    return { ok: false, hasUpdate: false, currentVersion };
  }

  const assets = Array.isArray(data.assets)
    ? data.assets.map((a) => ({
        name: a.name || '',
        label: a.label || a.name || '',
        size: a.size || 0,
        downloadUrl: a.browser_download_url || ''
      }))
    : [];

  // 优先读取 manifest.json 按端独立比对版本，避免单改 APK 时桌面端误报有更新
  let latestVersion = '';
  let preferred = null;
  let updateMode = 'exe';
  const manifestAsset = assets.find((a) => a.name === 'manifest.json');
  if (manifestAsset && manifestAsset.downloadUrl) {
    const manifest = await fetchJsonWithMirrors(buildCandidates(manifestAsset.downloadUrl));
    const entry = manifest && manifest.client;
    if (entry && entry.version) {
      latestVersion = String(entry.version).replace(/^[vV]/, '');
      // 如果支持 asar 热更新且 release 提供了增量包，优先下载精简的 asar（几百 KB）
      if (entry.patch && canPatchAsar()) {
        const patchAsset = assets.find((a) => a.name === entry.patch);
        if (patchAsset) {
          preferred = patchAsset;
          updateMode = 'asar';
        }
      }
      if (!preferred && entry.file) {
        preferred = assets.find((a) => a.name === entry.file) || null;
        updateMode = 'exe';
      }
    }
  }

  // 回退逻辑：只从客户端安装包文件名解析版本，不盲目用整个 Release 的 tag_name
  if (!latestVersion) {
    const clientAsset = assets.find((a) => /QuickDial-Setup-.*\.exe$/i.test(a.name));
    if (clientAsset) {
      preferred = clientAsset;
      latestVersion = extractVersionFromName(clientAsset.name, /QuickDial-Setup-v?([0-9]+(?:\.[0-9]+)*)\.exe/i);
    }
  }

  if (!latestVersion) {
    return { ok: true, hasUpdate: false, currentVersion };
  }

  const hasUpdate = compareVersions(latestVersion, currentVersion) > 0;
  const latestTag = 'v' + latestVersion;

  return {
    ok: true,
    hasUpdate,
    updateMode,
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
    const assetName = String(p.assetName || 'QuickDial-Update.bin').replace(/[\\/:*?"<>|]/g, '_');
    if (!/^https:\/\//i.test(url)) {
      return { ok: false, msg: '无效的下载链接' };
    }
    const win = typeof getWin === 'function' ? getWin() : null;
    const destDir = path.join(app.getPath('temp'), 'quickdial-update');
    try { fs.mkdirSync(destDir, { recursive: true }); } catch (_) {}
    const destPath = path.join(destDir, assetName);

    activeDownloadCancelled = false;
    activeDownloadDest = destPath;
    return downloadWithMirrors(url, destPath, (progress) => {
      sendToWin(win, 'update-progress', progress);
    });
  });

  ipcMain.handle('cancel-update-download', async () => {
    activeDownloadCancelled = true;
    if (activeDownloadReq) {
      try { activeDownloadReq.destroy(); } catch (_) {}
      activeDownloadReq = null;
    }
    const target = activeDownloadDest;
    activeDownloadDest = '';
    setTimeout(() => {
      const cleanupPaths = [];
      if (target) {
        cleanupPaths.push(target, target + '.part');
      }
      try {
        const tmpDir = path.join(app.getPath('temp'), 'quickdial-update');
        if (fs.existsSync(tmpDir)) {
          fs.readdirSync(tmpDir).forEach((f) => cleanupPaths.push(path.join(tmpDir, f)));
        }
      } catch (_) {}
      cleanupPaths.forEach((p) => {
        try { if (fs.existsSync(p)) fs.unlinkSync(p); } catch (_) {}
      });
    }, 150);
    return { ok: true };
  });

  ipcMain.handle('install-update', async (_e, payload) => {
    const filePath = typeof payload === 'string' ? payload : (payload && payload.filePath);
    const mode = typeof payload === 'object' && payload && payload.mode ? payload.mode : (/\.asar$/i.test(filePath || '') ? 'asar' : 'exe');
    if (!filePath || !fs.existsSync(filePath)) {
      return { ok: false, msg: '更新包不存在，请重新下载' };
    }
    if (process.platform === 'win32') {
      try {
        const currentExe = process.execPath;
        const batPath = path.join(app.getPath('temp'), 'quickdial-client-update.bat');
        let script;
        if (mode === 'asar') {
          const targetAsar = path.join(process.resourcesPath, 'app.asar');
          script = [
            '@echo off',
            'chcp 65001 >nul',
            'timeout /t 2 /nobreak >nul',
            `copy /y "${filePath}" "${targetAsar}" >nul`,
            `start "" "${currentExe}"`,
            `del /f /q "${filePath}" >nul 2>nul`,
            'del "%~f0"'
          ].join('\r\n');
        } else {
          script = [
            '@echo off',
            'chcp 65001 >nul',
            'timeout /t 2 /nobreak >nul',
            `"${filePath}" /S`,
            'timeout /t 2 /nobreak >nul',
            `if exist "${currentExe}" start "" "${currentExe}"`,
            `del /f /q "${filePath}" >nul 2>nul`,
            'del "%~f0"'
          ].join('\r\n');
        }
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
        return { ok: false, msg: '启动更新失败：' + e.message };
      }
    }
    const err = await shell.openPath(filePath);
    if (err) {
      return { ok: false, msg: '启动更新失败：' + err };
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
  MIRRORS,
  API_URL,
  parseVersion,
  compareVersions,
  checkUpdate,
  downloadWithMirrors,
  notifyIfUpdate,
  scheduleStartupCheck,
  registerIpc
};
