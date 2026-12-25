// Runs inside the page with no Node access. Gives the web app exactly the few things it may ask the desktop shell for.
const { contextBridge, ipcRenderer } = require('electron');
const once = (ch, cb) => { const f = (_e, ...a) => cb(...a); ipcRenderer.on(ch, f); return () => ipcRenderer.removeListener(ch, f); };
contextBridge.exposeInMainWorld('SherzNativeHost', {
  kind: 'desktop',
  os: process.platform,                                   // win32 | darwin | linux
  notify: (title, body) => ipcRenderer.send('native:notify', String(title || 'SHERZ').slice(0, 80), String(body || '').slice(0, 300)),
  openExternal: (url) => ipcRenderer.send('native:open-external', String(url || '')),
  setLanguage: (lang) => ipcRenderer.send('native:language', String(lang || 'en')),
  setBadge: (n) => ipcRenderer.send('native:badge', Number(n) || 0),
  getSettings: () => ipcRenderer.invoke('native:get-settings'),
  setSettings: (patch) => ipcRenderer.invoke('native:set-settings', patch && typeof patch === 'object' ? patch : {}),
  onDeepLink: (cb) => once('native:deep-link', cb),       // sherz://auth?token=…  (back from the browser after Google sign-in)
  onFocusComposer: (cb) => once('native:focus-composer', cb),   // the global hotkey was pressed
  onDownloaded: (cb) => once('native:downloaded', cb),
  helperState: () => ipcRenderer.invoke('native:helper-state'),                // file helper: { connected, online, paused, folder, deviceId }
  helperChoose: () => ipcRenderer.invoke('native:helper-choose'),              // opens the system's folder window; the page cannot name a folder
  helperPair: (code) => ipcRenderer.invoke('native:helper-pair', String(code || '')),
  helperPause: (on) => ipcRenderer.invoke('native:helper-pause', on === true),
  helperDisconnect: () => ipcRenderer.invoke('native:helper-disconnect'),
  onHelperChanged: (cb) => once('native:helper-changed', cb),
  onOpenHelper: (cb) => once('native:open-helper', cb),                        // chosen in the tray menu
  screenLook: (o) => ipcRenderer.invoke('native:screen-look', { manual: !!(o && o.manual), text: String((o && o.text) || '') }),      // one picture of the window in front (manual: the person picks); the page never learns its name
  controlStart: (goal) => ipcRenderer.invoke('native:control-start', String(goal || '').slice(0, 600)),      // the person picks a window; gives back its picture
  controlAct: (action) => ipcRenderer.invoke('native:control-act', action),    // only a suggestion: shown and approved in the app's own panel, which this page cannot reach
  controlZoom: (x, y) => ipcRenderer.invoke('native:control-zoom', x, y),      // the same picture, closer, around one place of the chosen window
  onControlAsk: (cb) => once('native:control-ask', cb),                        // SHERZ waits for a yes: say it aloud too
  controlVoice: (text) => ipcRenderer.invoke('native:control-voice', String(text || '').slice(0, 200)),      // what the person answered; the app decides whether it is a yes
  controlEnd: (why) => ipcRenderer.invoke('native:control-end', String(why || '')),
  orb: (d) => ipcRenderer.send('native:orb', d),                               // what SHERZ is doing now, for the orb in the corner of the screen
  onOrbStop: (cb) => once('native:orb-stop', cb),
  ready: () => ipcRenderer.send('native:ready'),          // the page is up: deliver anything that arrived early
});
