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
      --bg:#F1F5F9 !important; --card:#FFFFFF !important; --ink:#0F172A !important; --muted:#64748B !important;
      --line:#E2E8F0 !important; --soft:#F8FAFC !important;
      --brand:#0F172A !important; --brand2:#2563EB !important; --ok:#059669 !important; --okbg:#ECFDF5 !important;
      --warn:#D97706 !important; --warnbg:#FFFBEB !important; --graybg:#F1F5F9 !important; --red:#DC2626 !important; --redbg:#FEF2F2 !important;
    }
    ::-webkit-scrollbar{width:7px;height:7px}
    ::-webkit-scrollbar-track{background:transparent}
    ::-webkit-scrollbar-thumb{background:#CBD5E1;border-radius:999px}
    ::-webkit-scrollbar-thumb:hover{background:#94A3B8}
    body{
      background:radial-gradient(1200px 440px at 14% -12%, #DBEAFE 0%, rgba(219,234,254,0) 60%), #F1F5F9 !important;
      color:#0F172A !important;
      letter-spacing:-0.01em;
    }
    .login-wrap{background:radial-gradient(1000px 540px at 15% -10%, #2563EB 0%, #1E3A8A 46%, #0F172A 100%) !important}
    .login-card{border-radius:22px !important;padding:38px 34px 32px !important;box-shadow:0 28px 70px rgba(15,23,42,.40) !important}

    /* ── 顶部导航条 ── */
    .topbar{
      background:linear-gradient(90deg,#0F172A 0%,#1E293B 45%,#1E3A8A 100%) !important;
      box-shadow:0 4px 18px rgba(15,23,42,.16) !important;
      border-bottom:1px solid rgba(255,255,255,.08) !important;
    }
    .topbar-in{max-width:1320px !important;height:64px !important;padding:0 26px !important;gap:12px !important}
    .topbar .logo{
      width:36px !important;height:36px !important;border-radius:11px !important;
      background:linear-gradient(135deg,#3B82F6 0%,#6366F1 100%) !important;
      box-shadow:0 4px 12px rgba(59,130,246,.35) !important;
    }
    .topbar h1{font-size:16px !important;font-weight:650 !important;letter-spacing:.1px !important}
    .topbar .sub{font-size:11.5px !important;color:rgba(226,232,240,.65) !important;margin-left:4px !important}
    .tbtn{
      height:34px !important;padding:0 13px !important;border-radius:10px !important;
      border:1px solid rgba(255,255,255,.16) !important;background:rgba(255,255,255,.09) !important;
      font-size:12.5px !important;font-weight:500 !important;transition:all .16s !important;
    }
    .tbtn:hover{background:rgba(255,255,255,.18) !important;border-color:rgba(255,255,255,.3) !important}
    .qd-top-ver{
      font-size:11px;font-weight:600;color:#BFDBFE;background:rgba(59,130,246,.22);
      border:1px solid rgba(147,197,253,.32);border-radius:999px;padding:3px 9px;
      font-variant-numeric:tabular-nums;white-space:nowrap;
    }
    .qd-top-upd{
      height:34px;padding:0 13px;border-radius:10px;border:1px solid rgba(147,197,253,.4);
      background:rgba(37,99,235,.32);color:#fff;font-size:12.5px;font-weight:500;
      cursor:pointer;display:inline-flex;align-items:center;gap:5px;white-space:nowrap;transition:all .16s;
    }
    .qd-top-upd:hover{background:rgba(37,99,235,.55);border-color:rgba(191,219,254,.65)}

    /* ── 主布局与留白 ── */
    main{max-width:1320px !important;padding:24px 26px 56px !important}

    /* ── 筛选条 ── */
    .filters{
      border-radius:16px !important;padding:12px 16px !important;margin-bottom:20px !important;
      gap:10px !important;border:1px solid #E2E8F0 !important;
      box-shadow:0 1px 3px rgba(15,23,42,.04),0 6px 20px rgba(15,23,42,.03) !important;
    }
    .chips{border-radius:11px !important;padding:4px !important;background:#F1F5F9 !important;border-color:#E2E8F0 !important}
    .chip{border-radius:8px !important;padding:6px 14px !important;font-weight:500 !important}
    .chip.on{color:#1D4ED8 !important;box-shadow:0 2px 6px rgba(15,23,42,.09) !important}
    .filters input[type=date],.filters select{
      height:34px !important;border-radius:9px !important;border-color:#CBD5E1 !important;padding:0 10px !important;
    }

    /* ── KPI 卡片高级排版 ── */
    .kpis{gap:16px !important;margin-bottom:20px !important}
    .kpi{
      border-radius:18px !important;padding:20px 22px 18px !important;
      border:1px solid #E2E8F0 !important;position:relative;overflow:hidden;
      box-shadow:0 1px 3px rgba(15,23,42,.04),0 6px 18px rgba(15,23,42,.03) !important;
      transition:transform .16s,box-shadow .16s,border-color .16s !important;
    }
    .kpi:hover{
      transform:translateY(-2px) !important;
      border-color:#CBD5E1 !important;
      box-shadow:0 8px 24px rgba(15,23,42,.08) !important;
    }
    .kpi::before{content:"";position:absolute;left:0;top:0;right:0;height:3.5px;background:#2563EB}
    .kpi:nth-child(2)::before{background:#059669}
    .kpi:nth-child(3)::before{background:#D97706}
    .kpi:nth-child(4)::before{background:#4F46E5}
    .kpi:nth-child(5)::before{background:#0284C7}
    .kpi .k{font-size:12.5px !important;font-weight:500 !important;color:#475569 !important}
    .kpi .v{font-size:32px !important;font-weight:700 !important;margin-top:10px !important;color:#0F172A !important;letter-spacing:-.6px !important}
    .kpi .d{font-size:12px !important;color:#94A3B8 !important;margin-top:7px !important}

    /* ── 面板、表格与图表 ── */
    .panel{
      border-radius:18px !important;margin-bottom:20px !important;
      border:1px solid #E2E8F0 !important;
      box-shadow:0 1px 3px rgba(15,23,42,.04),0 6px 20px rgba(15,23,42,.03) !important;
    }
    .ph{padding:15px 20px !important;background:#FAFCFF !important;border-bottom:1px solid #E2E8F0 !important}
    .ph h2{font-size:14.5px !important;font-weight:650 !important;color:#0F172A !important}
    .tbl th{
      padding:11px 18px !important;background:#F8FAFC !important;color:#475569 !important;
      font-size:12px !important;font-weight:600 !important;letter-spacing:.01em;
    }
    .tbl td{padding:13px 18px !important;border-bottom:1px solid #F1F5F9 !important;font-size:13.5px !important}
    .tbl tbody tr.clickable:hover{background:#F8FAFC !important}
    .tbl tbody tr.sel{background:#EFF6FF !important}
    .cbar{border-radius:6px 6px 0 0 !important}
    .cbar.main{background:linear-gradient(180deg,#3B82F6 0%,#1D4ED8 100%) !important}
    .cbar.conn{background:linear-gradient(180deg,#34D399 0%,#059669 100%) !important}
    .rec-tools{padding:12px 18px !important;gap:10px !important;background:#FCFDFE !important}
    .rec-tools input,.rec-tools select,.btn{height:34px !important;border-radius:9px !important}
    .pager{padding:12px 18px !important;background:#FAFCFF !important}

    /* ── 右下角迷你下载进度条卡片（仅下载时出现，平时隐藏） ── */
    .qd-upd-float{
      position:fixed;right:18px;bottom:18px;width:276px;z-index:99999;
      background:#fff;border:1px solid #CBD5E1;border-radius:14px;
      padding:12px 14px;box-shadow:0 12px 30px rgba(15,23,42,.18);
      display:none;flex-direction:column;gap:8px;
      font-family:"Segoe UI","Microsoft YaHei",sans-serif;
    }
    .qd-upd-float.on{display:flex}
    .qd-upd-float.ready{border-color:#6EE7B7;background:linear-gradient(180deg,#ECFDF5 0%,#FFFFFF 65%)}
    .qd-upd-float.err{border-color:#FECACA;background:linear-gradient(180deg,#FEF2F2 0%,#FFFFFF 65%)}
    .qd-uf-head{display:flex;align-items:center;justify-content:space-between;gap:8px}
    .qd-uf-title{font-size:12.5px;font-weight:600;color:#0F172A;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .qd-uf-pct{font-size:11.5px;font-weight:600;color:#2563EB;font-variant-numeric:tabular-nums}
    .qd-upd-float.ready .qd-uf-pct{color:#059669}
    .qd-upd-float.err .qd-uf-pct{color:#DC2626}
    .qd-uf-bar{height:6px;background:#E2E8F0;border-radius:999px;overflow:hidden}
    .qd-uf-fill{height:100%;width:0%;background:linear-gradient(90deg,#2563EB,#4F46E5);border-radius:999px;transition:width .15s linear}
    .qd-upd-float.ready .qd-uf-fill{background:linear-gradient(90deg,#059669,#10B981)}
    .qd-uf-detail{font-size:11px;color:#64748B;font-variant-numeric:tabular-nums}
    .qd-uf-btns{display:flex;justify-content:flex-end;gap:6px}
    .qd-uf-btn{
      height:26px;padding:0 10px;border-radius:7px;border:1px solid #CBD5E1;
      background:#fff;color:#334155;font-size:11.5px;font-weight:500;cursor:pointer;display:inline-flex;align-items:center;
    }
    .qd-uf-btn:hover{background:#F1F5F9}
    .qd-uf-btn.pri{background:#059669;border-color:#059669;color:#fff;display:none}
    .qd-uf-btn.pri:hover{background:#047857}
  `;

  function injectViewerBarAndTheme() {
    if (!win || win.isDestroyed()) return;
    win.webContents.insertCSS(themeCss).catch(() => {});
    const ver = app.getVersion();
    const js = `
      (function(){
        var old = document.getElementById('qd-viewer-bar');
        if (old) old.remove();
        var topbar = document.querySelector('.topbar-in');
        if (topbar && !document.getElementById('qd-top-upd')) {
          var badge = document.createElement('span');
          badge.className = 'qd-top-ver';
          badge.id = 'qd-top-ver';
          badge.textContent = 'v${ver}';

          var btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'qd-top-upd';
          btn.id = 'qd-top-upd';
          btn.textContent = '检查更新';
          btn.onclick = function(){ location.href = 'qd-action://check-update'; };

          var firstBtn = topbar.querySelector('.tbtn');
          if (firstBtn) {
            topbar.insertBefore(badge, firstBtn);
            topbar.insertBefore(btn, firstBtn);
          } else {
            topbar.appendChild(badge);
            topbar.appendChild(btn);
          }
        }
        if (!document.getElementById('qd-upd-float')) {
          var card = document.createElement('div');
          card.id = 'qd-upd-float';
          card.className = 'qd-upd-float';
          card.innerHTML =
            '<div class="qd-uf-head"><span class="qd-uf-title" id="qd-uf-title"></span><span class="qd-uf-pct" id="qd-uf-pct">0%</span></div>' +
            '<div class="qd-uf-bar"><div class="qd-uf-fill" id="qd-uf-fill"></div></div>' +
            '<div class="qd-uf-detail" id="qd-uf-detail"></div>' +
            '<div class="qd-uf-btns">' +
              '<button type="button" class="qd-uf-btn" id="qd-uf-cancel">取消更新</button>' +
              '<button type="button" class="qd-uf-btn pri" id="qd-uf-install">重启更新</button>' +
            '</div>';
          document.body.appendChild(card);
          document.getElementById('qd-uf-cancel').onclick = function(){ location.href = 'qd-action://cancel-update'; };
          document.getElementById('qd-uf-install').onclick = function(){ location.href = 'qd-action://install-update'; };
        }
      })();
    `;
    win.webContents.executeJavaScript(js).catch(() => {});
  }

  win.webContents.on('will-navigate', (e, url) => {
    if (url === 'qd-action://check-update') {
      e.preventDefault();
      updater.promptUpdate(win);
    } else if (url === 'qd-action://cancel-update') {
      e.preventDefault();
      updater.cancelDownload(win);
    } else if (url === 'qd-action://install-update') {
      e.preventDefault();
      updater.installDownloaded(win);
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
  });

  app.on('window-all-closed', () => {
    if (retryTimer) clearTimeout(retryTimer);
    app.quit();
  });
}
