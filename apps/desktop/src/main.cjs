'use strict';
// SHERZ desktop shell (Electron). It shows the SAME web app as the website, from the bundled folder `www`, under its own origin app://sherz.
// Adds: tray / menu-bar icon, a global hotkey that opens SHERZ from anywhere, system notifications, downloads straight to the Downloads
// folder, single instance, sherz:// links (Google sign-in comes back this way), start-with-computer, and auto-update when a release feed is configured.
const { app, BrowserWindow, Tray, Menu, Notification, dialog, globalShortcut, ipcMain, nativeImage, protocol, net, safeStorage, session, shell, screen, desktopCapturer } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { pathToFileURL } = require('node:url');
const { t, pick } = require('./i18n-main.cjs');
const { createHelper } = require('./helper.cjs');
const { createScreen } = require('./screen.cjs');
const { createControl, spokenAnswer } = require('./control.cjs');

const SCHEME = 'app', HOST = 'sherz', ORIGIN = `${SCHEME}://${HOST}`;
const DEV_URL = process.env.SHERZ_DEV_URL || '';                       // e.g. http://localhost:3000 to run the shell against the dev server
const TEST = process.env.SHERZ_TEST === '1';
const WWW = app.isPackaged ? path.join(process.resourcesPath, 'www') : path.resolve(__dirname, '../../www');
const DEFAULTS = { hotkey: 'CommandOrControl+Shift+Space', closeToTray: true, launchAtLogin: false, screenLook: true, pcControl: true, autoLook: true, orb: true, orbAlways: false, bounds: null };

protocol.registerSchemesAsPrivileged([{ scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } }]);

const DEBUG = process.env.SHERZ_DEBUG === '1' || process.argv.includes('--sherz-debug');
const seenLogs = new Set();
function logOnce(msg) { if (seenLogs.has(msg) || seenLogs.size > 200) return; seenLogs.add(msg); console.warn('[sherz] ' + msg); }

// ───────── settings (a small JSON file in the user-data folder) ─────────
const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
let settings = { ...DEFAULTS };
function loadSettings() { try { settings = { ...DEFAULTS, ...JSON.parse(fs.readFileSync(settingsFile(), 'utf8')) }; } catch { settings = { ...DEFAULTS }; } }
function saveSettings() { try { fs.mkdirSync(path.dirname(settingsFile()), { recursive: true }); fs.writeFileSync(settingsFile(), JSON.stringify(settings, null, 2)); } catch (e) { console.warn('[settings] not saved:', e.message); } }

let win = null, tray = null, quitting = false, lang = (app.getLocale() || 'en').slice(0, 2);
let pendingLinks = [], rendererReady = false, hotkeyOk = false;

// ───────── single instance + sherz:// links ─────────
const linkFrom = (argv) => argv.find((a) => /^sherz:\/\//i.test(a));
function deliverLink(url) {
  if (!url || !/^sherz:\/\/auth/i.test(url)) return;                    // the only link the app understands
  if (win && rendererReady) { win.webContents.send('native:deep-link', url); showWindow(); } else pendingLinks.push(url);
}
if (!app.requestSingleInstanceLock() && !TEST) { app.quit(); process.exit(0); }
app.on('second-instance', (_e, argv) => { const l = linkFrom(argv); if (l) deliverLink(l); showWindow(); });
app.on('open-url', (e, url) => { e.preventDefault(); deliverLink(url); });     // macOS
try {
  if (process.defaultApp && process.argv.length >= 2) app.setAsDefaultProtocolClient('sherz', process.execPath, [path.resolve(process.argv[1])]);
  else app.setAsDefaultProtocolClient('sherz');
} catch (e) { console.warn('[protocol] sherz:// not registered:', e.message); }

// ───────── window ─────────
function boundsOk(b) { return b && Number.isFinite(b.x) && Number.isFinite(b.y) && screen.getAllDisplays().some((d) => { const a = d.workArea; return b.x < a.x + a.width - 40 && b.x + b.width > a.x + 40 && b.y < a.y + a.height - 40 && b.y + b.height > a.y + 20; }); }
function createWindow() {
  const b = settings.bounds && boundsOk(settings.bounds) ? settings.bounds : null;
  win = new BrowserWindow({
    width: b?.width || 1100, height: b?.height || 780, x: b?.x, y: b?.y, minWidth: 380, minHeight: 520,
    backgroundColor: '#070709', title: 'SHERZ', show: !TEST ? false : true, autoHideMenuBar: true, icon: iconPath(),
    // no separate title bar (no tiny icon / "SHERZ" text): the app's own header is the top of the window; Windows/Linux keep the real minimise / maximise / close buttons drawn over it, macOS keeps its traffic lights
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'hidden',
    ...(process.platform === 'darwin' ? {} : { titleBarOverlay: { color: '#070709', symbolColor: '#d8d8e4', height: 44 } }),
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: true },
  });
  watchPage(win.webContents);
  win.on('page-title-updated', (e) => e.preventDefault());                       // the window is always called just "SHERZ", whatever the page's <title> says
  // the header becomes the drag handle; its buttons stay clickable and leave room for the window buttons on the right (or the traffic lights on a Mac)
  const FRAME_CSS = `.topbar{-webkit-app-region:drag;user-select:none}
.topbar #orbShell,.topbar button,.topbar a,.topbar input,.topbar select,.topbar [role=button],.topbar [data-lang-pref]{-webkit-app-region:no-drag}
.vm-screen{-webkit-app-region:no-drag}
.vm-close{top:56px!important}
.topbar{box-sizing:border-box;${process.platform === 'darwin' ? 'padding-left:max(84px,env(titlebar-area-x,0px))' : 'padding-right:calc(100vw - env(titlebar-area-width,100vw) + 8px)'}}
html,body{height:100%;margin:0}
/* compact header: 44 px, same height as the window buttons */
.topbar{height:44px!important;padding-top:0!important}
.topbar-inner{height:44px!important;padding:0 12px!important;box-sizing:border-box!important;gap:8px!important}
.topbar .brand{gap:8px!important}
.topbar .brand-name{font-size:13px!important;letter-spacing:.28em!important}
.topbar .mode-badge{height:26px!important;min-height:0!important;padding:0 10px 0 8px!important;font-size:12.5px!important}
.topbar .top-actions{gap:6px!important}
.topbar .btn-ghost,.topbar .status-pill{height:28px!important;min-height:0!important;padding:0 10px!important;font-size:12.5px!important;line-height:1!important;display:inline-flex;align-items:center;gap:6px}
.topbar .btn-ghost svg{width:15px!important;height:15px!important}`;
  win.webContents.on('did-finish-load', () => { win.webContents.insertCSS(FRAME_CSS).catch(() => {}); });
  win.once('ready-to-show', () => { if (!process.argv.includes('--hidden')) win.show(); });
  win.loadURL(DEV_URL || `${ORIGIN}/index.html`);
  win.on('close', (e) => {
    try { if (!win.isMinimized() && !win.isMaximized()) settings.bounds = win.getBounds(); saveSettings(); } catch {}
    if (!quitting && settings.closeToTray && tray) { e.preventDefault(); win.hide(); }
  });
  win.on('focus', () => { orbView.until = 0; paintOrb(); }); for (const ev of ['blur', 'hide', 'minimize']) win.on(ev, () => { orbView.focus = false; setTimeout(paintOrb, 60); });
  win.on('closed', () => { win = null; rendererReady = false; });
  // links: the app only ever shows its own origin; everything else opens in the real browser
  win.webContents.setWindowOpenHandler(({ url }) => { openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (!DEV_URL && !url.startsWith(ORIGIN + '/')) { e.preventDefault(); openExternal(url); } });
}
function iconPath() { const ico = path.join(__dirname, '../build/icon.ico'); if (process.platform === 'win32' && fs.existsSync(ico)) return ico; const p = path.join(__dirname, '../build/icon.png'); return fs.existsSync(p) ? p : undefined; }   // Windows: the multi-size .ico (npm run web-icons) keeps the taskbar icon sharp   // PNG, 256×256 or bigger (see desktop/build/)
// Problems the page has are printed in this terminal: failed loads, blocked requests (CORS), script errors. SHERZ_DEBUG=1 also opens the developer tools.
function watchPage(wc) {
  wc.on('did-fail-load', (_e, code, desc, url, isMain) => { if (isMain || DEBUG) logOnce(`page load failed (${code} ${desc}) ${url}`); });
  wc.on('render-process-gone', (_e, d) => console.error('[sherz] page process gone:', d && d.reason));
  wc.on('console-message', (...a) => {
    const d = a[0] && typeof a[0] === 'object' && 'message' in a[0] ? a[0] : { level: a[1], message: a[2], sourceId: a[4], lineNumber: a[3] };
    const lvl = typeof d.level === 'string' ? d.level : ['verbose', 'info', 'warning', 'error'][d.level] || 'info';
    if (lvl === 'error' || (DEBUG && lvl === 'warning')) logOnce(`page ${lvl}: ${String(d.message).slice(0, 300)}${d.sourceId ? '  (' + String(d.sourceId).split('/').pop() + ':' + d.lineNumber + ')' : ''}`);
  });
  if (DEBUG) wc.once('did-finish-load', () => wc.openDevTools({ mode: 'detach' }));
  // a few seconds after load: did the SHERZ chat page actually start? (an empty <div id="app"> means public/index.html is not the SHERZ page)
  wc.on('did-finish-load', () => setTimeout(async () => {
    try {
      const r = await wc.executeJavaScript(`({ log: !!document.getElementById('log'), box: !!document.getElementById('text'), app: !!document.getElementById('app'), kb: Math.round(document.documentElement.outerHTML.length / 1024) })`);
      if (!r.log || !r.box) logOnce(`the SHERZ chat page did not start: no message list / chat box in the page (${r.kb} KB of HTML${r.app ? ', it only has an empty <div id="app">' : ''}). Check apps/www/index.html — it must be the full SHERZ index.html — and the "page error" lines above.`);
    } catch {}
  }, 4000));
}
function showWindow() { if (!win) createWindow(); if (win.isMinimized()) win.restore(); win.show(); win.focus(); }
function toggleWindow() { if (win && win.isVisible() && win.isFocused()) win.hide(); else { showWindow(); focusComposer(); } }
function focusComposer() { if (win && rendererReady) win.webContents.send('native:focus-composer'); else if (win) win.webContents.once('did-finish-load', () => win && win.webContents.send('native:focus-composer')); }
function openExternal(url) { try { const u = new URL(url); if (u.protocol === 'https:' || u.protocol === 'http:' || u.protocol === 'mailto:') shell.openExternal(u.toString()); } catch {} }

// ───────── file helper: one folder, chosen here, used only for plans approved in the chat (see helper.cjs) ─────────
let helper = null;
const toolsPath = () => (app.isPackaged ? path.join(process.resourcesPath, 'helper', 'fsTools.mjs') : path.resolve(__dirname, '../../../helper/fsTools.mjs'));
function backendUrl() {                                                          // the server this app was built for; never taken from the page
  try { const u = new URL(DEV_URL || JSON.parse(fs.readFileSync(path.join(WWW, 'sherz-app.json'), 'utf8')).api); return u.protocol === 'https:' || ['localhost', '127.0.0.1'].includes(u.hostname) ? u.origin : null; } catch { return null; }
}
function setupHelper() {
  const server = backendUrl(); if (!server) { console.warn('[helper] off: no server address in the app'); return; }
  helper = createHelper({
    dir: app.getPath('userData'), server, toolsPath: toolsPath(), fetch: (u, o) => net.fetch(u, o),
    seal: async (s) => { if (!(await safeStorage.isAsyncEncryptionAvailable())) throw new Error('this computer cannot encrypt it'); return (await safeStorage.encryptStringAsync(s)).toString('base64'); },
    open: async (s) => (await safeStorage.decryptStringAsync(Buffer.from(String(s), 'base64'))).result,
    onChange: (s) => { refreshTray(); if (win && !win.isDestroyed()) win.webContents.send('native:helper-changed', s); },
  });
  helper.init().catch((e) => console.warn('[helper]', e.message));
}
async function chooseHelperFolder() {
  if (!helper) return { ok: false, error: 'not available' };
  const r = await dialog.showOpenDialog(win, { title: t('hPick', lang), buttonLabel: t('hUse', lang), defaultPath: app.getPath('documents'), properties: ['openDirectory', 'createDirectory'] });
  if (r.canceled || !r.filePaths[0]) return { ok: false, canceled: true };
  return helper.pick(r.filePaths[0]);
}
function openHelperCard() { showWindow(); if (rendererReady) win.webContents.send('native:open-helper'); }
function helperMenu() {
  if (!helper) return [];
  const s = helper.state();
  if (!s.connected) return [{ label: t('hOff', lang), click: openHelperCard }, { type: 'separator' }];
  return [
    { label: t(s.paused ? 'hPaused' : s.online ? 'hOn' : 'hWait', lang, path.basename(s.folder)), click: openHelperCard },
    { label: t('hPause', lang), type: 'checkbox', checked: s.paused, click: (i) => helper.setPaused(i.checked) },
    { label: t('hFolder', lang), click: () => shell.openPath(s.folder) },
    ...(fs.existsSync(helper.logFile) ? [{ label: t('hLog', lang), click: () => shell.openPath(helper.logFile) }] : []),
    { label: t('hStop', lang), click: () => helper.disconnect() },
    { type: 'separator' },
  ];
}

// ───────── "look at my screen": one picture of the window in front, or of one chosen in our own picker (see screen.cjs) ─────────
let lastFront = 0;                                                               // the last window that was not SHERZ: what the person means while they type in SHERZ itself
function frontWindow() {                                                         // → { handle, own }: own = SHERZ is in front right now
  if (process.platform !== 'win32' && !winInput) return { handle: 0, own: !!BrowserWindow.getFocusedWindow() };
  try {
    const h = input().foreground(), w = h ? input().window(h) : null, own = !!w && w.pid === process.pid; if (w && !own && w.title && !/^(Shell_TrayWnd|Shell_SecondaryTrayWnd|Progman|WorkerW|XamlExplorerHostIslandWindow)$/.test(w.cls)) lastFront = h;
    const l = lastFront ? input().window(lastFront) : null; return { handle: l && !l.minimized ? lastFront : 0, own };
  } catch { return { handle: 0, own: false }; }
}
let look = null, picker = null, pickerData = null, pickerDone = null;
function openPicker(offered) {
  return new Promise((resolve) => {
    const front = !!win && win.isVisible() && win.isFocused();                     // asked from another program (by voice or in the orb): only the picker opens, SHERZ itself stays where it is
    pickerData = { ...offered, lang: pick(lang), words: { title: t(offered.work ? 'cTitle' : 'sTitle', lang), text: t(offered.work ? 'cText' : 'sText', lang), no: t('sNo', lang), screen: t('sScreen', lang), hidden: t('sHidden', lang), keep: t(offered.work ? 'cKeep' : 'sKeep', lang) } };
    picker = new BrowserWindow({ ...(front ? { parent: win, modal: true } : { alwaysOnTop: true }), width: 780, height: 600, minWidth: 420, minHeight: 380, show: false, backgroundColor: '#0e0e15', title: 'SHERZ', autoHideMenuBar: true, minimizable: false, maximizable: false, icon: iconPath(),
      webPreferences: { preload: path.join(__dirname, 'picker-preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false } });
    const mine = picker; let settled = false;
    pickerDone = (id) => { if (settled) return; settled = true; pickerData = pickerDone = picker = null; if (!mine.isDestroyed()) mine.destroy(); paintOrb(); resolve(id); };
    mine.webContents.setWindowOpenHandler(() => ({ action: 'deny' })); mine.webContents.on('will-navigate', (e) => e.preventDefault());
    paintOrb(); mine.once('ready-to-show', () => { if (!mine.isDestroyed()) { mine.show(); mine.focus(); } }); mine.on('closed', () => { if (pickerDone && !settled) pickerDone(null); });
    mine.loadFile(path.join(__dirname, 'picker.html'));
  });
}
function setupScreen() {
  look = createScreen({
    dir: app.getPath('userData'), enabled: () => !!settings.screenLook, onChange: () => refreshTray(), openPicker, getSources: (o) => desktopCapturer.getSources(o),
    auto: () => !!settings.autoLook, front: frontWindow, exeOf: (h) => { try { return (input().window(h) || {}).exe || ''; } catch { return ''; } }, onLooked: (name) => { orbView.looked = name; orbView.lookedAt = Date.now(); paintOrb(); },
    ownIds: () => BrowserWindow.getAllWindows().map((w) => w.getMediaSourceId()),
    hideOwn: async () => { if (!win || !win.isVisible() || !win.isFocused()) return () => {}; win.hide(); await new Promise((r) => setTimeout(r, 450)); return showWindow; },
  });
  if (process.platform === 'win32') setInterval(() => { if (settings.autoLook && settings.screenLook) frontWindow(); }, 1000);
  ipcMain.handle('native:screen-look', async (e, o) => { if (!trusted(e)) return null; const r = await look.look({ manual: !!(o && o.manual === true), text: String((o && o.text) || '').slice(0, 600) }); return r.ok ? { ok: true, jpeg: new Uint8Array(r.jpeg) } : r; });
  ipcMain.handle('picker:list', (e) => (!picker || e.sender !== picker.webContents ? null : pickerData));
  ipcMain.on('picker:choose', (e, id, keep) => { if (!picker || e.sender !== picker.webContents) return; if (pickerDone) pickerDone(typeof id === 'string' ? { id, keep: keep === true } : null); });
}
function setScreenLook(on) { settings.screenLook = !!on; saveSettings(); if (!on && pickerDone) pickerDone(null); if (!on && look) look.forget(); refreshTray(); }
function screenMenu() {
  if (!look) return [];
  return [
    ...(look.again() ? [{ label: t('sStop', lang, look.again().name.slice(0, 40) || t('sScreen', lang), new Date(look.again().until).toTimeString().slice(0, 5)), click: () => look.forget() }] : []),
    { label: t('sAllow', lang), type: 'checkbox', checked: !!settings.screenLook, click: (i) => setScreenLook(i.checked) },
    { label: t('sAuto', lang), type: 'checkbox', checked: !!settings.autoLook, enabled: !!settings.screenLook, click: (i) => { settings.autoLook = i.checked; saveSettings(); refreshTray(); } },
    ...(fs.existsSync(look.logFile) ? [{ label: t('sLog', lang), click: () => shell.openPath(look.logFile) }] : []),
    { type: 'separator' },
  ];
}

// ───────── mouse and keyboard in one chosen window, every action approved (the rules are in control.cjs) ─────────
const STOP_KEY = 'Control+Alt+S';
let control = null, winInput = null, panel = null, rings = [], panelReady = null, panelAsk = null, askId = 0;
const nativeFile = () => (app.isPackaged ? path.join(process.resourcesPath, 'native', 'win-input.node') : path.resolve(__dirname, '../native/win-input.node'));
const input = () => (winInput ||= require('./win-input.cjs').createInput(nativeFile()));
const physical = (d) => (screen.dipToScreenRect ? screen.dipToScreenRect(null, d.bounds) : d.bounds);
const toDip = (p) => (screen.screenToDipPoint ? screen.screenToDipPoint({ x: Math.round(p.x), y: Math.round(p.y) }) : p);
/** what is really visible in the window's place, menus included. SHERZ's own panel and mark are left out by the system. */
async function grabWindow(w) {
  const d = screen.getDisplayNearestPoint(toDip({ x: w.x + w.width / 2, y: w.y + w.height / 2 })), b = physical(d);
  const x = Math.max(w.x, b.x), y = Math.max(w.y, b.y), width = Math.min(w.x + w.width, b.x + b.width) - x, height = Math.min(w.y + w.height, b.y + b.height) - y; if (width < 80 || height < 60) return null;
  const all = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: b.width, height: b.height } }), s = all.find((i) => i.display_id === String(d.id)) || (all.length === 1 ? all[0] : null); if (!s || s.thumbnail.isEmpty()) return null;
  const k = s.thumbnail.getSize().width / b.width; let img = s.thumbnail.crop({ x: Math.round((x - b.x) * k), y: Math.round((y - b.y) * k), width: Math.floor(width * k), height: Math.floor(height * k) });
  if (img.getSize().width > 1600) img = img.resize({ width: 1600, quality: 'best' });
  const full = s.thumbnail.crop({ x: Math.round((x - b.x) * k), y: Math.round((y - b.y) * k), width: Math.floor(width * k), height: Math.floor(height * k) }), F = full.getSize();
  const zoom = (px, py) => {                                                       // the real pixels around one place, enlarged: small buttons are aimed at in this picture
    const cw = Math.min(F.width, Math.max(360, Math.round(F.width * 0.2))), ch = Math.min(F.height, Math.round(cw * 0.66)), cx = Math.max(0, Math.min(F.width - cw, Math.round(px / 1000 * F.width - cw / 2))), cy = Math.max(0, Math.min(F.height - ch, Math.round(py / 1000 * F.height - ch / 2)));
    return { jpeg: full.crop({ x: cx, y: cy, width: cw, height: ch }).resize({ width: Math.max(cw, 900), quality: 'best' }).toJPEG(90), box: { x: cx / F.width * 1000, y: cy / F.height * 1000, width: cw / F.width * 1000, height: ch / F.height * 1000 } };
  };
  return { jpeg: img.toJPEG(90), x, y, width, height, zoom, sig: full.resize({ width: 160, height: 100, quality: 'good' }).toBitmap() };
}
function sideWindow(file, o, hash) {                                                     // never takes the keyboard away from the window SHERZ works in, and is not visible in pictures of the screen
  const w = new BrowserWindow({ show: false, frame: false, resizable: false, movable: true, minimizable: false, maximizable: false, fullscreenable: false, skipTaskbar: true, focusable: false, alwaysOnTop: true, title: 'SHERZ', ...o, webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, ...(o.webPreferences || {}) } });
  w.setAlwaysOnTop(true, 'screen-saver'); w.setContentProtection(true); w.webContents.setWindowOpenHandler(() => ({ action: 'deny' })); w.webContents.on('will-navigate', (e) => e.preventDefault()); w.loadFile(path.join(__dirname, file), hash ? { hash } : {}); return w;
}
const PANEL = { width: 428, height: 168 }, PANEL_WORK = 168;                       // the window is a little bigger than the card (its shadow); while a question is shown it grows to the card's height
function placePanel(all) {                                                           // in a corner that does not hide the place in question
  const p = all && all[0], q = (all || []).map(toDip), a = screen.getDisplayNearestPoint(toDip(p || input().cursor())).workArea;
  const spots = [[a.x + a.width - PANEL.width - 16, a.y + a.height - PANEL.height - 16], [a.x + 16, a.y + a.height - PANEL.height - 16], [a.x + a.width - PANEL.width - 16, a.y + 16], [a.x + 16, a.y + 16]];
  const clear = ([x, y], m) => q.every((c) => c.x < x - m || c.x > x + PANEL.width + m || c.y < y - m || c.y > y + PANEL.height + m), free = spots.find((s) => clear(s, 60)) || spots.find((s) => clear(s, 4)) || spots[0]; panel.setBounds({ x: Math.round(free[0]), y: Math.round(free[1]), ...PANEL });
}
function fitPanel() {                                                              // new height, same corner
  if (!panel || panel.isDestroyed()) return; const b = panel.getBounds(), a = screen.getDisplayMatching(b).workArea, low = b.y + b.height / 2 > a.y + a.height / 2; panel.setBounds({ x: b.x, width: PANEL.width, height: PANEL.height, y: low ? b.y + b.height - PANEL.height : b.y });
}
async function showPanel(d, p) {
  if (!panel || panel.isDestroyed()) { panelReady = new Promise((r) => { showPanel.ready = r; }); panel = sideWindow('panel.html', { ...PANEL, transparent: true, hasShadow: false, webPreferences: { preload: path.join(__dirname, 'panel-preload.cjs') } }); const mine = panel; mine.on('closed', () => { if (panel === mine) { panel = null; if (control) control.stop('stopped'); } }); }
  await panelReady; if (!panel || panel.isDestroyed()) return;
  if (!d.ask && PANEL.height !== PANEL_WORK) { PANEL.height = PANEL_WORK; fitPanel(); } if (p || !panel.isVisible()) placePanel(p); panel.webContents.send('panel:show', { lang: pick(lang), mark: orbMark(), words: { stop: t('cStop', lang), yes: t(d.once ? 'cTask' : 'cYes', lang), sure: t('cSure', lang), no: t('cNo', lang), wrong: t('cWrong', lang), risk: t(d.once ? 'cOnce' : 'cRisk', lang) }, ...d }); if (!panel.isVisible()) panel.showInactive();
}
function markPlace(all, numbers = []) {                                             // one ring for each place; with more than one step the ring carries the step's number
  rings = rings.filter((r) => !r.isDestroyed()); rings.slice((all || []).length).forEach((r) => r.hide());
  (all || []).forEach((p, i) => {
    if (!rings[i]) { rings[i] = sideWindow('ring.html', { width: 88, height: 88, transparent: true, hasShadow: false }); rings[i].setIgnoreMouseEvents(true); }
    const n = numbers[i] ? 'n' + numbers[i] : ''; if ((rings[i].mark || '') !== n) { rings[i].mark = n; rings[i].loadFile(path.join(__dirname, 'ring.html'), n ? { hash: n } : {}); }
    const q = toDip(p); rings[i].setBounds({ x: Math.round(q.x - 44), y: Math.round(q.y - 44), width: 88, height: 88 }); rings[i].showInactive();
  });
}
const stepLine = (s) => ({ what: t('c_' + s.type, lang, s.label || '…', s.keys ? s.keys.map((k) => k[0].toUpperCase() + k.slice(1)).join(' + ') : ''), text: s.text || '' });
function askPanel(a) {
  const steps = a.steps.map(stepLine), place = a.steps.some((s) => 'x' in s), p = place ? askPanel.place : null, id = ++askId, many = steps.length > 1;
  if (many) markPlace(askPanel.place, a.steps.map((s, i) => ('x' in s ? i + 1 : 0)).filter(Boolean));
  if (win && !win.isDestroyed()) win.webContents.send('native:control-ask', { id, once: a.once === true, say: String(a.steps[0].say || steps[0].what).slice(0, 200) });      // so that SHERZ can also ask aloud
  return new Promise((resolve) => { panelAsk = { id, resolve, once: a.once === true }; showPanel({ id, ask: true, name: t('cIn', lang, a.name), what: many ? t('cPlan', lang, steps.length) : steps[0].what, why: many ? '' : a.steps[0].say, text: many ? '' : steps[0].text, steps: many ? steps : [], risky: a.steps[0].risky, once: a.once === true, place }, p).catch(() => resolve('stop')); });
}
function setupControl() {
  if (process.platform !== 'win32' && !TEST) return;
  control = createControl({
    dir: app.getPath('userData'), input, enabled: () => !!settings.pcControl, ownPids: () => app.getAppMetrics().map((m) => m.pid), pickWindow: (ok, goal) => look.choose(ok, goal), onStep: (s, name) => { const l = stepLine(s); showPanel({ id: 0, ask: false, name: t('cIn', lang, name), what: l.what, text: l.text, why: t('cWork', lang) }).catch(() => {}); }, grab: grabWindow, ask: askPanel,
    mark: (p) => { askPanel.place = p; markPlace(p); }, makeRoom: (p) => { if (panel && !panel.isDestroyed()) placePanel(p); },
    armStop: (fn) => { try { globalShortcut.unregister(STOP_KEY); return fn ? globalShortcut.register(STOP_KEY, fn) : true; } catch { return false; } },
    onChange: (st) => {
      if (st.active) showPanel({ id: 0, ask: false, name: t('cIn', lang, st.name), what: t('cThink', lang), why: st.goal }).catch(() => {});
      else { panelAsk = null; const old = panel; panel = null; if (old && !old.isDestroyed()) old.destroy(); rings.forEach((r) => { if (!r.isDestroyed()) r.destroy(); }); rings = []; }
      refreshTray(); paintOrb();
    },
  });
  ipcMain.on('panel:ready', (e) => { if (panel && e.sender === panel.webContents && showPanel.ready) showPanel.ready(); });
  ipcMain.on('panel:size', (e, h) => { if (!panel || e.sender !== panel.webContents || !panelAsk || !(h > 0)) return; PANEL.height = Math.round(Math.max(PANEL_WORK, Math.min(460, h))); if (askPanel.place) placePanel(askPanel.place); else fitPanel(); });
  ipcMain.on('panel:answer', (e, id, a) => {
    if (!panel || e.sender !== panel.webContents) return;
    if (a === 'stop') { control.stop('stopped'); return; }
    if (['yes', 'no', 'wrong'].includes(a)) answerAsk(id, a);
  });
  function answerAsk(id, a) {
    if (!panelAsk || panelAsk.id !== id) return;
    const { resolve } = panelAsk; panelAsk = null; showPanel({ id: 0, ask: false, name: t('cIn', lang, control.state().name || ''), what: t(a === 'yes' ? 'cWork' : 'cThink', lang) }, askPanel.place).catch(() => {}); resolve(a);
  }
  // what the person said while SHERZ works → 'yes' | 'no' | 'stop' | 'click' (needs the button) | null. The words are judged here, not in the page.
  ipcMain.handle('native:control-voice', (e, text) => {
    if (!trusted(e) || !control.state().active) return null; const a = spokenAnswer(text); if (a === 'stop' || (a === 'no' && !panelAsk)) { control.stop('stopped'); return 'stop'; }
    if (!a || !panelAsk) return null; if (a === 'yes' && !panelAsk.once) return 'click'; answerAsk(panelAsk.id, a); return a;
  });
  const reply = (r) => (r && r.jpeg ? { ...r, jpeg: new Uint8Array(r.jpeg) } : r);
  ipcMain.handle('native:control-start', async (e, goal) => (trusted(e) ? reply(await control.start(String(goal || ''))) : null));
  ipcMain.handle('native:control-act', async (e, a) => { if (!trusted(e)) return null; const r = reply(await control.act(a)); if (r.ok) showPanel({ id: 0, ask: false, name: t('cIn', lang, control.state().name || ''), what: t('cThink', lang) }).catch(() => {}); return r; });
  ipcMain.handle('native:control-zoom', (e, x, y) => (trusted(e) ? reply(control.zoom(Number(x), Number(y))) : null));
  ipcMain.handle('native:control-end', (e, why) => { if (trusted(e)) control.end(String(why || '')); return true; });
}
function setPcControl(on) { settings.pcControl = !!on; saveSettings(); if (!on && control) control.stop('stopped'); if (!on && look) look.forget(); refreshTray(); }
function controlMenu() {
  if (!control) return [];
  return [
    ...(control.state().active ? [{ label: t('cStopMenu', lang), click: () => control.stop('stopped') }] : []),
    { label: t('cAllow', lang), type: 'checkbox', checked: !!settings.pcControl, click: (i) => setPcControl(i.checked) },
    ...(fs.existsSync(control.logFile) ? [{ label: t('cLog', lang), click: () => shell.openPath(control.logFile) }] : []),
    { type: 'separator' },
  ];
}

// ───────── the SHERZ orb in the corner: a small circle that shows SHERZ is listening, thinking or speaking while the person works in another program (panel.html#orb) ─────────
const ORB = { width: 76, height: 76 }, ORB_STAYS = 2500;                          // goes away this long after SHERZ has finished
let orb = null, orbReady = null, orbTimer = null, orbView = { state: 'idle', live: false, busy: false, focus: false, until: 0, shut: false, looked: '', lookedAt: 0 };
function paintOrb() {
  clearTimeout(orbTimer); const v = orbView, away = !!win && !win.isDestroyed() && !v.focus && !(win.isVisible() && win.isFocused());      // never while the person is in SHERZ itself
  if (v.busy && away && !v.shut) v.until = Date.now() + ORB_STAYS;
  const left = v.until - Date.now(), show = !!settings.orb && away && !quitting && !picker && !(control && control.state().active) && !v.shut && (settings.orbAlways || left > 0);      // while SHERZ works in a window, its panel is there instead
  if (!show) { if (orb && !orb.isDestroyed()) orb.hide(); return; }
  if (!v.busy && left > 0) orbTimer = setTimeout(paintOrb, left + 50);
  if (!orb || orb.isDestroyed()) { orbReady = new Promise((r) => { paintOrb.ready = r; }); orb = sideWindow('panel.html', { ...ORB, transparent: true, hasShadow: false, webPreferences: { preload: path.join(__dirname, 'panel-preload.cjs') } }, 'orb'); const mine = orb; mine.on('closed', () => { if (orb === mine) orb = null; }); }
  const mine = orb; orbReady.then(() => {
    if (orb !== mine || mine.isDestroyed()) return; const a = screen.getPrimaryDisplay().workArea, now = v.looked ? t('oLooked', lang, v.looked.slice(0, 60)) : v.busy ? t('o_' + v.state, lang) : 'SHERZ';
    mine.setBounds({ x: a.x + a.width - ORB.width - 10, y: a.y + a.height - ORB.height - 10, ...ORB });
    mine.webContents.send('panel:orb', { lang: pick(lang), state: v.busy ? v.state : 'idle', title: `${now}\n${t('oHint', lang)}`, mark: orbMark() });
    if (!mine.isVisible()) mine.showInactive();
  });
}
function orbMenu() {
  Menu.buildFromTemplate([
    ...(orbView.live || orbView.busy ? [{ label: t('cStop', lang), click: () => { if (win) win.webContents.send('native:orb-stop'); } }] : []),
    { label: t('open', lang), click: showWindow }, { label: t('oClose', lang), click: () => { orbView.shut = true; paintOrb(); } },      // until the next thing SHERZ is asked
  ]).popup({ window: orb });
}
let markData; const orbMark = () => { if (markData === undefined) { try { markData = 'data:image/svg+xml;base64,' + fs.readFileSync(path.join(WWW, 'sherz-icon.svg')).toString('base64'); } catch { markData = ''; } } return markData; };      // the same mark as in the app
function setOrb(p) { Object.assign(settings, p); saveSettings(); orbView.shut = false; paintOrb(); refreshTray(); }
function setupOrb() {
  ipcMain.on('native:orb', (e, d) => {
    if (!trusted(e) || !d) return; const was = orbView.busy; Object.assign(orbView, { state: ['listening', 'thinking', 'speaking'].includes(d.state) ? d.state : 'idle', live: d.live === true, busy: d.busy === true, focus: d.focus === true });
    if (orbView.busy !== was) { if (orbView.busy) { orbView.shut = false; if (Date.now() - orbView.lookedAt > 8000) orbView.looked = ''; } try { win.webContents.setBackgroundThrottling(!orbView.busy); } catch { /* closing */ } }      // a hidden window is slowed down by the system; not while SHERZ is talking or working
    paintOrb();
  });
  ipcMain.on('orb:ready', (e) => { if (orb && e.sender === orb.webContents && paintOrb.ready) paintOrb.ready(); });
  ipcMain.on('orb:do', (e, what) => {
    if (!orb || orb.isDestroyed() || e.sender !== orb.webContents) return;
    if (what === 'open') showWindow(); else if (what === 'menu') orbMenu();
  });
}

// ───────── tray / menu bar ─────────
function trayImage() {
  const p = path.join(__dirname, '../build', process.platform === 'darwin' ? 'trayTemplate.png' : 'tray.png');
  let img = fs.existsSync(p) ? nativeImage.createFromPath(p) : nativeImage.createEmpty();
  if (img.isEmpty() && iconPath()) img = nativeImage.createFromPath(iconPath()).resize({ width: 32, height: 32 });
  if (process.platform === 'darwin') img.setTemplateImage(true);
  return img;
}
function buildTrayMenu() {
  return Menu.buildFromTemplate([
    { label: t('open', lang), click: showWindow },
    { label: t('hotkey', lang, hotkeyOk ? settings.hotkey.replace('CommandOrControl', process.platform === 'darwin' ? '⌘' : 'Ctrl') : '—'), enabled: false },
    { type: 'separator' },
    ...helperMenu(),
    ...screenMenu(),
    ...controlMenu(),
    { label: t('oOn', lang), type: 'checkbox', checked: !!settings.orb, click: (i) => setOrb({ orb: i.checked }) },
    { label: t('oAlways', lang), type: 'checkbox', checked: !!settings.orbAlways, enabled: !!settings.orb, click: (i) => setOrb({ orbAlways: i.checked }) },
    { type: 'separator' },
    { label: t('tray', lang), type: 'checkbox', checked: !!settings.closeToTray, click: (i) => { settings.closeToTray = i.checked; saveSettings(); } },
    { label: t('login', lang), type: 'checkbox', checked: !!settings.launchAtLogin, click: (i) => setLaunchAtLogin(i.checked) },
    { type: 'separator' },
    ...(app.isPackaged ? [{ label: t('upd', lang), click: checkUpdatesNow }] : []),
    { label: t('quit', lang), click: () => { quitting = true; app.quit(); } },
  ]);
}
function createTray() {
  try { tray = new Tray(trayImage()); tray.setToolTip(t('tip', lang)); tray.setContextMenu(buildTrayMenu()); tray.on('click', toggleWindow); }
  catch (e) { tray = null; console.warn('[tray] not available here:', e.message); }       // some Linux desktops have no tray → the window then closes normally
}
function refreshTray() { if (tray) { tray.setContextMenu(buildTrayMenu()); tray.setToolTip(t('tip', lang)); } }
function setLaunchAtLogin(on) { settings.launchAtLogin = !!on; saveSettings(); try { app.setLoginItemSettings({ openAtLogin: !!on, args: on ? ['--hidden'] : [] }); } catch {} }

// ───────── global hotkey ─────────
function registerHotkey() {
  if (control) control.stop('stopped');                                          // the line below also frees the Stop key
  globalShortcut.unregisterAll(); hotkeyOk = false;
  try { hotkeyOk = !!settings.hotkey && globalShortcut.register(settings.hotkey, toggleWindow); } catch (e) { console.warn('[hotkey] invalid:', settings.hotkey, e.message); }
  if (!hotkeyOk) console.warn('[hotkey] could not register', settings.hotkey, '(taken by another app?)');
  refreshTray();
}

// ───────── notifications, downloads, permissions ─────────
function notify(title, body, onClick) {
  if (!Notification.isSupported()) return;
  const n = new Notification({ title, body, silent: false });
  n.on('click', () => { if (onClick) onClick(); else showWindow(); });
  n.show();
}
function uniquePath(dir, name) {
  const ext = path.extname(name), base = path.basename(name, ext).replace(/[\\/:*?"<>|]/g, '_') || 'file';
  let p = path.join(dir, base + ext), i = 1;
  while (fs.existsSync(p)) p = path.join(dir, `${base} (${i++})${ext}`);
  return p;
}
function setupSession() {
  const ses = session.defaultSession;
  ses.webRequest.onErrorOccurred((d) => { if (d.error && !/ERR_ABORTED/.test(d.error)) logOnce(`request failed: ${d.error}  ${String(d.url).slice(0, 160)}   ← "ERR_FAILED" on a backend URL usually means the server's CORS list does not include app://sherz`); });
  const mine = (wc) => { try { return DEV_URL ? true : wc.getURL().startsWith(ORIGIN + '/'); } catch { return false; } };
  ses.setPermissionRequestHandler((wc, perm, cb) => cb(mine(wc) && ['media', 'notifications', 'clipboard-sanitized-write', 'fullscreen'].includes(perm)));
  ses.setPermissionCheckHandler((wc, perm) => mine(wc || { getURL: () => '' }) && ['media', 'notifications', 'clipboard-sanitized-write', 'fullscreen'].includes(perm));
  ses.on('will-download', (_e, item) => {
    const target = uniquePath(app.getPath('downloads'), item.getFilename() || 'file');
    item.setSavePath(target);                                                  // no dialog: the file goes to Downloads, like the "saved to your device" banner says
    item.once('done', (_ev, state) => {
      if (state !== 'completed') return;
      if (win) win.webContents.send('native:downloaded', path.basename(target));
      notify(t('saved', lang), path.basename(target), () => shell.showItemInFolder(target));
    });
  });
  if (process.platform === 'darwin') { try { require('electron').systemPreferences.askForMediaAccess('microphone'); } catch {} }
}
function setupProtocol() {
  protocol.handle(SCHEME, async (req) => {
    const u = new URL(req.url);
    if (u.host !== HOST) return new Response('not found', { status: 404 });
    let rel = decodeURIComponent(u.pathname); if (rel === '/' || rel === '') rel = '/index.html';
    const file = path.normalize(path.join(WWW, rel));
    if (file !== WWW && !file.startsWith(WWW + path.sep)) return new Response('forbidden', { status: 403 });   // no ../ escapes
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) { logOnce('missing file in the app bundle: ' + rel + ' (looked in ' + WWW + ')'); return new Response('not found', { status: 404 }); }
    try { return await net.fetch(pathToFileURL(file).toString()); } catch (e) { logOnce('could not read ' + rel + ': ' + e.message); return new Response('error', { status: 500 }); }
  });
}

// ───────── messages from the page (only from our own origin) ─────────
const trusted = (e) => { try { const u = e.senderFrame?.url || e.sender?.getURL() || ''; return DEV_URL ? true : u.startsWith(ORIGIN + '/'); } catch { return false; } };
function setupIpc() {
  ipcMain.on('native:notify', (e, title, body) => { if (trusted(e)) notify(title, body); });
  ipcMain.on('native:open-external', (e, url) => { if (trusted(e)) openExternal(url); });
  ipcMain.on('native:language', (e, l) => { if (trusted(e)) { lang = pick(l); refreshTray(); paintOrb(); } });
  ipcMain.on('native:badge', (e, n) => { if (trusted(e)) { try { app.setBadgeCount(Math.max(0, Math.min(999, n | 0))); } catch {} } });
  ipcMain.handle('native:get-settings', (e) => (trusted(e) ? { hotkey: settings.hotkey, hotkeyActive: hotkeyOk, closeToTray: settings.closeToTray, launchAtLogin: settings.launchAtLogin, version: app.getVersion() } : null));
  ipcMain.handle('native:set-settings', (e, patch) => {
    if (!trusted(e)) return null;
    if (typeof patch.closeToTray === 'boolean') settings.closeToTray = patch.closeToTray;
    if (typeof patch.launchAtLogin === 'boolean') setLaunchAtLogin(patch.launchAtLogin);
    if (typeof patch.hotkey === 'string' && patch.hotkey.length < 60) { settings.hotkey = patch.hotkey; registerHotkey(); }
    saveSettings(); refreshTray();
    return { hotkey: settings.hotkey, hotkeyActive: hotkeyOk, closeToTray: settings.closeToTray, launchAtLogin: settings.launchAtLogin };
  });
  ipcMain.handle('native:helper-state', (e) => (trusted(e) && helper ? helper.state() : null));
  ipcMain.handle('native:helper-choose', (e) => (trusted(e) ? chooseHelperFolder() : null));
  ipcMain.handle('native:helper-pair', (e, code) => (trusted(e) && helper ? helper.pair(code) : null));
  ipcMain.handle('native:helper-pause', (e, on) => (trusted(e) && helper ? helper.setPaused(on === true) : null));
  ipcMain.handle('native:helper-disconnect', (e) => (trusted(e) && helper ? helper.disconnect() : null));
  ipcMain.on('native:ready', (e) => {
    if (!trusted(e)) return; rendererReady = true;
    const l = pendingLinks.splice(0); l.forEach((u) => win && win.webContents.send('native:deep-link', u));
  });
}

// ───────── updates (only for installed builds that have a release feed) ─────────
let updater = null, manualCheck = false;
function setupUpdates() {
  if (!app.isPackaged || process.env.SHERZ_NO_UPDATE === '1') return;
  try {
    ({ autoUpdater: updater } = require('electron-updater'));
    updater.autoDownload = true; updater.autoInstallOnAppQuit = true;           // downloads in the background; installs when SHERZ is closed (or right away if you press Restart)
    updater.on('error', (e) => { console.warn('[update]', e.message); if (manualCheck) { manualCheck = false; dialog.showMessageBox({ type: 'info', message: t('updFail', lang) }); } });
    updater.on('update-not-available', () => { if (manualCheck) { manualCheck = false; dialog.showMessageBox({ type: 'info', message: t('updNone', lang, app.getVersion()) }); } });
    updater.on('update-downloaded', (info) => {
      manualCheck = false;
      dialog.showMessageBox(win && !win.isDestroyed() ? win : undefined, { type: 'info', buttons: [t('updNow', lang), t('updLater', lang)], defaultId: 0, cancelId: 1, message: t('updReady', lang, info.version), detail: t('updText', lang) })
        .then((r) => { if (r.response === 0) { quitting = true; updater.quitAndInstall(); } });
    });
    const check = () => updater.checkForUpdates().catch(() => {});
    check(); setInterval(check, 4 * 60 * 60 * 1000);                              // on start, then every 4 hours
  } catch (e) { console.warn('[update] updater unavailable:', e.message); }
}
function checkUpdatesNow() { if (!updater) { dialog.showMessageBox({ type: 'info', message: t('updNone', lang, app.getVersion()) }); return; } manualCheck = true; updater.checkForUpdates().catch(() => {}); }

app.whenReady().then(() => {
  try { app.setAppUserModelId('ai.sherz.app'); } catch {}                         // Windows: groups the taskbar icon with the app's own icon
  loadSettings(); setupProtocol(); setupSession(); setupIpc();
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(process.platform === 'darwin' ? [{ role: 'appMenu' }] : []),
    { role: 'editMenu' }, { role: 'viewMenu' }, { role: 'windowMenu' },
  ]));
  createWindow(); createTray(); registerHotkey(); setupHelper(); setupScreen(); setupControl(); setupOrb(); refreshTray();
  const first = linkFrom(process.argv); if (first) deliverLink(first);
  if (settings.launchAtLogin) setLaunchAtLogin(true);
  setupUpdates();
  if (TEST) global.__sherz = { get win() { return win; }, deliverLink, focusComposer, toggleWindow, get settings() { return settings; }, get hotkeyOk() { return hotkeyOk; }, get hasTray() { return !!tray; }, get picker() { return picker; }, setScreenLook, get panel() { return panel; }, get ring() { return rings.find((r) => !r.isDestroyed() && r.isVisible()) || null; }, get rings() { return rings; }, get orb() { return orb; }, setOrb, get control() { return control; }, setInput: (i) => { winInput = i; }, setPcControl };
});
app.on('activate', showWindow);                                                  // macOS dock click
app.on('before-quit', () => { quitting = true; if (control) control.stop('stopped'); if (helper) helper.stop(); });
app.on('will-quit', () => globalShortcut.unregisterAll());
app.on('window-all-closed', () => { if (process.platform !== 'darwin' && (!tray || !settings.closeToTray)) app.quit(); });
