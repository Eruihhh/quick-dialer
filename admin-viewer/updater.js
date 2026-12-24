'use strict';
// ── GitHub Releases 手动检测更新（镜像加速 + 独立版本 + 右下角进度条 + 取消清理） ──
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

let activeReq = null;
let activeCancelled = false;
let activeTmpPath = '';
let readyFilePath = '';
let activeDownloading = false;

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

function fmtBytes(n) {
  const b = Number(n) || 0;
  if (b >= 1048576) return (b / 1048576).toFixed(1) + ' MB';
  if (b >= 1024) return (b / 1024).toFixed(0) + ' KB';
  return b + ' B';
}

function cleanupFile(filePath) {
  if (!filePath) return;
  setTimeout(() => {
    try { if (fs.existsSync(filePath)) fs.unlinkSync(filePath); } catch (_) {}
  }, 150);
}

function updateFloatUi(win, state) {
  if (!win || win.isDestroyed()) return;
  const payload = JSON.stringify(state);
  const js = `
    (function(s){
      var el = document.getElementById('qd-upd-float');
      if (!el) return;
      if (!s || !s.show) { el.className = 'qd-upd-float'; return; }
      el.className = 'qd-upd-float on' + (s.mode === 'ready' ? ' ready' : (s.mode === 'error' ? ' err' : ''));
      document.getElementById('qd-uf-title').textContent = s.title || '';
      document.getElementById('qd-uf-pct').textContent = s.pctText || '0%';
      document.getElementById('qd-uf-fill').style.width = (s.pct || 0) + '%';
      document.getElementById('qd-uf-detail').textContent = s.detail || '';
      var installBtn = document.getElementById('qd-uf-install');
      var cancelBtn = document.getElementById('qd-uf-cancel');
      installBtn.style.display = (s.mode === 'ready') ? 'inline-flex' : 'none';
      cancelBtn.textContent = (s.mode === 'downloading') ? '取消更新' : '关闭';
    })(${payload});
  `;
  win.webContents.executeJavaScript(js).catch(() => {});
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
    try { parsed = new URL(url); } catch (_) { resolve(null); return; }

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
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirectsLeft > 0) {
          res.resume();
          const next = new URL(res.headers.location, url).toString();
          resolve(httpsGetJson(next, timeoutMs, redirectsLeft - 1));
          return;
        }
        if (res.statusCode !== 200) { res.resume(); resolve(null); return; }
        let buf = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => { buf += chunk; });
        res.on('end', () => {
          try { resolve(JSON.parse(buf)); } catch (_) { resolve(null); }
        });
      }
    );
    req.on('timeout', () => { req.destroy(); resolve(null); });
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
    if (activeCancelled) { resolve({ ok: false, canceled: true, msg: '已取消更新' }); return; }
    let parsed;
    try { parsed = new URL(url); } catch (_) { resolve({ ok: false, msg: '下载地址无效' }); return; }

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
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && maxRedirects > 0) {
          res.resume();
          const nextUrl = new URL(res.headers.location, url).toString();
          resolve(downloadSingle(nextUrl, destPath, onProgress, maxRedirects - 1));
          return;
        }
        if (res.statusCode !== 200) { res.resume(); resolve({ ok: false, msg: `HTTP ${res.statusCode}` }); return; }

        const total = parseInt(res.headers['content-length'] || '0', 10) || 0;
        let received = 0;
        let lastEmit = 0;
        let settled = false;
        const finish = (result) => {
          if (settled) return;
          settled = true;
          activeReq = null;
          if (!result.ok) cleanupFile(destPath);
          resolve(result);
        };

        let out;
        try { out = fs.createWriteStream(destPath); }
        catch (e) { res.resume(); finish({ ok: false, msg: e.message }); return; }

        res.on('data', (chunk) => {
          received += chunk.length;
          const now = Date.now();
          if (typeof onProgress === 'function' && (now - lastEmit >= 180 || (total && received >= total))) {
            lastEmit = now;
            onProgress({ received, total, percent: total ? Math.min(100, Math.round((received / total) * 100)) : 0 });
          }
        });
        res.on('error', (e) => {
          out.destroy();
          finish({ ok: false, canceled: activeCancelled, msg: activeCancelled ? '已取消更新' : e.message });
        });
        out.on('error', (e) => {
          res.destroy();
          finish({ ok: false, msg: e.message });
        });
        out.on('finish', () => {
          if (activeCancelled) finish({ ok: false, canceled: true, msg: '已取消更新' });
          else finish({ ok: true, filePath: destPath });
        });
        res.pipe(out);
      }
    );

    activeReq = req;
    req.on('timeout', () => req.destroy(new Error('下载超时')));
    req.on('error', (e) => {
      activeReq = null;
      resolve({ ok: false, canceled: activeCancelled, msg: activeCancelled ? '已取消更新' : e.message });
    });
    req.end();
  });
}

async function downloadWithMirrors(rawUrl, destPath, onProgress) {
  const candidates = buildCandidates(rawUrl);
  let lastRes = { ok: false, msg: '没有可用下载源' };
  for (const url of candidates) {
    if (activeCancelled) return { ok: false, canceled: true, msg: '已取消更新' };
    const res = await downloadSingle(url, destPath, onProgress);
    if (res.ok || res.canceled) return res;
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

function cancelDownload(win) {
  activeCancelled = true;
  activeDownloading = false;
  if (activeReq) {
    try { activeReq.destroy(); } catch (_) {}
    activeReq = null;
  }
  const toDelete = activeTmpPath || readyFilePath;
  activeTmpPath = '';
  readyFilePath = '';
  cleanupFile(toDelete);
  if (win && !win.isDestroyed()) {
    win.setTitle(`快捷拨号 · 通话后台 v${app.getVersion()}`);
    updateFloatUi(win, { show: false });
  }
}

function installDownloaded(win) {
  if (!readyFilePath || !fs.existsSync(readyFilePath)) {
    if (win && !win.isDestroyed()) {
      dialog.showMessageBox(win, {
        type: 'warning',
        title: '更新失败',
        message: '未找到已下载的更新文件，请重新检查更新。',
        buttons: ['确定']
      });
    }
    return;
  }
  const file = readyFilePath;
  readyFilePath = '';
  if (process.platform === 'win32') {
    replaceSelfAndRestart(file);
  } else {
    shell.openPath(file);
  }
}

async function checkUpdate() {
  const currentVersion = String(app.getVersion() || '0.0.0');
  const data = await fetchJsonWithMirrors([API_URL]);
  if (!data || !data.tag_name) return null;

  const assets = Array.isArray(data.assets) ? data.assets : [];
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

async function promptUpdate(win) {
  if (activeDownloading) {
    updateFloatUi(win, {
      show: true,
      mode: 'downloading',
      title: '正在后台下载更新…',
      detail: '可点击取消并自动清除临时文件',
      pct: 0,
      pctText: '下载中'
    });
    return;
  }
  try {
    const info = await checkUpdate();
    if (!info) {
      if (win && !win.isDestroyed()) {
        await dialog.showMessageBox(win, {
          type: 'info',
          title: '检查更新',
          message: `当前已是最新版本（v${app.getVersion()}）`,
          buttons: ['确定']
        });
      }
      return;
    }
    if (win && win.isDestroyed()) return;

    const res = await dialog.showMessageBox(win || undefined, {
      type: 'info',
      title: '发现新版本',
      message: `发现新版本 ${info.latestTag}（当前 v${info.currentVersion}）`,
      detail:
        '更新内容：\n' +
        formatNotes(info.notes) +
        (info.assetName ? `\n\n对应安装包：${info.assetName}\n将在右下角后台下载，不影响当前使用。` : ''),
      buttons: ['立即下载更新', '浏览器打开', '稍后'],
      defaultId: 0,
      cancelId: 2
    });

    if (res.response === 0 && info.downloadUrl) {
      const targetExe = process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;
      const tmpPath = path.join(path.dirname(targetExe), path.basename(targetExe) + '.new');
      activeCancelled = false;
      activeDownloading = true;
      activeTmpPath = tmpPath;
      readyFilePath = '';

      updateFloatUi(win, {
        show: true,
        mode: 'downloading',
        title: `正在下载 ${info.latestTag}`,
        detail: '正在连接下载源…',
        pct: 0,
        pctText: '0%'
      });

      const dl = await downloadWithMirrors(info.downloadUrl, tmpPath, (p) => {
        if (activeCancelled) return;
        const detail = p.total ? `${fmtBytes(p.received)} / ${fmtBytes(p.total)}` : fmtBytes(p.received);
        updateFloatUi(win, {
          show: true,
          mode: 'downloading',
          title: `正在下载 ${info.latestTag}`,
          detail,
          pct: p.percent,
          pctText: p.percent + '%'
        });
        if (win && !win.isDestroyed()) {
          win.setTitle(`快捷拨号 · 通话后台 v${app.getVersion()}（下载更新 ${p.percent}%）`);
        }
      });

      activeDownloading = false;
      activeTmpPath = '';

      if (dl.ok) {
        readyFilePath = dl.filePath;
        if (win && !win.isDestroyed()) win.setTitle(`快捷拨号 · 通话后台 v${app.getVersion()}`);
        updateFloatUi(win, {
          show: true,
          mode: 'ready',
          title: `${info.latestTag} 已就绪`,
          detail: '点击「重启更新」自动覆盖重启',
          pct: 100,
          pctText: '100%'
        });
      } else if (dl.canceled) {
        updateFloatUi(win, { show: false });
      } else {
        if (win && !win.isDestroyed()) win.setTitle(`快捷拨号 · 通话后台 v${app.getVersion()}`);
        updateFloatUi(win, {
          show: true,
          mode: 'error',
          title: '下载失败',
          detail: dl.msg || '请检查网络后重试',
          pct: 0,
          pctText: '失败'
        });
      }
    } else if (res.response === 1) {
      shell.openExternal(info.releaseUrl);
    }
  } catch (_) {
    if (win && !win.isDestroyed()) {
      dialog.showMessageBox(win, {
        type: 'warning',
        title: '检查更新',
        message: '暂时无法连接到更新源，请检查网络后重试。',
        buttons: ['确定']
      });
    }
  }
}

module.exports = { checkUpdate, downloadWithMirrors, promptUpdate, cancelDownload, installDownloaded, compareVersions };
