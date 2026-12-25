'use strict';
// The file helper inside the desktop app. SHERZ can work with ONE folder, chosen in the system's own folder window, and only after a plan was approved in the chat.
//   • The page can never name a folder: it can only ask for the window to open. The pairing token never reaches the page.
//   • Every path rule is enforced here on the computer by helper/fsTools.mjs (the same file the terminal helper uses); the server is not trusted with it.
//   • Pause and Disconnect act at once: the open request is dropped and a job that arrives afterwards is not run.
// Kept free of Electron imports so it can be tested with plain Node.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const LOG_MAX = 256 * 1024;
const norm = (p) => { const r = path.resolve(p); return process.platform === 'win32' ? r.toLowerCase() : r; };
const inside = (parent, p) => { const r = path.relative(norm(parent), norm(p)); return r === '' || (!r.startsWith('..') && !path.isAbsolute(r)); };

/** why this folder must not be shared, or null: 'system' (Windows, programs, app data, keys) | 'home' (a whole user folder or drive) */
function refuseFolder(folder, { home = os.homedir(), env = process.env, userData = '' } = {}) {
  if (path.parse(path.resolve(folder)).root === path.resolve(folder)) return 'home';
  if (inside(folder, home)) return 'home';                                      // the home folder itself or anything above it
  const blocked = [env.SystemRoot, env.ProgramFiles, env['ProgramFiles(x86)'], env.ProgramData, path.join(home, 'AppData'), path.join(home, '.ssh'), path.join(home, '.aws'), path.join(home, '.gnupg'), path.join(home, 'Library'), userData].filter(Boolean);
  return blocked.some((b) => inside(b, folder) || inside(folder, b)) ? 'system' : null;
}

function createHelper({ dir, server, toolsPath, fetch, seal, open, onChange = () => {}, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), refuse = (f) => refuseFolder(f, { userData: dir }) }) {
  const file = path.join(dir, 'helper.json'), logFile = path.join(dir, 'helper.log');
  let cfg = null, picked = null, online = false, run = null, last = null, tools = null;
  const loadTools = () => (tools ||= import(pathToFileURL(toolsPath).href));

  function state() {
    return { connected: !!cfg, online: !!cfg && !cfg.paused && online, paused: !!(cfg && cfg.paused), folder: cfg ? cfg.folder : null, deviceId: cfg ? cfg.deviceId : null, picked, last };
  }
  const changed = () => { try { onChange(state()); } catch { /* the window may be gone */ } };
  function save() {
    if (!cfg) { fs.rmSync(file, { force: true }); return; }
    const { token, ...rest } = cfg;
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, JSON.stringify(rest, null, 2), { mode: 0o600 });           // `sealed` is the encrypted token
  }
  function log(line) {                                                           // what was done and to which file, never what is in the file
    try {
      if (fs.existsSync(logFile) && fs.statSync(logFile).size > LOG_MAX) fs.renameSync(logFile, logFile + '.old');
      fs.appendFileSync(logFile, `${new Date().toISOString()}  ${line}\n`);
    } catch { /* the log is a convenience */ }
  }
  async function call(p, { method = 'GET', body, token, signal } = {}) {
    const r = await fetch(server + '/api/helper/d' + p, { method, signal, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: 'Bearer ' + token } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const text = await r.text(); let json = null; try { json = text ? JSON.parse(text) : null; } catch { /* not json */ }
    return { status: r.status, ok: r.ok, json };
  }

  async function doJob(job, me) {
    const a = job.args || {}, what = `${job.tool} ${a.path ?? (a.from ? `${a.from} -> ${a.to}` : '.')}`.slice(0, 300);
    const { runAction, openRoot, HelperError } = await loadTools();
    if (me.ac.signal.aborted) return;                                            // paused while the job was on its way
    let out;
    try { out = { ok: true, output: await runAction(await openRoot(me.folder), job.tool, a) }; }
    catch (e) { out = { ok: false, error: e instanceof HelperError ? e.message : `unexpected error: ${e.code || e.message}` }; }
    log(`${out.ok ? 'done   ' : 'refused'}  ${what}${out.ok ? '' : '  (' + out.error + ')'}`);
    last = { what, ok: out.ok, at: Date.now() }; changed();
    for (let i = 0; i < 3; i++) { try { await call('/result', { method: 'POST', token: me.token, body: { jobId: job.id, ...out } }); return; } catch { await sleep(1000); } }
  }

  async function loop(me) {
    let wait = 1000;
    const set = (v) => { if (run === me && online !== v) { online = v; changed(); } };
    while (!me.ac.signal.aborted) {
      let r; const held = setTimeout(() => set(true), 1500);                      // the server holds an idle request open for up to 25 s: still open means connected
      try { r = await call('/poll', { token: me.token, signal: AbortSignal.any([me.ac.signal, AbortSignal.timeout(60000)]) }); }
      catch { clearTimeout(held); if (me.ac.signal.aborted) return; set(false); await sleep(wait); wait = Math.min(wait * 2, 30000); continue; }
      clearTimeout(held);
      if (me.ac.signal.aborted) return;
      if (r.status === 401) { log('disconnected by the server'); if (run === me) { run = null; cfg = null; online = false; save(); changed(); } return; }
      if (r.status !== 204 && !(r.ok && r.json)) { set(false); await sleep(wait); wait = Math.min(wait * 2, 30000); continue; }     // 5xx, rate limit…
      wait = 1000; set(true);
      if (r.json && r.json.job) await doJob(r.json.job, me);
    }
  }
  function stop() { if (run) { run.ac.abort(); run = null; } online = false; }
  function start() {
    stop(); if (!cfg || cfg.paused) return;
    const me = { ac: new AbortController(), token: cfg.token, folder: cfg.folder }; run = me;
    loop(me).catch((e) => log('stopped: ' + e.message));
  }

  return {
    state, logFile,
    async init() {
      try {
        const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
        const token = raw.folder && raw.server === server ? await open(raw.sealed) : null;                   // a pairing with another server is not reused
        if (token && !cfg) cfg = { ...raw, token };
      } catch { cfg = null; }
      start(); changed(); return state();
    },
    /** the folder came from the system window (main process), never from the page */
    async pick(folder) {
      picked = null;
      const why = refuse(folder); if (why) return { ok: false, error: why };
      try {
        const real = await (await loadTools()).openRoot(folder);
        const again = refuse(real); if (again) return { ok: false, error: again };                           // a shortcut folder that leads somewhere private
        picked = real; return { ok: true, folder: real };
      } catch (e) { return { ok: false, error: e.message }; }
    },
    async pair(code, name) {
      if (!picked) return { ok: false, error: 'no folder' };
      const folder = picked; picked = null;                                      // one choice, one pairing
      try { await seal('check'); } catch (e) { return { ok: false, error: 'could not save safely: ' + e.message }; }       // before the server creates the device
      let r; try { r = await call('/pair', { method: 'POST', body: { code: String(code || '').slice(0, 20), name: String(name || os.hostname()).slice(0, 60) } }); } catch (e) { return { ok: false, error: e.message }; }
      if (!r.ok || !r.json || !r.json.token) return { ok: false, error: (r.json && r.json.error) || `server answered ${r.status}` };
      try { cfg = { server, folder, deviceId: r.json.deviceId, paused: false, sealed: await seal(r.json.token), token: r.json.token }; save(); } catch (e) { cfg = null; return { ok: false, error: 'could not save safely: ' + e.message }; }
      log(`connected  folder: ${folder}`); start(); changed(); return { ok: true, ...state() };
    },
    setPaused(v) { if (!cfg) return state(); cfg.paused = !!v; stop(); save(); log(v ? 'paused' : 'resumed'); start(); changed(); return state(); },
    disconnect() { const had = !!cfg; stop(); cfg = null; picked = null; save(); if (had) log('disconnected'); changed(); return state(); },
    stop,
  };
}
module.exports = { createHelper, refuseFolder };
