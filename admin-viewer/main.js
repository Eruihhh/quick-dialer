'use strict';
// 快捷拨号 · 通话后台查看器
// 独立窗口直接显示后台页面（不经过浏览器）；默认连接本机服务端 http://127.0.0.1:8730，
// 以后后台迁到公网，只改同目录 viewer.json 里的 url 即可，不用重新打包。
const { app, BrowserWindow, Menu, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const http = require('http');
const https = require('https');
const updater = require('./updater');

const DEFAULT_URL = 'http://127.0.0.1:8730';

function baseDir() {
  // 打包成便携 exe 后，exe 所在目录即配置目录（同目录放 viewer.json 可改后台地址）
  return process.env.PORTABLE_EXECUTABLE_DIR || path.dirname(process.execPath);
}

function loadTargetUrl() {
  if (process.env.QD_HUB_URL) return String(process.env.QD_HUB_URL).trim();
  try {
    const f = path.join(baseDir(), 'viewer.json');
    if (fs.existsSync(f)) {
      const j = JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, ''));
      if (j && j.url) return String(j.url).trim().replace(/\/+$/, '');
    }
  } catch (_) {}
  return DEFAULT_URL;
}

const TARGET = loadTargetUrl();
let win = null;
let retryTimer = null;

function errPage(msg) {
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const html = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>连接中…</title>
<style>
  html,body{height:100%;margin:0;font-family:"Segoe UI","Microsoft YaHei","PingFang SC",sans-serif;background:radial-gradient(900px 420px at 20% -10%, #DBEAFE 0%, rgba(219,234,254,0) 60%), #F2F5F9;color:#0F172A}
  .wrap{height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;padding:24px}
  .card{background:#fff;border:1px solid #E2E8F0;border-radius:16px;padding:34px 36px;box-shadow:0 8px 28px rgba(15,23,42,.08);max-width:480px}
  .dot{width:40px;height:40px;border-radius:50%;border:3.5px solid #E2E8F0;border-top-color:#2563EB;animation:sp .9s linear infinite;margin:0 auto 18px}
  @keyframes sp{to{transform:rotate(360deg)}}
  h1{font-size:18px;margin:0 0 10px;font-weight:600;color:#0F172A}
  p{font-size:13px;color:#64748B;line-height:1.75;margin:4px 0}
  code{background:#EFF6FF;border:1px solid #BFDBFE;border-radius:6px;padding:2px 8px;font-family:Consolas,monospace;font-size:12px;color:#1D4ED8}
  .actions{margin-top:20px;display:flex;gap:10px;justify-content:center}
  a{display:inline-block;padding:8px 20px;border-radius:9px;background:linear-gradient(180deg,#3B82F6 0%,#2563EB 100%);color:#fff;text-decoration:none;font-size:13px;font-weight:500}
  a:hover{background:#1D4ED8}
</style></head><body><div class="wrap"><div class="card">
  <div class="dot"></div>
  <h1>正在连接通话后台…</h1>
  <p>目标地址：<code>${esc(TARGET)}</code></p>
  <p>${esc(msg || '如果后台服务刚刚启动，稍等几秒会自动连上。')}</p>
  <div class="actions"><a href="${esc(TARGET)}">立即重试</a></div>
</div></div></body></html>`;
  return 'data:text/html;charset=utf-8,' + encodeURIComponent(html);
}

function reachable(cb) {
  let ok = false;
  try {
    const u = new URL(TARGET);
    const lib = u.protocol === 'https:' ? https : http;
    const req = lib.request({
      protocol: u.protocol, hostname: u.hostname,
      port: u.port || (u.protocol === 'https:' ? 443 : 80),
      path: (u.pathname.replace(/\/+$/, '') || '') + '/api/ping',
      method: 'GET', timeout: 2500, agent: false,
      rejectUnauthorized: false,
    }, (res) => { res.resume(); ok = true; cb(ok); });
    req.on('timeout', () => req.destroy());
    req.on('error', () => cb(false));
    req.end();
  } catch (_) { cb(false); }
}

function scheduleRetry() {
  if (retryTimer) return;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    if (!win || win.isDestroyed()) return;
    reachable((ok) => {
      if (!win || win.isDestroyed()) return;
      if (ok) win.loadURL(TARGET);
      else scheduleRetry();
    });
  }, 3000);
}

function createWindow() {
  win = new BrowserWindow({
    width: 1320,
    height: 840,
    minWidth: 1000,
    minHeight: 640,
    title: `快捷拨号 · 通话后台 v${app.getVersion()}`,
    backgroundColor: '#F2F5F9',
    icon: path.join(__dirname, 'build', 'icon.ico'),
    autoHideMenuBar: false,
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });

  const menu = Menu.buildFromTemplate([
    {
      label: '视图',
      submenu: [
        { label: '刷新页面', accelerator: 'F5', click: () => { if (win && !win.isDestroyed()) win.webContents.reload(); } },
        { label: '切换全屏', accelerator: 'F11', click: () => { if (win && !win.isDestroyed()) win.setFullScreen(!win.isFullScreen()); } },
        { type: 'separator' },
        { label: '放大', accelerator: 'CmdOrCtrl+=', click: () => { if (win && !win.isDestroyed()) win.webContents.setZoomLevel(Math.min(4, win.webContents.getZoomLevel() + 0.5)); } },
        { label: '缩小', accelerator: 'CmdOrCtrl+-', click: () => { if (win && !win.isDestroyed()) win.webContents.setZoomLevel(Math.max(-3, win.webContents.getZoomLevel() - 0.5)); } },
        { label: '实际大小', accelerator: 'CmdOrCtrl+0', click: () => { if (win && !win.isDestroyed()) win.webContents.setZoomLevel(0); } },
      ]
    },
    {
      label: '检查更新',
      click: () => updater.promptUpdate(win, true)
    },
    {
      label: '帮助',
      submenu: [
        { label: `检查更新（当前 v${app.getVersion()}）`, click: () => updater.promptUpdate(win, true) },
        { label: '打开 GitHub Releases', click: () => shell.openExternal('https://github.com/Eruihhh/quick-dialer/releases') }
      ]
    }
  ]);
  Menu.setApplicationMenu(menu);

  win.once('ready-to-show', () => win.show());

  win.webContents.on('did-fail-load', (_e, code, desc, _url, isMain) => {
    if (!isMain || code === -3) return;
    win.loadURL(errPage('暂时连不上后台服务（' + (desc || code) + '），请确认服务端在运行。'));
    scheduleRetry();
  });

  const themeCss = `
    :root{
      --bg:#F2F5F9 !important; --card:#FFFFFF !important; --ink:#0F172A !important; --muted:#64748B !important;
      --line:#E2E8F0 !important; --soft:#F8FAFC !important;
      --brand:#1E3A8A !important; --brand2:#2563EB !important; --ok:#059669 !important; --okbg:#ECFDF5 !important;
      --warn:#D97706 !important; --warnbg:#FFFBEB !important; --graybg:#F1F5F9 !important; --red:#DC2626 !important; --redbg:#FEF2F2 !important;
    }
    body{background:radial-gradient(1100px 420px at 18% -10%, #DBEAFE 0%, rgba(219,234,254,0) 60%), #F2F5F9 !important;color:#0F172A !important}
    .login-wrap{background:radial-gradient(1000px 520px at 15% -10%, #3B82F6 0%, #1E3A8A 48%, #0F172A 100%) !important}
    .topbar{background:linear-gradient(90deg,#0F172A 0%,#1E3A8A 65%,#1D4ED8 100%) !important;box-shadow:0 2px 12px rgba(15,23,42,.18) !important}
    .kpi,.panel{box-shadow:0 1px 2px rgba(15,23,42,.04),0 2px 8px rgba(15,23,42,.03) !important;border-color:#E2E8F0 !important}
    .kpi{position:relative;overflow:hidden}
    .kpi::before{content:"";position:absolute;left:0;top:0;right:0;height:3px;background:#2563EB}
    .ph{background:#FAFCFF !important}
    #qd-viewer-bar{
      position:fixed;right:16px;bottom:16px;z-index:99999;display:flex;align-items:center;gap:8px;
      background:rgba(15,23,42,.92);color:#fff;padding:7px 10px 7px 12px;border-radius:999px;
      box-shadow:0 8px 24px rgba(15,23,42,.28);font-family:"Segoe UI","Microsoft YaHei",sans-serif;font-size:12px;
      backdrop-filter:blur(6px);
    }
    #qd-viewer-bar .qv-ver{opacity:.82;font-variant-numeric:tabular-nums;font-weight:600}
    #qd-viewer-bar button{
      border:none;border-radius:999px;padding:4px 11px;font-size:12px;font-weight:500;cursor:pointer;
      background:#2563EB;color:#fff;transition:opacity .15s;
    }
    #qd-viewer-bar button.sec{background:rgba(255,255,255,.16)}
    #qd-viewer-bar button:hover{opacity:.88}
  `;

  function injectViewerBarAndTheme() {
    if (!win || win.isDestroyed()) return;
    win.webContents.insertCSS(themeCss).catch(() => {});
    const ver = app.getVersion();
    const js = `
      (function(){
        if (document.getElementById('qd-viewer-bar')) return;
        var bar = document.createElement('div');
        bar.id = 'qd-viewer-bar';
        bar.innerHTML =
          '<span class="qv-ver">v${ver}</span>' +
          '<button type="button" id="qd-v-check">检查更新</button>' +
          '<button type="button" class="sec" id="qd-v-reload">刷新</button>';
        document.body.appendChild(bar);
        document.getElementById('qd-v-check').onclick = function(){
          location.href = 'qd-action://check-update';
        };
        document.getElementById('qd-v-reload').onclick = function(){
          location.reload();
        };
      })();
    `;
    win.webContents.executeJavaScript(js).catch(() => {});
  }

  win.webContents.on('will-navigate', (e, url) => {
    if (url === 'qd-action://check-update') {
      e.preventDefault();
      updater.promptUpdate(win, true);
    }
  });

  win.webContents.on('did-finish-load', () => {
    if (win.webContents.getURL().startsWith(TARGET)) {
      win.setTitle(`快捷拨号 · 通话后台 v${app.getVersion()}`);
    }
    injectViewerBarAndTheme();
  });

  // 外部链接用系统浏览器打开，不在查看器里跳出
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  // 常用快捷键：F5/Ctrl+R 刷新，Ctrl +/- 缩放，F11 全屏
  win.webContents.on('before-input-event', (e, input) => {
    if (input.type !== 'keyDown') return;
    const ctrl = input.control || input.meta;
    if (input.key === 'F5' || (ctrl && input.key.toLowerCase() === 'r')) {
      e.preventDefault();
      win.webContents.reload();
    } else if (input.key === 'F11') {
      e.preventDefault();
      win.setFullScreen(!win.isFullScreen());
    } else if (ctrl && (input.key === '=' || input.key === '+')) {
      e.preventDefault();
      win.webContents.setZoomLevel(Math.min(4, win.webContents.getZoomLevel() + 0.5));
    } else if (ctrl && input.key === '-') {
      e.preventDefault();
      win.webContents.setZoomLevel(Math.max(-3, win.webContents.getZoomLevel() - 0.5));
    } else if (ctrl && input.key === '0') {
      e.preventDefault();
      win.webContents.setZoomLevel(0);
    }
  });

  win.loadURL(TARGET);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });

  app.whenReady().then(() => {
    createWindow();
    updater.scheduleStartupCheck(() => win, 1500);
  });

  app.on('window-all-closed', () => {
    if (retryTimer) clearTimeout(retryTimer);
    app.quit();
  });
}
