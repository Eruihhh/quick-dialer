'use strict';
// ── GitHub Releases 自动检测更新（零第三方依赖） ─────────────
// 每次启动时后台请求最新版本信息，网络异常或超时静默跳过，不阻塞主界面。
const { app, dialog, shell } = require('electron');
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

async function checkUpdate() {
  const currentVersion = String(app.getVersion() || '0.0.0');
  const data = await httpsGetJson(API_URL, DEFAULT_TIMEOUT_MS, 3);
  if (!data || !data.tag_name) return null;

  const latestTag = String(data.tag_name).trim();
  const latestVersion = latestTag.replace(/^[vV]/, '');
  if (compareVersions(latestVersion, currentVersion) <= 0) return null;

  const assets = Array.isArray(data.assets) ? data.assets : [];
  const preferred =
    assets.find((a) => /adminviewer|后台查看/i.test(a.name || '')) ||
    assets.find((a) => /\.exe$/i.test(a.name || '')) ||
    null;

  return {
    currentVersion,
    latestTag,
    latestVersion,
    releaseUrl: data.html_url || FALLBACK_URL,
    assetName: (preferred && preferred.name) || '',
    notes: String(data.body || '').trim()
  };
}

function formatNotes(notes) {
  const text = String(notes || '').replace(/\r\n/g, '\n').trim();
  if (!text) return '（无更新说明）';
  return text.length > 500 ? text.slice(0, 500) + '…' : text;
}

function scheduleStartupCheck(getWin, delayMs) {
  setTimeout(async () => {
    const win = typeof getWin === 'function' ? getWin() : null;
    if (!win || win.isDestroyed()) return;
    try {
      const info = await checkUpdate();
      if (!info || getIgnoredVersion() === info.latestVersion) return;
      if (win.isDestroyed()) return;

      const res = await dialog.showMessageBox(win, {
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
        shell.openExternal(info.releaseUrl);
      } else if (res.response === 1) {
        setIgnoredVersion(info.latestVersion);
      }
    } catch (_) {}
  }, typeof delayMs === 'number' ? delayMs : 1500);
}

module.exports = { checkUpdate, scheduleStartupCheck, compareVersions };
