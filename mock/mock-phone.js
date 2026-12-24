/**
 * 模拟手机端 —— 没有安卓手机时，用它验证 Windows 客户端全流程
 *
 * 启动:  node mock-phone.js [端口]
 * 默认监听 8723，接口与 1.1 版安卓 App 一致：
 *   GET /ping
 *   GET /dial?number=13800138000&name=张伟
 *   GET /status
 *
 * 状态机：dialing → ringing（已拨出，振铃/通话系统分不清）
 * → resolving（挂断后查通话记录）→ idle，最终给 answered + duration。
 */

const http = require('http');
const url = require('url');

const PORT = parseInt(process.argv[2], 10) || 8723;

let state = 'idle';        // idle | dialing | ringing | error
let number = '';
let name = '';
let dialAt = 0;
let lastDuration = 0;      // 真实通话秒数（仅接通后）
let lastElapsed = 0;       // 拨出到挂断总秒数（含振铃）
let lastAnswered = false;
let source = '';
let resolving = false;
let callCount = 0;
let timers = [];

const DIAL_MS = 1200;      // 拨出 → 振铃
const RING_MS = 2200;      // 振铃等待（第 3 通到这里就挂）
const TALK_MS = 6000;      // 接通后模拟通话
const RESOLVE_MS = 600;    // 挂断后“查通话记录”耗时

function clearTimers() {
  timers.forEach(clearTimeout);
  timers = [];
}

function now() {
  return Math.floor(Date.now() / 1000);
}

function status() {
  const inCall = (state === 'ringing');
  return {
    ok: true,
    state: state,
    number: number,
    duration: inCall ? 0 : lastDuration,
    elapsed: inCall ? Math.floor((Date.now() - dialAt) / 1000) : lastElapsed,
    answered: (state !== 'idle') ? null : lastAnswered,
    resolving: resolving,
    source: source,
    at: now()
  };
}

function endCall(answered, talkSec) {
  resolving = true;
  timers.push(setTimeout(() => {
    lastAnswered = answered;
    lastDuration = answered ? talkSec : 0;
    lastElapsed = Math.max(0, Math.floor((Date.now() - dialAt) / 1000));
    source = 'calllog';
    resolving = false;
    state = 'idle';
    console.log('[状态] 结束：' + (answered ? ('接通 ' + lastDuration + ' 秒') : '未接通') +
                '（拨出共 ' + lastElapsed + ' 秒）');
  }, RESOLVE_MS));
}

function startCall(num, who) {
  clearTimers();
  callCount++;
  number = num;
  name = who || '';
  dialAt = Date.now();
  lastDuration = 0;
  lastElapsed = 0;
  lastAnswered = false;
  source = '';
  resolving = false;
  state = 'dialing';

  // 每第 3 通模拟未接通，用于验证"未接"的记录逻辑
  const noAnswer = (callCount % 3 === 0);

  console.log('[dial] #' + callCount + ' ' + name + ' ' + num +
              (noAnswer ? '  (本次模拟未接通)' : ''));

  timers.push(setTimeout(() => {
    state = 'ringing';
    console.log('[状态] 已拨出（振铃或通话，系统不区分）');
    if (noAnswer) {
      timers.push(setTimeout(() => endCall(false, 0), RING_MS));
      return;
    }
    timers.push(setTimeout(() => {
      console.log('[状态] 对方接起（本端此时无法上报，挂断后结算）');
      timers.push(setTimeout(() => endCall(true, Math.floor(TALK_MS / 1000)), TALK_MS));
    }, RING_MS));
  }, DIAL_MS));
}

const server = http.createServer((req, res) => {
  const parsed = url.parse(req.url, true);
  const p = parsed.pathname;
  const q = parsed.query || {};

  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Access-Control-Allow-Origin', '*');

  let body;

  if (p === '/ping') {
    body = { ok: true, app: 'mock-phone', port: PORT };
  } else if (p === '/status') {
    body = status();
  } else if (p === '/dial') {
    const num = String(q.number || '').trim();
    if (!num) {
      body = { ok: false, msg: '缺少 number 参数' };
    } else {
      startCall(num, q.name);
      body = { ok: true, number: num };
    }
  } else {
    body = { ok: false, msg: 'not found' };
  }

  console.log('  <- ' + req.method + ' ' + req.url + '  =>  ' +
              (body.ok ? 'ok' : 'fail: ' + body.msg));

  res.writeHead(200);
  res.end(JSON.stringify(body));
});

server.listen(PORT, '0.0.0.0', () => {
  console.log('==========================================');
  console.log(' 模拟手机端已启动');
  console.log(' 监听端口: ' + PORT);
  console.log(' 本机地址: http://127.0.0.1:' + PORT);
  console.log(' 客户端里请填 127.0.0.1 / ' + PORT);
  console.log(' 不要关闭这个窗口，它就是"手机"');
  console.log('==========================================');
});

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') {
    console.error('端口 ' + PORT + ' 已被占用，换一个：node mock-phone.js 8724');
  } else {
    console.error(e.message);
  }
  process.exit(1);
});
