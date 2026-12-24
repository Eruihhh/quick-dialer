// 端到端验证：加载真实界面 → 打开剪贴板拨号开关 → 外部写剪贴板 → 收集结果
// 仅测试用，验证完即删
const { app, BrowserWindow } = require('electron');
const path = require('path');
const clipWatch = require('./clip-watch');

app.whenReady().then(async () => {
  clipWatch.register();
  const win = new BrowserWindow({
    width: 1000, height: 720, show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, nodeIntegration: false, sandbox: false
    }
  });
  win.webContents.on('console-message', (_e, level, message, line, src) => {
    console.log('[renderer:' + level + ']', message, '(' + src + ':' + line + ')');
  });
  win.webContents.on('did-fail-load', (_e, code, desc) => {
    console.log('FAIL-LOAD', code, desc);
    app.exit(1);
  });
  try {
    await win.loadFile(path.join(__dirname, 'index.html'));
    console.log('PAGE-LOADED');

    const on = await win.webContents.executeJavaScript(
      "(function(){ document.getElementById('clipOn').click(); return document.getElementById('clipOn').checked; })()"
    );
    console.log('TOGGLE-ON =', on);

    await win.webContents.executeJavaScript(
      "window.__hits=[]; window.qd.onClipNumber(function(n){ " +
      "window.__hits.push({num:n, bar:document.getElementById('clipBar').className, " +
      "who:document.getElementById('clipWho').textContent}); }); 'ok'"
    );
    console.log('COLLECTOR-READY');

    setTimeout(async () => {
      try {
        const hits = await win.webContents.executeJavaScript("JSON.stringify(window.__hits)");
        console.log('HITS =', hits);
        // 还原：测试期间把开关关掉，不污染真实用户数据
        await win.webContents.executeJavaScript("cfg.clip=false; save(); flushSave(); 'reset'");
      } catch (e) { console.log('EVAL-ERR', e.message); }
      app.exit(0);
    }, 45000);
  } catch (e) {
    console.log('LOAD-ERR', e.message);
    app.exit(1);
  }
});
