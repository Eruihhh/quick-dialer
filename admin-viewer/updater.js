'use strict';
// ── GitHub Releases 自动检测更新（镜像加速 + 独立版本比对 + 自动替换重启） ──
const { app, dialog, shell } = require('electron');
const { spawn } = require('child_process');
const https = require('https');
const fs = require('fs');
const path = require('path');

const REPO = 'Eruihhh/quick-dialer';
const MIRRORS = [
  'https://gh-proxy.com/',
  'https://ghproxy.net/',
  ''
];
const API_URL = `https://api.github.com/repos/${REPO}/releases/latest`;
const FALLBACK_URL = `https://github.com/${REPO}/releases/latest`;
const CHECK_TIMEOUT_MS = 6000;
const DOWNLOAD_IDLE_TIMEOUT_MS = 20000;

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
          'User-Agent': `quick-dialer-viewer/${app.getVersion()}`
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
        headers: { 'User-Agent': `quick-dialer-viewer/${app.getVersion()}` }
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
        const out = fs.createWriteStream(destPath);
        res.on('data', (chunk) => {
          received += chunk.length;
          const now = Date.now();
          if (typeof onProgress === 'function' && (now - lastEmit >= 300 || (total && received >= total))) {
            lastEmit = now;
            onProgress({ received, total, percent: total ? Math.min(100, Math.round((received / total) * 100)) : 0 });
          }
        });
        res.pipe(out);
        res.on('error', (e) => {
          out.destroy();
          try { fs.unlinkSync(destPath); } catch (_) {}
          resolve({ ok: false, msg: e.message });
        });
        out.on('error', (e) => {
          res.destroy();
          try { fs.unlinkSync(destPath); } catch (_) {}
          resolve({ ok: false, msg: e.message });
        });
        out.on('finish', () => resolve({ ok: true, filePath: destPath }));
      }
    );
    req.on('timeout', () => req.destroy(new Error('下载超时')));
    req.on('error', (e) => resolve({ ok: false, msg: e.message }));
    req.end();
  });
}

async function downloadWithMirrors(rawUrl, destPath, onProgress) {
  const candidates = buildCandidates(rawUrl);
  let lastRes = { ok: false, msg: '没有可用下载源' };
  for (const url of candidates) {
    const res = await downloadSingle(url, destPath, onProgress);
    if (res.ok) return res;
    lastRes = res;
  }
  return lastRes;
}

function replaceSelfAndRestart(newFilePath) {
  const currentExe = process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;
  const batPath = path.join(app.getPath('temp'), 'quickdial-viewer-update.bat');
  const script = [
    '@echo off',
    'chcp 65001 >nul',
    'timeout /t 2 /nobreak >nul',
    `move /y "${newFilePath}" "${currentExe}" >nul`,
    `start "" "${currentExe}"`,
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
}

async function checkUpdate() {
  const currentVersion = String(app.getVersion() || '0.0.0');
  const data = await fetchJsonWithMirrors([API_URL]);
  if (!data || !data.tag_name) return null;

  const assets = Array.isArray(data.assets) ? data.assets : [];

  // 优先读取 manifest.json 按查看器独立版本比对，避免单改 APK 时误报有更新
  let latestVersion = '';
  let preferred = null;
  const manifestAsset = assets.find((a) => a.name === 'manifest.json');
  if (manifestAsset && manifestAsset.browser_download_url) {
    const manifest = await fetchJsonWithMirrors(buildCandidates(manifestAsset.browser_download_url));
    const entry = manifest && manifest.viewer;
    if (entry && entry.version) {
      latestVersion = String(entry.version).replace(/^[vV]/, '');
      if (entry.file) {
        preferred = assets.find((a) => a.name === entry.file) || null;
      }
    }
  }

  // 回退逻辑：只认带版本号的 viewer 文件名，绝不盲目用整个 Release tag 误报
  if (!latestVersion) {
    const viewerAsset = assets.find((a) => /QuickDial-AdminViewer-v?([0-9]+(?:\.[0-9]+)*)\.exe/i.test(a.name || ''));
    if (viewerAsset) {
      preferred = viewerAsset;
      const m = viewerAsset.name.match(/QuickDial-AdminViewer-v?([0-9]+(?:\.[0-9]+)*)\.exe/i);
      latestVersion = m ? m[1] : '';
    }
  }

  if (!latestVersion || compareVersions(latestVersion, currentVersion) <= 0) {
    return null;
  }

  return {
    currentVersion,
    latestTag: 'v' + latestVersion,
    latestVersion,
    releaseUrl: data.html_url || FALLBACK_URL,
    downloadUrl: (preferred && preferred.browser_download_url) || '',
    assetName: (preferred && preferred.name) || '',
    notes: String(data.body || '').trim()
  };
}

function formatNotes(notes) {
  const text = String(notes || '').replace(/\r\n/g, '\n').trim();
  if (!text) return '（无更新说明）';
  return text.length > 500 ? text.slice(0, 500) + '…' : text;
}

async function promptUpdate(win, manual) {
  try {
    const info = await checkUpdate();
    if (!info) {
      if (manual && win && !win.isDestroyed()) {
        await dialog.showMessageBox(win, {
          type: 'info',
          title: '检查更新',
          message: `当前已是最新版本（v${app.getVersion()}）`,
          buttons: ['确定']
        });
      }
      return;
    }
    if (!manual && getIgnoredVersion() === info.latestVersion) return;
    if (win && win.isDestroyed()) return;

    const res = await dialog.showMessageBox(win || undefined, {
      type: 'info',
      title: '发现新版本',
      message: `发现新版本 ${info.latestTag}（当前 v${info.currentVersion}）`,
      detail:
        '更新内容：\n' +
        formatNotes(info.notes) +
        (info.assetName ? `\n\n对应安装包：${info.assetName}\n下载将自动优先走国内镜像加速。` : ''),
      buttons: ['立即下载更新', '浏览器打开', '忽略此版本', '稍后'],
      defaultId: 0,
      cancelId: 3
    });

    if (res.response === 0 && info.downloadUrl) {
      const targetExe = process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;
      const tmpPath = path.join(path.dirname(targetExe), path.basename(targetExe) + '.new');
      if (win && !win.isDestroyed()) win.setTitle(`快捷拨号 · 通话后台 v${app.getVersion()}（后台下载更新 0%）`);
      const dl = await downloadWithMirrors(info.downloadUrl, tmpPath, (p) => {
        if (win && !win.isDestroyed()) {
          win.setTitle(`快捷拨号 · 通话后台 v${app.getVersion()}（后台下载更新 ${p.percent}%）`);
        }
      });
      if (dl.ok && process.platform === 'win32') {
        replaceSelfAndRestart(dl.filePath);
      } else {
        if (win && !win.isDestroyed()) {
          win.setTitle(`快捷拨号 · 通话后台 v${app.getVersion()}`);
          const errRes = await dialog.showMessageBox(win, {
            type: 'warning',
            title: '下载失败',
            message: '后台下载更新失败',
            detail: (dl.msg || '请检查网络') + '\n是否改用浏览器打开下载页？',
            buttons: ['浏览器打开', '关闭'],
            defaultId: 0
          });
          if (errRes.response === 0) shell.openExternal(info.releaseUrl);
        }
      }
    } else if (res.response === 1) {
      shell.openExternal(info.releaseUrl);
    } else if (res.response === 2) {
      setIgnoredVersion(info.latestVersion);
    }
  } catch (_) {
    if (manual && win && !win.isDestroyed()) {
      dialog.showMessageBox(win, {
        type: 'warning',
        title: '检查更新',
        message: '暂时无法连接到更新源，请检查网络后重试。',
        buttons: ['确定']
      });
    }
  }
}

function scheduleStartupCheck(getWin, delayMs) {
  setTimeout(() => {
    const win = typeof getWin === 'function' ? getWin() : null;
    if (!win || win.isDestroyed()) return;
    promptUpdate(win, false);
  }, typeof delayMs === 'number' ? delayMs : 1500);
}

module.exports = { checkUpdate, downloadWithMirrors, promptUpdate, scheduleStartupCheck, compareVersions };
