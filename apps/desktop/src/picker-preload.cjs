// The picker window ("what may SHERZ look at?") gets the list from the app and gives back one id. Nothing else.
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('Picker', { list: () => ipcRenderer.invoke('picker:list'), choose: (id, keep) => ipcRenderer.send('picker:choose', id == null ? null : String(id), keep === true) });
