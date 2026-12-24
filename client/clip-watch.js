// 剪贴板拨号 · 主进程模块
// 轮询剪贴板，识别出手机号就推送给界面弹确认条。
// 主进程读剪贴板不需要窗口焦点，程序缩在后台也能收到；
// 1 秒一轮，内容没变直接跳过，CPU 开销可忽略。
const { clipboard, ipcMain, BrowserWindow } = require('electron');

let timer = null;
let lastText = null;
let selfText = '';          // 本程序自己写入的内容，5 秒内不触发
let selfAt = 0;
let lastHit = { num: '', at: 0 };

const MOBILE = /^1[3-9]\d{9}$/;

// 清洗：去空格、横杠、括号、点，再去 +86 前缀
function clean(s) {
  return String(s).replace(/[\s\-–—().（）]/g, '').replace(/^\+?86/, '');
}

// 识别策略：整段清洗后是手机号 → 命中；否则若号码夹在 ≤30 字符的
// 短文本里（如"张三 138…请回电"）→ 提取，且号码前后不能紧贴其他数字，
// 避免从订单号这类长数字串里截错。
function detect(text) {
  const t = String(text || '').trim();
  if (!t) return null;
  const n = clean(t);
  if (MOBILE.test(n)) return n;
  if (t.length <= 30) {
    const m = t.match(/1[3-9]\d{9}/);
    if (m) {
      const idx = t.indexOf(m[0]);
      const before = t.slice(0, idx);
      const after = t.slice(idx + 11);
      const noDigits = (s) => s.replace(/\d/g, '').length === s.length;
      if (noDigits(before) && noDigits(after)) return m[0];
    }
  }
  return null;
}

function register() {
  ipcMain.handle('clip-watch', (_e, enabled) => {
    if (enabled && !timer) {
      lastText = null;
      timer = setInterval(() => {
        let t = '';
        try { t = clipboard.readText(); } catch (_) { return; }
        if (t === lastText) return;
        lastText = t;
        // 本程序 5 秒内自己写入的内容不触发（如「复制号码」按钮）
        if (t && t === selfText && Date.now() - selfAt < 5000) return;
        const num = detect(t);
        if (!num) return;
        // 同一号码 30 秒内只提醒一次
        if (num === lastHit.num && Date.now() - lastHit.at < 30000) return;
        lastHit = { num, at: Date.now() };
        const win = BrowserWindow.getAllWindows()[0];
        if (win && !win.isDestroyed()) win.webContents.send('clip-number', num);
      }, 1000);
    } else if (!enabled && timer) {
      clearInterval(timer);
      timer = null;
    }
    return { ok: true };
  });
}

// 主进程自己往剪贴板写内容时调用，避免监听器把自己的写入当成新复制
function markSelf(text) {
  selfText = String(text || '');
  selfAt = Date.now();
}

module.exports = { register, markSelf, detect };
