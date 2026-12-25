// The control panel ("may SHERZ click here?") is told what to show and gives back one answer. Nothing else.
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('Panel', { onShow: (cb) => ipcRenderer.on('panel:show', (_e, d) => cb(d)), answer: (id, a) => ipcRenderer.send('panel:answer', id, String(a)), ready: () => ipcRenderer.send('panel:ready') });
