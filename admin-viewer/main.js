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
  html,body{height:100%;margin:0;font-family:"Microsoft YaHei","PingFang SC",sans-serif;background:#F5F2EA;color:#2C2C2A}
  .wrap{height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;padding:24px}
  .dot{width:42px;height:42px;border-radius:50%;border:4px solid #D8D2C4;border-top-color:#17324F;animation:sp 1s linear infinite;margin-bottom:18px}
  @keyframes sp{to{transform:rotate(360deg)}}
  h1{font-size:19px;margin:0 0 10px;font-weight:600}
  p{font-size:13px;color:#6B6455;line-height:1.8;margin:4px 0;max-width:560px}
  code{background:#ECE8DE;border-radius:6px;padding:2px 8px;font-family:Consolas,monospace;font-size:12px;color:#17324F}
  a{display:inline-block;margin-top:18px;padding:8px 20px;border-radius:999px;background:#17324F;color:#fff;text-decoration:none;font-size:13px}
  a:hover{background:#24476B}
</style></head><body><div class="wrap">
  <div class="dot"></div>
  <h1>正在连接通话后台…</h1>
  <p>目标地址：<code>${esc(TARGET)}</code></p>
  <p>${esc(msg || '如果后台服务刚刚启动，稍等几秒会自动连上。')}</p>
  <a href="${esc(TARGET)}">立即重试</a>
</div></body></html>`;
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
    title: '快捷拨号 · 通话后台',
    backgroundColor: '#F5F2EA',
    icon: path.join(__dirname, 'build', 'icon.ico'),
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });
  Menu.setApplicationMenu(null);

  win.once('ready-to-show', () => win.show());

  win.webContents.on('did-fail-load', (_e, code, desc, _url, isMain) => {
    if (!isMain || code === -3) return;
    win.loadURL(errPage('暂时连不上后台服务（' + (desc || code) + '），请确认服务端在运行。'));
    scheduleRetry();
  });

  win.webContents.on('did-finish-load', () => {
    if (win.webContents.getURL().startsWith(TARGET)) {
      win.setTitle('快捷拨号 · 通话后台');
    }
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
