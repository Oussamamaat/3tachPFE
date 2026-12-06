// The page gets exactly three functions. No Node, no ipcRenderer.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('tach', Object.freeze({
  call: (method, args) => ipcRenderer.invoke('api', { method: String(method), args }),
  openExternal: (url) => ipcRenderer.invoke('open-external', String(url)),
  notify: (title, body) => ipcRenderer.send('notify', { title, body }),
}));
