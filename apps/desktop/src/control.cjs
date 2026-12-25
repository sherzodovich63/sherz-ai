'use strict';
// SHERZ uses the mouse and keyboard in ONE window the person chose, one approved action at a time. Every rule is enforced here on the computer; neither the chat page nor the server can skip one.
//   • Each action is shown in SHERZ's own panel and marked on the screen, and runs only after the person clicks Allow there. Sending, deleting, paying, installing… need a second click.
//   • Only the chosen program: a click that would land on another program is refused, and typing stops if another program comes to the front.
//   • Never in password managers, banking / payment or private windows, never in command lines and system tools, never into a password box.
//   • Stop (Ctrl+Alt+S, the panel, the tray) works at once and without internet. Moving the mouse while SHERZ is acting stops it too.
// Kept free of Electron imports so it can be tested with plain Node.
const fs = require('node:fs');
const path = require('node:path');
const { isPrivate } = require('./screen.cjs');
const { KEYS } = require('./win-input.cjs');

const MAX_STEPS = 40, MAX_MS = 10 * 60000, ASK_MS = 3 * 60000, MAX_TEXT = 1000, HAND_PX = 12, LOG_MAX = 256 * 1024;
const SYSTEM_EXE = /^(cmd|powershell|pwsh|powershell_ise|windowsterminal|openconsole|conhost|wt|bash|wsl|mintty|putty|regedit|taskmgr|mmc|msconfig|gpedit|consent|credentialuibroker|logonui|lockapp|securityhealth\w*|eventvwr|diskpart|perfmon)(\.exe)?$/i;
const SYSTEM_CLASS = /^(ConsoleWindowClass|CASCADIA_HOSTING_WINDOW_CLASS|RegEdit_RegEdit|TaskManagerWindow|mintty|PuTTY)$/i;
const exeOf = (w) => String(w && w.exe || '').split(/[\\/]/).pop();
/** why SHERZ may not act in this window, or null */
function offLimits(w, ownPids = []) {
  if (!w) return 'gone';
  if (ownPids.includes(w.pid)) return 'own';
  if (isPrivate(w.title)) return 'private';
  return SYSTEM_EXE.test(exeOf(w)) || SYSTEM_CLASS.test(w.cls) ? 'system' : null;
}

const RISKY = /\b(send|submit|post|publish|share|delete|remove|erase|format|reset|buy|pay|order|purchase|subscribe|install|uninstall|update|confirm|accept|agree|sign|transfer|save|overwrite|replace|close|quit|exit|log ?out|sign ?out)\b|yubor|jo[‘’'ʻ`]?nat|o[‘’'ʻ`]?chir|sotib|to[‘’'ʻ`]?la|o[‘’'ʻ`]?rnat|tasdiq|saqla|yop|chiqish|отправ|опублик|удал|стер|купить|оплат|заказ|установ|подтверд|соглас|сохран|замен|закры|выйти|выход/iu;
const one = (s, n) => String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
const BLOCKED = [['ctrl', 'escape'], ['ctrl', 'shift', 'escape'], ['alt', 'tab'], ['alt', 'escape'], ['alt', 'space'], ['ctrl', 'alt', 'delete']];      // they leave the chosen window
/** the server's action → a clean one, or null. x and y are 0…1000 across the picture. */
function cleanAction(a) {
  if (!a || typeof a !== 'object') return null;
  const base = { type: a.type, say: one(a.say, 200), label: one(a.label, 80), risky: a.risky === true }, at = () => { const x = Number(a.x), y = Number(a.y); return a.x != null && a.y != null && x >= 0 && x <= 1000 && y >= 0 && y <= 1000 ? { x, y } : null; };
  let r = null;
  if (['click', 'double_click', 'right_click', 'move'].includes(a.type)) { const p = at(); r = p && { ...base, ...p }; }
  else if (a.type === 'scroll') { const p = at(), n = Math.round(Number(a.amount)); r = p && n && Math.abs(n) <= 10 ? { ...base, ...p, amount: n } : null; }
  else if (a.type === 'type') { const text = String(a.text == null ? '' : a.text).replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ''); r = text && text.length <= MAX_TEXT ? { ...base, text } : null; }
  else if (a.type === 'keys') { const k = Array.isArray(a.keys) ? a.keys.map((x) => String(x).toLowerCase()) : []; const mods = k.filter((x) => ['ctrl', 'shift', 'alt'].includes(x)); r = k.length && k.length <= 4 && new Set(k).size === k.length && k.every((x) => KEYS.has(x)) && k.length - mods.length === 1 && !BLOCKED.some((b) => b.length === k.length && b.every((x) => k.includes(x))) ? { ...base, keys: [...mods, k.find((x) => !mods.includes(x))] } : null; }
  if (!r) return null;
  if (RISKY.test(r.label) || RISKY.test(r.say) || (r.text && /\n/.test(r.text)) || (r.keys && (r.keys.includes('enter') || r.keys.includes('delete') || (r.keys.length > 1 && /^(ctrl|alt)$/.test(r.keys[0]) && /^(w|q|s|enter|f4|d)$/.test(r.keys[r.keys.length - 1]))))) r.risky = true;
  return r;
}

function createControl({ dir, input, grab, pickWindow, ask, mark = () => {}, ownPids = () => [], enabled = () => true, armStop = () => true, onChange = () => {}, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = Date.now }) {
  const logFile = path.join(dir, 'control.log'); let s = null, opening = false;
  const log = (line) => { try { fs.mkdirSync(dir, { recursive: true }); if (fs.existsSync(logFile) && fs.statSync(logFile).size > LOG_MAX) fs.renameSync(logFile, logFile + '.old'); fs.appendFileSync(logFile, `${new Date(now()).toISOString()}  ${line}\n`); } catch { /* the log is a convenience */ } };
  class Stop extends Error { constructor(why) { super(why); this.why = why; } }

  function stop(why = 'stopped') {
    const was = s; if (!was) return;
    s = null; was.ended = why; try { input().releaseAll(); } catch { /* not loaded */ } mark(null); armStop(null); if (was.cancelAsk) was.cancelAsk(); log(`ended  ${why}  (${was.steps} actions)`); onChange({ active: false, why });
  }
  const alive = (me) => { if (s !== me) throw new Stop(me.ended || 'stopped'); if (now() - me.since > MAX_MS) { stop('time'); throw new Stop('time'); } };
  const mine = (me, w) => !!w && (w.pid === me.pid || w.hwnd === me.hwnd);
  function target(me) {                                                          // the chosen window, checked again before everything SHERZ does
    const w = input().window(me.hwnd), bad = offLimits(w, ownPids()); if (!w || w.pid !== me.pid) { stop('gone'); throw new Stop('gone'); }
    if (bad) { stop(bad); throw new Stop(bad); } return w;
  }
  async function front(me) {
    const f = input().foreground(); if (f === me.hwnd || (f && (input().window(f) || {}).pid === me.pid)) return;      // a menu or a dialog of the same program may stay open
    input().focus(me.hwnd); await sleep(250); alive(me);
    const g = input().foreground(); if (g !== me.hwnd && (input().window(g) || {}).pid !== me.pid) throw new Error('the window could not be brought to the front');
  }
  function keyboardOk(me) {
    const g = input().foreground(), w = input().window(g); if (g !== me.hwnd && (!w || w.pid !== me.pid)) throw new Error('another window came to the front');
    const bad = offLimits(w, ownPids()); if (bad) { stop(bad); throw new Stop(bad); } if (w.secret) throw new Error('this is a password box: the person must type it');
  }
  async function picture(me) {
    alive(me); target(me); await front(me); const w = target(me);
    for (let i = 1; i < 8; i++) for (let j = 1; j < 8; j++) { const h = input().at(w.x + w.width * i / 8, w.y + w.height * j / 8); if (h && h !== me.hwnd) { const o = input().window(h); if (o && !mine(me, { ...o, hwnd: h }) && isPrivate(o.title)) { stop('private'); throw new Stop('private'); } } }      // a private window lies on top of it
    const p = await grab(w); alive(me); if (!p) throw new Error('no picture'); me.rect = { x: p.x, y: p.y, width: p.width, height: p.height }; return { jpeg: p.jpeg };
  }
  const point = (me, a) => ({ x: me.rect.x + a.x / 1000 * (me.rect.width - 1), y: me.rect.y + a.y / 1000 * (me.rect.height - 1) });
  function pointOk(me, p) { const h = input().at(p.x, p.y), o = h ? input().window(h) : null; if (!h || (h !== me.hwnd && (!o || o.pid !== me.pid))) throw new Error('something else covers this place'); const bad = offLimits(o, ownPids()); if (bad) { stop(bad); throw new Stop(bad); } }

  async function run(me, a) {
    const I = input(); let hand = I.cursor(), still = 0;
    for (let i = 0; i < 40 && still < 4; i++) { await sleep(50); alive(me); const c = I.cursor(); still = Math.hypot(c.x - hand.x, c.y - hand.y) < 3 ? still + 1 : 0; hand = c; }      // let the person's hand rest after the click on Allow
    const watch = () => { alive(me); const c = I.cursor(); if (Math.hypot(c.x - hand.x, c.y - hand.y) > HAND_PX) { stop('hand'); throw new Stop('hand'); } };
    target(me); await front(me);
    if ('x' in a) {
      const p = point(me, a), from = I.cursor(); pointOk(me, p);
      for (let i = 1; i <= 12; i++) { const x = Math.round(from.x + (p.x - from.x) * i / 12), y = Math.round(from.y + (p.y - from.y) * i / 12); I.move(x, y); hand = { x, y }; await sleep(14); watch(); }
      pointOk(me, p); watch();
      if (a.type === 'click') I.button('left'); else if (a.type === 'double_click') I.button('left', 2); else if (a.type === 'right_click') I.button('right'); else if (a.type === 'scroll') I.wheel(-a.amount);
    } else if (a.type === 'type') {
      for (const c of a.text) { watch(); keyboardOk(me); if (c === '\n') I.press(['enter']); else if (c === '\t') I.press(['tab']); else I.char(c); await sleep(12); }
    } else if (a.type === 'keys') { watch(); keyboardOk(me); I.press(a.keys); }
  }
  const words = (a) => (a.type === 'type' ? `type ${a.text.length} characters` : a.type === 'keys' ? a.keys.join('+') : a.type) + (a.label ? ` “${a.label}”` : '');      // never what was typed

  return {
    logFile, stop,
    state: () => (s ? { active: true, name: s.name, steps: s.steps } : { active: false }),
    /** the person picks the window → { ok, jpeg } */
    async start(goal) {
      if (!enabled()) return { ok: false, error: 'off' }; if (s || opening) return { ok: false, error: 'busy' };
      opening = true;
      try {
        const hwnd = await pickWindow((h) => !offLimits(input().window(h), ownPids())); if (!hwnd) return { ok: false, error: 'canceled' };
        const w = input().window(hwnd), bad = offLimits(w, ownPids()); if (bad) return { ok: false, error: bad };
        const me = { hwnd, pid: w.pid, name: one(w.title, 80), goal: one(goal, 300), steps: 0, since: now(), rect: null };
        if (!armStop(() => stop('stopped'))) return { ok: false, error: 'nostop' };                      // no emergency key → no control
        s = me; log(`started  window: ${me.name}  (${exeOf(w)})`); onChange({ active: true, name: me.name, goal: me.goal });
        return { ok: true, ...(await picture(me)) };
      } catch (e) { const why = e instanceof Stop ? e.why : 'failed'; if (!(e instanceof Stop)) log('failed  ' + e.message); stop(why); return { ok: false, error: why }; } finally { opening = false; }
    },
    /** one action: shown, approved, checked again, done → { ok, result: 'done' | 'refused' | 'wrong_place' | 'failed: …', jpeg } or { ok:false, stopped } */
    async act(raw) {
      const me = s; if (!me || me.busy) return { ok: false, stopped: 'stopped' };
      me.busy = true;
      try {
        const a = cleanAction(raw); let result;
        if (!a) result = 'failed: this action is not allowed';
        else if (me.steps >= MAX_STEPS) { stop('steps'); throw new Stop('steps'); }
        else {
          alive(me); target(me); let answer;
          try {
            if ('x' in a) { const p = point(me, a); await front(me); pointOk(me, p); mark(p); } else mark(null);
            answer = await new Promise((resolve) => { const timer = setTimeout(() => resolve('late'), ASK_MS); me.cancelAsk = () => { clearTimeout(timer); resolve('stop'); }; Promise.resolve(ask({ ...a, step: me.steps + 1, name: me.name })).then((x) => { clearTimeout(timer); resolve(x); }, () => resolve('stop')); });
            me.cancelAsk = null; mark(null); alive(me);
            if (answer === 'stop' || answer === 'late') { stop(answer === 'late' ? 'time' : 'stopped'); throw new Stop(me.ended); }
            if (answer === 'yes') { me.steps++; await run(me, a); log(`done  ${words(a)}`); result = 'done'; } else { result = answer === 'wrong' ? 'wrong_place' : 'refused'; log(`${result}  ${words(a)}`); }
          } catch (e) { if (e instanceof Stop) throw e; input().releaseAll(); result = 'failed: ' + e.message; log(`failed  ${words(a)}  (${e.message})`); }
        }
        mark(null); await sleep(result === 'done' ? 700 : 100);
        return { ok: true, result, ...(await picture(me)) };
      } catch (e) { const why = e instanceof Stop ? e.why : 'failed'; if (!(e instanceof Stop)) log('failed  ' + e.message); if (s === me) stop(why); return { ok: false, stopped: why }; } finally { me.busy = false; }
    },
    end(why) { stop(why === 'finished' ? 'finished' : 'stopped'); },
  };
}
module.exports = { createControl, cleanAction, offLimits };
