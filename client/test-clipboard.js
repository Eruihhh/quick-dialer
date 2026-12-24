// 剪贴板监听可行性测试 —— 独立脚本，不改动主程序
// 运行：npx electron test-clipboard.js（Ctrl+C 退出）
// 日志同时写入 test-clipboard.log，便于自动化验证
const { app, clipboard } = require('electron');
const fs = require('fs');
const path = require('path');

const LOG = path.join(__dirname, 'test-clipboard.log');
function log(msg) {
  const line = new Date().toISOString().slice(11, 19) + ' ' + msg;
  console.log(line);
  try { fs.appendFileSync(LOG, line + '\n'); } catch (_) {}
}

// 清洗：去空格、横杠、括号、点，再去 +86 前缀
function clean(s) {
  return String(s).replace(/[\s\-–—().（）]/g, '').replace(/^\+?86/, '');
}
const MOBILE = /^1[3-9]\d{9}$/;

// 识别策略：
// 1) 整段清洗后就是手机号 → 命中
// 2) 号码夹在 ≤30 字符的短文本里（如"张三 13800138000"）→ 提取，
//    且号码前后不能紧贴其他数字，避免从长数字串里截错
function detect(text) {
  const t = String(text || '').trim();
  if (!t) return null;
  if (MOBILE.test(clean(t))) return clean(t);
  if (t.length <= 30) {
    const m = t.match(/1[3-9]\d{9}/);
    if (m) {
      const idx = t.indexOf(m[0]);
      const before = t.slice(0, idx), after = t.slice(idx + 11);
      const noDigits = (s) => s.replace(/\d/g, '').length === s.length;
      if (noDigits(before) && noDigits(after)) return m[0];
    }
  }
  return null;
}

let last = '';
let first = true;

app.whenReady().then(() => {
  log('MONITOR-START pid=' + process.pid);
  setInterval(() => {
    let t = '';
    try { t = clipboard.readText(); } catch (e) { log('READ-ERROR ' + e.message); return; }
    if (first) { first = false; last = t; log('INITIAL len=' + t.length); return; }
    if (t === last) return;   // 无变化，零成本跳过
    last = t;
    const hit = detect(t);
    if (hit) log('HIT number=' + hit + ' raw=' + JSON.stringify(t.slice(0, 60)));
    else log('IGNORE raw=' + JSON.stringify(t.slice(0, 60)));
  }, 1000);
});
