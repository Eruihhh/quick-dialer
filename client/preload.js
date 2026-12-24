const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('qd', {
  ping: (host, port) => ipcRenderer.invoke('ping', { host, port }),
  status: (host, port, timeout) => ipcRenderer.invoke('status', { host, port, timeout }),
  dial: (host, port, number, name) =>
    ipcRenderer.invoke('dial', { host, port, number, name }),
  pickSheet: () => ipcRenderer.invoke('pick-sheet'),
  readSheet: (filePath) => ipcRenderer.invoke('read-sheet', filePath),
  saveXlsx: (payload) => ipcRenderer.invoke('save-xlsx', payload),
  copyText: (text) => ipcRenderer.invoke('copy-text', text),
  // 拖入文件时取真实路径：新版 Electron 去掉了 File.path，改由 webUtils 提供
  pathForFile: (file) => {
    try { return webUtils.getPathForFile(file) || ''; } catch (e) { return ''; }
  },
  mockStart: (port) => ipcRenderer.invoke('mock-start', { port }),
  mockStop: () => ipcRenderer.invoke('mock-stop'),
  // 上报后台：主进程发请求（渲染进程直连局域网会跨域）
  hubPing: (url) => ipcRenderer.invoke('hub-ping', { url }),
  hubPost: (url, path, body) => ipcRenderer.invoke('hub-post', { url, path, body }),
  hostname: () => ipcRenderer.invoke('hostname'),
  // 剪贴板拨号：主进程轮询剪贴板，识别出手机号后推送过来
  clipWatch: (on) => ipcRenderer.invoke('clip-watch', !!on),
  onClipNumber: (cb) => ipcRenderer.on('clip-number', (_e, num) => cb(num)),
  // GitHub Releases 检测更新
  checkUpdate: (manual) => ipcRenderer.invoke('check-update', { manual: !!manual }),
  appVersion: () => ipcRenderer.invoke('app-version'),
  openExternal: (url) => ipcRenderer.invoke('open-external', url)
});
