'use strict';
// ── GitHub Releases 自动检测更新（零第三方依赖） ─────────────
// 每次启动时后台请求最新版本信息，网络异常或超时静默跳过，不阻塞主界面。
const { app, dialog, shell, ipcMain } = require('electron');
const https = require('https');
const fs = require('fs');
const path = require('path');

const REPO = 'Eruihhh/quick-dialer';
const API_URL = `https://api.github.com/repos/${REPO}/releases/latest`;
const FALLBACK_URL = `https://github.com/${REPO}/releases/latest`;
const DEFAULT_TIMEOUT_MS = 5000;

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
    downloadUrl: (preferred && preferred.downloadUrl) || data.html_url || FALLBACK_URL,
    assetName: (preferred && preferred.name) || '',
    notes: String(data.body || '').trim(),
    assets
  };
}

function formatNotes(notes) {
  const text = String(notes || '').replace(/\r\n/g, '\n').trim();
  if (!text) return '（无更新说明）';
  return text.length > 500 ? text.slice(0, 500) + '…' : text;
}

async function promptIfUpdate(win, opts) {
  const options = opts || {};
  const manual = !!options.manual;
  const info = await checkUpdate(options);

  if (!info.ok) {
    if (manual && (!win || !win.isDestroyed())) {
      await dialog.showMessageBox(win || undefined, {
        type: 'warning',
        title: '检查更新',
        message: '暂时无法连接到 GitHub 检查更新',
        detail: '请检查网络后重试，或手动访问：\n' + FALLBACK_URL,
        buttons: ['打开下载页', '知道了'],
        defaultId: 1
      }).then((res) => {
        if (res.response === 0) shell.openExternal(FALLBACK_URL);
      });
    }
    return info;
  }

  if (!info.hasUpdate) {
    if (manual && (!win || !win.isDestroyed())) {
      await dialog.showMessageBox(win || undefined, {
        type: 'info',
        title: '检查更新',
        message: `当前已是最新版本（v${info.currentVersion}）`,
        buttons: ['确定']
      });
    }
    return info;
  }

  if (!manual && getIgnoredVersion() === info.latestVersion) {
    return Object.assign({}, info, { ignored: true });
  }

  if (win && win.isDestroyed()) return info;

  const targetUrl = info.releaseUrl || info.downloadUrl || FALLBACK_URL;
  const res = await dialog.showMessageBox(win || undefined, {
    type: 'info',
    title: '发现新版本',
    message: `发现新版本 ${info.latestTag}（当前 v${info.currentVersion}）`,
    detail:
      '更新内容：\n' +
      formatNotes(info.notes) +
      (info.assetName ? `\n\n对应安装包：${info.assetName}` : ''),
    buttons: ['前往下载', '忽略此版本', '稍后'],
    defaultId: 0,
    cancelId: 2
  });

  if (res.response === 0) {
    shell.openExternal(targetUrl);
  } else if (res.response === 1) {
    setIgnoredVersion(info.latestVersion);
  }

  return info;
}

function scheduleStartupCheck(getWin, opts) {
  const options = opts || {};
  const delay = typeof options.delayMs === 'number' ? options.delayMs : 1500;
  setTimeout(() => {
    const win = typeof getWin === 'function' ? getWin() : null;
    if (!win || win.isDestroyed()) return;
    promptIfUpdate(win, Object.assign({}, options, { manual: false })).catch(() => {});
  }, delay);
}

function registerIpc(getWin, opts) {
  ipcMain.handle('check-update', async (_e, params) => {
    const manual = !!(params && params.manual);
    const win = typeof getWin === 'function' ? getWin() : null;
    return promptIfUpdate(win, Object.assign({}, opts, { manual }));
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
  promptIfUpdate,
  scheduleStartupCheck,
  registerIpc
};
