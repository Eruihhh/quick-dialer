const { app, BrowserWindow, ipcMain, dialog, clipboard } = require('electron');
const path = require('path');
const http = require('http');
const fs = require('fs');
const XLSX = require('xlsx');
const clipWatch = require('./clip-watch');
const hubClient = require('./hub-client');
const updater = require('./updater');

const MAX_ROWS = 20000;   // 单表最多读取行数，防止超大文件卡死界面

// 启动优化：砍掉 39MB 里用不到的语言包（只留中文/英文），并降硬件开销。
// 必须在 ready 之前做，越早越省。
const LANGS = new Set(['zh-CN', 'zh-TW', 'en-US', 'en-GB']);
try {
  const loc = path.join(process.resourcesPath, 'locales');
  if (fs.existsSync(loc)) {
    fs.readdirSync(loc).forEach((f) => {
      if (!f.endsWith('.pak')) return;
      const code = f.slice(0, -4);
      if (!LANGS.has(code)) {
        try { fs.unlinkSync(path.join(loc, f)); } catch (_) {}
      }
    });
  }
} catch (_) {}
app.commandLine.appendSwitch('disable-gpu');
app.commandLine.appendSwitch('disable-software-rasterizer');

function getJSON(host, port, pathname, timeout) {
  const ms = timeout || 3500;
  return new Promise((resolve, reject) => {
    // agent:false —— 每次新建连接。
    // Node 19 起 globalAgent 默认 keepAlive=true 会复用 socket，通话中手机
    // 可能因省电/重新关联 Wi-Fi 把闲置连接关掉，复用到死连接就会 ECONNRESET。
    // 局域网内建连接的成本可以忽略，换来的是不再有这种随机失败。
    const req = http.get({ host, port, path: pathname, timeout: ms, agent: false }, (res) => {
      let buf = '';
      res.setEncoding('utf8');
      res.on('data', (d) => { buf += d; });
      res.on('end', () => {
        try {
          resolve(JSON.parse(buf));
        } catch (e) {
          reject(new Error('返回内容不是 JSON：' + String(buf).slice(0, 80)));
        }
      });
    });
    req.on('timeout', () => req.destroy(new Error('连接超时')));
    req.on('error', (e) => {
      if (e.code === 'ECONNREFUSED') reject(new Error('手机端服务未启动或端口不通'));
      else if (e.code === 'EHOSTUNREACH') reject(new Error('手机不在线'));
      else if (e.code === 'ECONNRESET') reject(new Error('连接被重置'));
      else reject(e);
    });
  });
}

ipcMain.handle('ping', async (_e, { host, port }) => {
  try {
    const r = await getJSON(host, port, '/ping');
    return { ok: !!r.ok, data: r };
  } catch (e) {
    return { ok: false, msg: e.message };
  }
});

ipcMain.handle('status', async (_e, { host, port, timeout }) => {
  try {
    const r = await getJSON(host, port, '/status', timeout || 3500);
    return { ok: !!r.ok, data: r };
  } catch (e) {
    return { ok: false, msg: e.message };
  }
});

ipcMain.handle('dial', async (_e, { host, port, number, name }) => {
  try {
    if (!number) return { ok: false, msg: '号码为空' };
    const q = '/dial?number=' + encodeURIComponent(number) +
              '&name=' + encodeURIComponent(name || '');
    const r = await getJSON(host, port, q, 8000);
    return { ok: !!r.ok, data: r, msg: r.msg };
  } catch (e) {
    return { ok: false, msg: e.message };
  }
});

// 复制文本到剪贴板（渲染进程 navigator.clipboard 失败时的兜底）
// 记下自己写入的内容，剪贴板监听据此跳过，避免"复制号码→弹拨号确认"死循环
ipcMain.handle('copy-text', async (_e, text) => {
  try {
    clipWatch.markSelf(String(text || ''));
    clipboard.writeText(String(text || ''));
    return { ok: true };
  } catch (e) {
    return { ok: false, msg: e.message };
  }
});

// ── 名单导入：选文件 + 解析表格 ─────────────────────────────
// 渲染进程没有文件系统权限，读表统一在主进程做，再把二维数组回传
ipcMain.handle('pick-sheet', async () => {
  const r = await dialog.showOpenDialog({
    title: '选择客户名单',
    properties: ['openFile'],
    filters: [
      { name: '表格文件', extensions: ['xlsx', 'xls', 'csv'] },
      { name: '全部文件', extensions: ['*'] }
    ]
  });
  if (r.canceled || !r.filePaths || !r.filePaths.length) {
    return { ok: false, canceled: true };
  }
  return readWorkbook(r.filePaths[0]);
});

// 拖文件进来时直接按路径读，省掉选择框
ipcMain.handle('read-sheet', async (_e, filePath) => {
  try {
    if (!filePath || !fs.existsSync(filePath)) {
      return { ok: false, msg: '文件不存在或已被移动' };
    }
    return readWorkbook(filePath);
  } catch (e) {
    return { ok: false, msg: '读取失败：' + e.message };
  }
});

// 只解析一次，多个 sheet 一起带回去，切换工作表不用重读文件
function readWorkbook(file) {
  let wb;
  try {
    wb = XLSX.readFile(file, { cellDates: false, cellText: true, cellNF: false });
  } catch (e) {
    return { ok: false, msg: '无法解析该文件：' + e.message };
  }
  if (!wb.SheetNames || !wb.SheetNames.length) {
    return { ok: false, msg: '这个文件里没有任何工作表' };
  }

  const sheets = [];
  wb.SheetNames.forEach((name) => {
    const ws = wb.Sheets[name];
    if (!ws) return;
    let rows;
    try {
      // raw:false → 取单元格的显示文本，避免长号码被当成科学计数法
      rows = XLSX.utils.sheet_to_json(ws, {
        header: 1, raw: false, defval: '', blankrows: false
      });
    } catch (e) {
      rows = [];
    }
    const truncated = rows.length > MAX_ROWS;
    if (truncated) rows = rows.slice(0, MAX_ROWS);
    // 每格转成字符串并去掉首尾空格和不可见字符
    const grid = rows.map((row) =>
      (row || []).map((v) => String(v == null ? '' : v).replace(/\u00a0/g, ' ').trim())
    );
    sheets.push({ name, grid, truncated, totalRows: rows.length });
  });

  let stat = null;
  try { stat = fs.statSync(file); } catch (e) {}

  return {
    ok: true,
    file,
    fileName: path.basename(file),
    fileSize: stat ? stat.size : 0,
    sheets
  };
}

// ── 导出：把二维数组写成 xlsx ───────────────────────────────
function dispWidth(v) {
  const s = String(v == null ? '' : v);
  let n = 0;
  for (const ch of s) n += /[\u4e00-\u9fa5\u3000-\u303f\uff00-\uffef]/.test(ch) ? 2 : 1;
  return n;
}

ipcMain.handle('save-xlsx', async (_e, payload) => {
  const p = payload || {};
  const sheets = p.sheets || [];
  if (!sheets.length) return { ok: false, msg: '没有可导出的内容' };

  const r = await dialog.showSaveDialog({
    title: p.title || '导出为 Excel',
    defaultPath: (function () {
      const def = p.defaultPath || 'export.xlsx';
      // 只给了文件名时，默认落到桌面
      return /[/\\]/.test(def) ? def : path.join(app.getPath('desktop'), def);
    })(),
    filters: [{ name: 'Excel 工作簿', extensions: ['xlsx'] }]
  });
  if (r.canceled || !r.filePath) return { ok: false, canceled: true };

  let file = r.filePath;
  if (!/\.xlsx$/i.test(file)) file += '.xlsx';

  try {
    const wb = XLSX.utils.book_new();
    sheets.forEach((s) => {
      const ws = XLSX.utils.aoa_to_sheet(s.aoa);
      // 按内容估算列宽，中文按两个字符算
      const cols = (s.aoa[0] || []).map((_, i) => {
        let w = 8;
        s.aoa.forEach((row) => { w = Math.max(w, dispWidth(row[i]) + 2); });
        return { wch: Math.min(46, w) };
      });
      if (cols.length) ws['!cols'] = cols;
      XLSX.utils.book_append_sheet(wb, ws, String(s.name || 'Sheet1').slice(0, 31));
    });
    XLSX.writeFile(wb, file);
    const st = fs.statSync(file);
    return { ok: true, file, fileName: path.basename(file), fileSize: st.size };
  } catch (e) {
    return { ok: false, msg: '写入失败：' + e.message };
  }
});

// ── 内置模拟手机端 ─────────────────────────────────────────
// 以前靠 mock-phone.js + cmd 窗口，打包成 exe 后没有控制台可用，
// 所以把同一套状态机搬进主进程，由界面上的开关控制。
// 状态机与 1.1 版安卓端一致：dialing → ringing（振铃/通话系统不区分）
// → 挂断后 resolving（正在查通话记录）→ idle，最终给 answered + duration。
let mock = null;              // { srv, port }
let mockState = 'idle';
let mockNumber = '';
let mockDialAt = 0;
let mockLast = 0;             // 上一通真实通话时长（秒）
let mockLastElapsed = 0;      // 上一通从拨出到挂断的总秒数（含振铃）
let mockLastAnswered = false;
let mockSource = '';
let mockResolving = false;
let mockCount = 0;
let mockTimers = [];

const MOCK_DIAL_MS = 1200;    // 拨出 → 振铃
const MOCK_RING_MS = 2200;    // 振铃等待（第 3 通到这里就挂）
const MOCK_TALK_MS = 6000;    // 接通后模拟通话
const MOCK_RESOLVE_MS = 600;  // 挂断后“查通话记录”的耗时

function mockClear() { mockTimers.forEach(clearTimeout); mockTimers = []; }

function mockStatusJson() {
  const now = Date.now();
  const inCall = (mockState === 'ringing');
  const elapsed = inCall ? Math.floor((now - mockDialAt) / 1000) : mockLastElapsed;
  return {
    ok: true, state: mockState, number: mockNumber,
    duration: inCall ? 0 : mockLast,
    elapsed: elapsed,
    answered: (mockState !== 'idle') ? null : mockLastAnswered,
    resolving: mockResolving,
    source: mockSource,
    at: Math.floor(now / 1000)
  };
}

function mockEnd(answered, talkSec) {
  mockResolving = true;       // 挂断后先保持“进行中”，查完通话记录才出结果
  mockTimers.push(setTimeout(() => {
    mockLastAnswered = answered;
    mockLast = answered ? talkSec : 0;
    mockLastElapsed = Math.max(0, Math.floor((Date.now() - mockDialAt) / 1000));
    mockSource = 'calllog';
    mockResolving = false;
    mockState = 'idle';
  }, MOCK_RESOLVE_MS));
}

function mockDial(num) {
  mockClear();
  mockCount++;
  mockNumber = num;
  mockDialAt = Date.now();
  mockLast = 0; mockLastElapsed = 0; mockLastAnswered = false;
  mockSource = ''; mockResolving = false;
  mockState = 'dialing';

  const noAnswer = (mockCount % 3 === 0);   // 每第 3 通模拟未接通

  mockTimers.push(setTimeout(() => {
    mockState = 'ringing';                  // 已拨出：振铃或通话，系统分不清
    if (noAnswer) {
      mockTimers.push(setTimeout(() => mockEnd(false, 0), MOCK_RING_MS));
      return;
    }
    mockTimers.push(setTimeout(() => {
      // 对方接起，但手机端此刻无法上报，通话时长挂断后才结算
      mockTimers.push(setTimeout(() => mockEnd(true, Math.floor(MOCK_TALK_MS / 1000)), MOCK_TALK_MS));
    }, MOCK_RING_MS));
  }, MOCK_DIAL_MS));
}

ipcMain.handle('mock-start', async (_e, { port }) => {
  if (mock) return { ok: true, port: mock.port, already: true };
  const p = parseInt(port, 10) || 8723;

  return await new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const u = new URL(req.url, 'http://127.0.0.1');
      let body;
      if (u.pathname === '/ping') {
        body = { ok: true, app: 'mock-phone', port: p };
      } else if (u.pathname === '/status') {
        body = mockStatusJson();
      } else if (u.pathname === '/dial') {
        const num = String(u.searchParams.get('number') || '').trim();
        if (!num) { body = { ok: false, msg: '缺少 number 参数' }; }
        else { mockDial(num); body = { ok: true, number: num }; }
      } else {
        body = { ok: false, msg: 'not found' };
      }
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Connection': 'close'      // 与安卓端一致，都走短连接
      });
      res.end(JSON.stringify(body));
    });

    srv.once('error', (e) => {
      resolve({
        ok: false,
        msg: e.code === 'EADDRINUSE'
          ? ('端口 ' + p + ' 已被占用，先关掉占用它的程序')
          : e.message
      });
    });

    // 只监听回环地址，模拟端不对外暴露
    srv.listen(p, '127.0.0.1', () => {
      mock = { srv, port: p };
      resolve({ ok: true, port: p });
    });
  });
});

ipcMain.handle('mock-stop', async () => {
  if (!mock) return { ok: true };
  mockClear();
  await new Promise((r) => mock.srv.close(() => r()));
  mock = null;
  mockState = 'idle'; mockNumber = ''; mockDialAt = 0; mockLast = 0;
  mockLastElapsed = 0; mockLastAnswered = false; mockSource = '';
  mockResolving = false; mockCount = 0;
  return { ok: true };
});

let mainWin = null;

function createWindow() {
  const win = new BrowserWindow({
    width: 1000,
    height: 720,
    minWidth: 820,
    minHeight: 560,
    title: '快捷拨号',
    backgroundColor: '#F7F7F5',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });
  mainWin = win;
  win.on('closed', () => { if (mainWin === win) mainWin = null; });
  win.setMenuBarVisibility(false);
  win.loadFile(path.join(__dirname, 'index.html'));
}

app.whenReady().then(() => {
  clipWatch.register();
  hubClient.register();
  const updateOpts = {
    assetMatcher: (a) => /setup|安装程序/i.test(a.name || '')
  };
  updater.registerIpc(() => mainWin, updateOpts);
  createWindow();
  updater.scheduleStartupCheck(() => mainWin, updateOpts);
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
