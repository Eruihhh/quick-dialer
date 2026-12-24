// 临时端到端验证：真实界面 + 真实 hub-client → 局域网后台
// 运行前后台服务需已在 127.0.0.1:8730 启动
const { app, BrowserWindow } = require('electron');
const path = require('path');
const os = require('os');

app.setPath('userData', path.join(os.tmpdir(), 'qd-hub-test-' + Date.now()));
const hubClient = require('./hub-client');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

app.whenReady().then(async () => {
  hubClient.register();
  const win = new BrowserWindow({
    width: 1000, height: 720, show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, nodeIntegration: false, sandbox: false
    }
  });
  win.webContents.on('console-message', (_e, level, message) => {
    console.log('[renderer:' + level + ']', message);
  });
  win.webContents.on('did-fail-load', (_e, code, desc) => {
    console.log('FAIL-LOAD', code, desc);
    app.exit(1);
  });
  const ev = (code) => win.webContents.executeJavaScript(code);
  try {
    await win.loadFile(path.join(__dirname, 'index.html'));
    console.log('PAGE-LOADED');
    await sleep(600);

    // 1) 填后台设置 + 塞两条旧格式历史记录（无 ts/rid）+ 勾选开启 → 应自动补传
    console.log('STEP1', await ev(`(function(){
      cfg.hub = {url:'http://127.0.0.1:8730', dev:'测试电脑-A', devid:'test-dev-1'};
      $('hubUrl').value = cfg.hub.url; $('hubDev').value = cfg.hub.dev;
      records.push({id:'old1', name:'老客户赵六', phone:'13600136000', status:'connected', dur:42, day:'Wed Dec 23 2026', time:'09:15'});
      records.push({id:'old2', name:'老客户孙七', phone:'13700137001', status:'noanswer', dur:0, day:'Wed Dec 23 2026', time:'09:20'});
      save(); flushSave();
      hubSettingsChanged();
      return JSON.stringify({outbox:outbox.length, state:$('hubState').textContent});
    })()`));
    await sleep(1600);
    console.log('STEP1-AFTER', await ev(`JSON.stringify({outbox:outbox.length, state:$('hubState').textContent})`));

    // 2) 新通话结束 → 自动上报
    console.log('STEP2', await ev(`(function(){
      pending = {id:'c9', name:'新客户', phone:'13512345678', t0:Date.now()};
      finishCall(88);
      var last = records[records.length-1];
      return JSON.stringify({hasRid:!!last.rid, hasTs:!!last.ts, outbox:outbox.length, state:$('hubState').textContent});
    })()`));
    await sleep(1300);
    console.log('STEP2-AFTER', await ev(`JSON.stringify({outbox:outbox.length, state:$('hubState').textContent})`));

    // 3) 断网：改成不可达端口再来一通 → 应进队列并提示重试
    console.log('STEP3', await ev(`(function(){
      cfg.hub.url = 'http://127.0.0.1:8799'; save(); flushSave();
      pending = {id:'c10', name:'断网客户', phone:'13811112222', t0:Date.now()};
      finishCall(15);
      return JSON.stringify({outbox:outbox.length, state:$('hubState').textContent});
    })()`));
    await sleep(1600);
    console.log('STEP3-AFTER', await ev(`JSON.stringify({outbox:outbox.length, state:$('hubState').textContent})`));

    // 4) 恢复地址 → 触发补传，队列应清空
    await ev(`(function(){
      cfg.hub.url = 'http://127.0.0.1:8730'; $('hubUrl').value = cfg.hub.url;
      hubSettingsChanged(); return 'ok';
    })()`);
    await sleep(1800);
    console.log('STEP4-AFTER', await ev(`JSON.stringify({outbox:outbox.length, state:$('hubState').textContent})`));

    // 5) 再触发一次全量补传（模拟重复开启）→ 本地队列应立即清空，服务端不应重复计数
    await ev(`hubSettingsChanged(); 'again'`);
    await sleep(1300);
    console.log('STEP5-AFTER', await ev(`JSON.stringify({outbox:outbox.length, state:$('hubState').textContent})`));

    app.exit(0);
  } catch (e) {
    console.log('ERR', e && e.stack || e);
    app.exit(1);
  }
});
