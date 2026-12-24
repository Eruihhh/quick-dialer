// ── 上报后台：主进程 HTTP 请求 ───────────────────────────────
// 渲染进程是 file:// 页面，直接 fetch 局域网地址会跨域；统一由主进程发。
// 地址由界面配置，http/https 都支持——以后后台挪到公网只改地址，不用重新打包。
const { ipcMain } = require('electron');
const http = require('http');
const https = require('https');
const os = require('os');

function normHubUrl(raw) {
  let s = String(raw || '').trim();
  if (!s) throw new Error('后台地址为空');
  if (!/^https?:\/\//i.test(s)) s = 'http://' + s;
  return s.replace(/\/+$/, '');
}

function hubRequest(method, baseUrl, pathname, body, timeout) {
  return new Promise((resolve) => {
    let u;
    try {
      u = new URL(normHubUrl(baseUrl) + pathname);
      if (!u.hostname) throw new Error('格式不对');
    } catch (e) {
      resolve({ ok: false, msg: '后台地址格式不对' });
      return;
    }
    const lib = u.protocol === 'https:' ? https : http;
    const data = (method === 'POST' && body != null)
      ? Buffer.from(JSON.stringify(body), 'utf8') : null;
    const headers = { 'Accept': 'application/json', 'Connection': 'close' };
    if (data) {
      headers['Content-Type'] = 'application/json; charset=utf-8';
      headers['Content-Length'] = data.length;
    }
    const req = lib.request({
      protocol: u.protocol,
      hostname: u.hostname,
      port: u.port || (u.protocol === 'https:' ? 443 : 80),
      path: u.pathname + u.search,
      method,
      headers,
      timeout: timeout || 6000,
      agent: false
    }, (res) => {
      let buf = '';
      res.setEncoding('utf8');
      res.on('data', (d) => { buf += d; });
      res.on('end', () => {
        let parsed = null;
        try { parsed = JSON.parse(buf); } catch (_) {}
        if (parsed) {
          resolve({
            ok: res.statusCode >= 200 && res.statusCode < 300,
            status: res.statusCode, data: parsed, msg: parsed.msg
          });
        } else {
          resolve({
            ok: false, status: res.statusCode,
            msg: '后台返回了无法识别的内容（HTTP ' + res.statusCode + '）'
          });
        }
      });
    });
    req.on('timeout', () => req.destroy(new Error('连接后台超时')));
    req.on('error', (e) => {
      if (e.code === 'ECONNREFUSED') resolve({ ok: false, msg: '后台服务未启动，或地址端口不对' });
      else if (e.code === 'EHOSTUNREACH' || e.code === 'ENETUNREACH') resolve({ ok: false, msg: '连不上后台服务器' });
      else if (e.code === 'ENOTFOUND') resolve({ ok: false, msg: '后台地址不存在' });
      else resolve({ ok: false, msg: e.message || String(e) });
    });
    if (data) req.write(data);
    req.end();
  });
}

function register() {
  ipcMain.handle('hub-ping', async (_e, { url }) =>
    hubRequest('GET', url, '/api/ping', null, 5000));

  ipcMain.handle('hub-post', async (_e, { url, path: p, body }) =>
    hubRequest('POST', url, p || '/api/report', body || {}, 8000));

  ipcMain.handle('hostname', async () => {
    try { return os.hostname() || ''; } catch (_) { return ''; }
  });
}

module.exports = { register, hubRequest, normHubUrl };
