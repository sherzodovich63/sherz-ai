'use strict';
// "Look at my screen": one picture of ONE window (or the whole screen) that the person picks in SHERZ's own small window, sent with their question.
//   • The chat page can only ask for the picker to open. It never sees the list of windows, their titles or their pictures; it receives only the chosen one.
//   • Nothing is captured without a click in the picker, and every click gives exactly one picture. No recording, nothing saved to disk.
//   • Password managers, private browsing and banking / payment windows are left out, and checked again at the moment of the picture. This goes by the window's title.
// Kept free of Electron imports so it can be tested with plain Node.
const fs = require('node:fs');
const path = require('node:path');

const PRIVATE = [
  /inprivate|incognito|private brows|инкогнито|приватн\p{L}* (просмотр|окно|вкладк)|maxfiy (oyna|rejim)/iu,
  /1password|bitwarden|keepass|lastpass|dashlane|nordpass|proton pass|roboform|enpass|keeper (password|security|desktop)|authenticator|credential manager|windows security|безопасность windows/iu,
  /passwor[dt]|парол|\bparol/iu,
  /\bbank|банк|paypal|\bpayme\b|\bpayment|\bto[‘’'ʻ`]?lov|оплат|плат[её]ж|\bwallet\b|кошел[её]к|\bcheckout\b/iu,
];
const isPrivate = (title) => PRIVATE.some((r) => r.test(String(title || '')));
const SMALL = { width: 320, height: 200 }, BIG = { width: 1600, height: 1600 }, LOG_MAX = 128 * 1024;

function createScreen({ dir, getSources, ownIds = () => [], openPicker, hideOwn = async () => () => {}, enabled = () => true, onChange = () => {}, now = () => new Date(), keepMs = 10 * 60000 }) {
  const logFile = path.join(dir, 'screen.log'); let busy = false, kept = null, keptTimer = null, work = null;        // kept = the window the person ticked "for 10 minutes"
  function forget() { work = null; clearTimeout(keptTimer); if (kept) { kept = null; onChange(); } }
  function keep(item) { clearTimeout(keptTimer); kept = { item, until: Date.now() + keepMs }; keptTimer = setTimeout(forget, keepMs); if (keptTimer.unref) keptTimer.unref(); log('may look again for ' + Math.round(keepMs / 60000) + ' min'); onChange(); }
  const again = () => (kept && kept.until > Date.now() ? { name: kept.item.screen ? '' : kept.item.name, until: kept.until } : null);
  function log(line) { try { fs.mkdirSync(dir, { recursive: true }); if (fs.existsSync(logFile) && fs.statSync(logFile).size > LOG_MAX) fs.renameSync(logFile, logFile + '.old'); fs.appendFileSync(logFile, `${now().toISOString()}  ${line}\n`); } catch { /* the log is a convenience */ } }
  const sources = (o) => { let timer; return Promise.race([getSources(o), new Promise((_, no) => { timer = setTimeout(() => no(new Error('the system did not answer')), 15000); })]).finally(() => clearTimeout(timer)); };
  const isScreen = (s) => String(s.id).startsWith('screen:');

  async function list() {
    const own = new Set(ownIds()), all = (await sources({ types: ['window', 'screen'], thumbnailSize: SMALL, fetchWindowIcons: true })).filter((s) => !own.has(s.id));
    const hidden = all.filter((s) => !isScreen(s) && isPrivate(s.name)).length;
    // a private window that is open could be visible on the whole screen, so then only single windows are offered
    const shown = all.filter((s) => (isScreen(s) ? !hidden : s.name && !isPrivate(s.name)) && s.thumbnail && !s.thumbnail.isEmpty());
    return { hidden, items: shown.map((s) => ({ id: s.id, name: String(s.name).slice(0, 120), screen: isScreen(s), picture: s.thumbnail.toDataURL(), icon: s.appIcon && !s.appIcon.isEmpty() ? s.appIcon.toDataURL() : '' })) };
  }
  async function capture(id, offered) {
    const was = offered.items.find((i) => i.id === id); if (!was) return { ok: false, error: 'gone' };
    const back = was.screen ? await hideOwn() : () => {};                          // the whole screen should show the person's work, not SHERZ on top of it
    try {
      if (was.screen && (await sources({ types: ['window'], thumbnailSize: { width: 0, height: 0 }, fetchWindowIcons: false })).some((x) => isPrivate(x.name))) { log('refused  a private window is open'); return { ok: false, error: 'private' }; }
      const s = (await sources({ types: [was.screen ? 'screen' : 'window'], thumbnailSize: BIG, fetchWindowIcons: false })).find((x) => x.id === id);
      if (!s || !s.thumbnail || s.thumbnail.isEmpty()) return { ok: false, error: 'gone' };
      if (!was.screen && isPrivate(s.name)) { log('refused  a private window'); return { ok: false, error: 'private' }; }      // e.g. another tab was opened meanwhile
      const jpeg = s.thumbnail.toJPEG(88);
      log(`looked at  ${was.screen ? 'the whole screen' : 'window: ' + String(s.name).replace(/\s+/g, ' ').slice(0, 120)}`);
      return { ok: true, jpeg };
    } finally { back(); }
  }
  /** opens the picker; resolves with { ok:true, jpeg } or { ok:false, error: 'off' | 'busy' | 'canceled' | 'none' | 'gone' | 'private' | 'failed' } */
  async function look() {
    if (!enabled()) return { ok: false, error: 'off' };
    if (busy) return { ok: false, error: 'busy' };
    busy = true;
    try {
      if (again()) { const r = await capture(kept.item.id, { items: [kept.item] }); if (r.ok) return r; forget(); }       // closed or turned private → choose again
      const offered = await list(); if (!offered.items.length) return { ok: false, error: 'none' };
      const answer = await openPicker(offered), id = answer && typeof answer === 'object' ? answer.id : answer;
      if (!id) return { ok: false, error: 'canceled' };
      if (!enabled()) return { ok: false, error: 'off' };                          // switched off in the tray while the picker was open
      const r = await capture(id, offered); if (r.ok && answer.keep === true) keep(offered.items.find((i) => i.id === id));
      return r;
    } catch (e) { log('failed  ' + (e && e.message)); return { ok: false, error: 'failed' }; } finally { busy = false; }
  }
  /** the person picks ONE window to work in → its Windows handle, or null. `ok(handle)` leaves out windows where SHERZ may not act. */
  async function choose(ok) {
    if (busy) return null; busy = true; const handle = (id) => Number((/^window:(\d+):/.exec(id) || [])[1]) || 0;
    try {
      const all = await list(), items = all.items.filter((i) => !i.screen && handle(i.id) && ok(handle(i.id))); if (!items.length) return null;
      if (work && work.until > Date.now() && items.some((i) => i.id === work.id)) return handle(work.id); work = null;        // ticked "work here for 10 minutes"; a window that turned private is not in the list any more
      const answer = await openPicker({ hidden: all.hidden, items, work: true }); if (!answer || !items.some((i) => i.id === answer.id)) return null;
      if (answer.keep === true) work = { id: answer.id, until: Date.now() + keepMs }; return handle(answer.id);
    } finally { busy = false; }
  }
  return { look, choose, logFile, again, forget };
}
module.exports = { createScreen, isPrivate };
