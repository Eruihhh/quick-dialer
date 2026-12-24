// 端到端验证：通话计时/接通判定（真实页面 + 假手机端，覆盖新旧两代接口）
// 场景：
//   A 新协议·接通：振铃期只显示已拨出，挂断后查记录确认 → 已接通，时长=真实通话（不含振铃）
//   B 新协议·对方振铃中挂断：时长为 0，判为未接（旧逻辑会显示已接通）
//   C 老协议(1.0 APK)：offhook + duration → 仍按旧规则识别为已接通
const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('path');
const os = require('os');
const http = require('http');

// 测试主进程没有加载 main.js，这里补上与 main.js 同语义的 dial/status 桥接
function getJSON(port, pathname) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port: String(port), path: pathname, timeout: 5000 }, (res) => {
      let b = '';
      res.setEncoding('utf8');
      res.on('data', (d) => { b += d; });
      res.on('end', () => { try { resolve(JSON.parse(b)); } catch (e) { resolve({ ok: false, msg: 'bad json' }); } });
    });
    req.on('error', (e) => resolve({ ok: false, msg: e.message }));
    req.on('timeout', () => req.destroy(new Error('timeout')));
  });
}
ipcMain.handle('status', async (_e, { port }) => {
  const r = await getJSON(port, '/status');
  return { ok: !!r.ok, data: r };
});
ipcMain.handle('dial', async (_e, { port, number, name }) => {
  const r = await getJSON(port, '/dial?number=' + encodeURIComponent(number) +
    '&name=' + encodeURIComponent(name || ''));
  return { ok: !!r.ok, data: r, msg: r.msg };
});
ipcMain.handle('hostname', async () => 'test-host');

app.setPath('userData', path.join(os.tmpdir(), 'qd-dur-test-' + Date.now()));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let timeline = () => ({ ok: true, state: 'idle', duration: 0 });
let t0 = 0;

const srv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://127.0.0.1');
  let body;
  if (u.pathname === '/dial') {
    t0 = Date.now();
    body = { ok: true, number: u.searchParams.get('number') || '' };
  } else if (u.pathname === '/status') {
    body = timeline(Date.now() - t0);
  } else {
    body = { ok: true };
  }
  res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
});

const scenarios = [
  {
    name: 'A 新协议·接通（振铃3.1s + 通话5s）',
    midAt: 1800,
    fn: (ms) => {
      if (ms < 900) return { ok: true, state: 'dialing', number: '13800138000', duration: 0, elapsed: 0, answered: null, resolving: false, source: '' };
      if (ms < 3100) return { ok: true, state: 'ringing', number: '13800138000', duration: 0, elapsed: Math.floor(ms / 1000), answered: null, resolving: false, source: '' };
      if (ms < 3900) return { ok: true, state: 'ringing', number: '13800138000', duration: 0, elapsed: 3, answered: null, resolving: true, source: '' };
      return { ok: true, state: 'idle', number: '13800138000', duration: 5, elapsed: 8, answered: true, resolving: false, source: 'calllog' };
    },
    midMode: '已拨出（振铃/通话）',
    expect: { status: 'connected', dur: 5 }
  },
  {
    name: 'B 新协议·振铃中挂断（拨出3s，对方未接）',
    midAt: 1800,
    fn: (ms) => {
      if (ms < 900) return { ok: true, state: 'dialing', number: '13800138000', duration: 0, elapsed: 0, answered: null, resolving: false, source: '' };
      if (ms < 2600) return { ok: true, state: 'ringing', number: '13800138000', duration: 0, elapsed: Math.floor(ms / 1000), answered: null, resolving: false, source: '' };
      if (ms < 3300) return { ok: true, state: 'ringing', number: '13800138000', duration: 0, elapsed: 3, answered: null, resolving: true, source: '' };
      return { ok: true, state: 'idle', number: '13800138000', duration: 0, elapsed: 3, answered: false, resolving: false, source: 'calllog' };
    },
    midMode: '已拨出（振铃/通话）',
    expect: { status: 'noanswer', dur: 0 }
  },
  {
    name: 'C 老协议(1.0 APK)·接通 5 秒',
    midAt: 1950,
    fn: (ms) => {
      if (ms < 900) return { ok: true, state: 'dialing', number: '13800138000', duration: 0 };
      if (ms < 2200) return { ok: true, state: 'offhook', number: '13800138000', duration: Math.floor(ms / 1000) };
      return { ok: true, state: 'idle', number: '13800138000', duration: 5 };
    },
    midMode: '通话中',
    expect: { status: 'connected', dur: 5 }
  },
  {
    name: 'D 新协议·首次轮询前就结束（秒挂）：立刻收尾，不空等',
    skipMid: true,
    fn: () => ({ ok: true, state: 'idle', number: '13800138000', duration: 0, elapsed: 1, answered: false, resolving: false, source: 'calllog' }),
    expect: { status: 'noanswer', dur: 0, fast: true }
  }
];

app.whenReady().then(async () => {
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  const win = new BrowserWindow({
    width: 1000, height: 720, show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, nodeIntegration: false, sandbox: false
    }
  });
  win.webContents.on('console-message', (_e, level, message) => {
    if (level >= 2) console.log('[renderer:' + level + ']', message);
  });
  const ev = (code) => win.webContents.executeJavaScript(code);
  let fails = 0;
  try {
    await win.loadFile(path.join(__dirname, 'index.html'));
    await sleep(500);
    await ev(`(function(){
      cfg.host = '127.0.0.1'; cfg.port = '${port}';
      connected = true;
      return 'cfg-ok';
    })()`);

    for (const sc of scenarios) {
      timeline = sc.fn;
      await ev(`(function(){
        // 每次拨号前先让上一次轮询停下，避免串台
        if(pollTimer){ clearInterval(pollTimer); pollTimer = null; }
        records.length = 0; pending = null; sawActive = false;
        customers = [{id:'tP', name:'测试客户', phone:'13800138000', status:'new'}];
        $('recs').innerHTML = ''; render();
        dial('tP', null);
        return 'dialed';
      })()`);
      await sleep(sc.midAt || 0);
      const mid = sc.skipMid ? { recs: 0, live: true, mode: sc.midMode || '' } : JSON.parse(await ev(`JSON.stringify({
        recs: records.length,
        live: $('live').classList.contains('on'),
        mode: $('modeTag').textContent,
        time: $('liveTime').textContent
      })`));
      const startedAt = Date.now();
      let rec = null;
      for (let i = 0; i < 25 && !rec; i++) {
        await sleep(400);
        const r = await ev(`records.length ? JSON.stringify(records[records.length - 1]) : ''`);
        if (r) rec = JSON.parse(r);
      }
      const took = Date.now() - startedAt;
      const okMid = sc.skipMid ? true : (mid.recs === 0 && mid.live === true && mid.mode === sc.midMode);
      const okFast = !sc.expect.fast || took < 2500;
      const okRec = !!rec && rec.status === sc.expect.status && rec.dur === sc.expect.dur;
      if (!okMid || !okRec || !okFast) fails++;
      console.log((okMid && okRec && okFast ? 'PASS ' : 'FAIL ') + sc.name + (sc.skipMid ? '（收尾耗时 ' + took + 'ms）' : ''));
      console.log('     MID =', JSON.stringify(mid));
      console.log('     REC =', rec ? JSON.stringify({ status: rec.status, dur: rec.dur, time: rec.time }) : 'null');
    }
    console.log('RESULT: ' + (fails === 0 ? 'ALL-PASS' : fails + '-FAILED'));
  } catch (e) {
    console.log('ERR', e && e.stack || e);
    fails++;
  }
  srv.close();
  app.exit(fails ? 1 : 0);
});
