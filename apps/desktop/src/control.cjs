'use strict';
// SHERZ uses the mouse and keyboard in ONE window the person chose, and does nothing that was not shown and approved first. Every rule is enforced here on the computer; neither the chat page nor the server can skip one.
//   • One yes for one task: the first steps are shown in SHERZ's own panel and marked on the screen, and nothing happens before the person clicks Allow there or says "ha, davom et". Then the task runs to
//     its end in that window, each step shown in the panel. What cannot be undone (paying, deleting, sending, publishing, installing…) is always asked alone and needs two clicks: a voice is not enough.
//     A list of steps ends early when the window moves, closes or opens something new.
//   • Only the chosen program: a click that would land on another program is refused, and typing stops if another program comes to the front.
//   • Never in password managers, banking / payment or private windows, never in command lines and system tools, never into a password box, and never types passwords, codes or card numbers.
//   • Stop (Ctrl+Alt+S, the panel, the tray) works at once and without internet. Moving the mouse while SHERZ is acting stops it too.
// Kept free of Electron imports so it can be tested with plain Node.
const fs = require('node:fs');
const path = require('node:path');
const { isPrivate } = require('./screen.cjs');
const { KEYS } = require('./win-input.cjs');

const MAX_STEPS = 40, MAX_MS = 10 * 60000, ASK_MS = 3 * 60000, MAX_TEXT = 1000, MAX_LIST = 5, HAND_PX = 24, LOG_MAX = 256 * 1024;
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

// what cannot be taken back
const RISKY = /\b(send|submit|post|publish|share|delete|remove|erase|wipe|format (?:disk|drive|usb)|reset|empty (?:trash|recycle|bin)|overwrite|buy|pay|order|purchase|checkout|subscribe|transfer|donate|install|uninstall|confirm|sign(?![ -]?(?:in|up|out)))\b|yubor|jo[‘’'ʻ`]?nat|o[‘’'ʻ`]?chir|sotib|to[‘’'ʻ`]?la|buyurtma|o[‘’'ʻ`]?rnat|tasdiq|отправ|опублик|удал|стер|очист|перезапис|купить|оплат|заказ|перев(?:ести|од средств)|установ|подтверд|подпис/iu;
// here Enter sends what was written to other people
const CHAT = /telegram|whatsapp|discord|slack|teams|skype|viber|signal|outlook|thunderbird|messenger|instagram|facebook|linkedin|gmail|\bmail\b|почта|\bchat\b|\bчат\b|\bdirect\b/iu;
const SECRET = /passw|парол|\bparol|\bpin\b|\bcvv|\bcvc|\botp\b|2fa|one[- ]time|verification code|код подтвержд|tasdiqlash kodi|card number|номер карты|karta raqam/iu;
const cardLike = (t) => (String(t).match(/\d(?:[ -]?\d){12,18}/g) || []).some((m) => { const d = m.replace(/\D/g, ''); let n = 0; for (let i = 0; i < d.length; i++) { let x = +d[d.length - 1 - i]; if (i % 2 && (x *= 2) > 9) x -= 9; n += x; } return n % 10 === 0; });
// what the person says while SHERZ asks. Every word must belong to a yes ("Ha, davom et"), so that a sentence that only contains one is never a yes. The same words as in lib/controlStep.js.
const YES = new Set('ha xa haa mayli xop davom tasdiqlayman tasdiqladim roziman ruxsat boshla boshlang boshlayver bajar bajaring bajaraver qilaver ok okay yes yeah yep sure continue proceed approve approved confirm confirmed да давай продолжай продолжайте подтверждаю разрешаю согласен хорошо ок делай выполняй начинай ҳа майли'.split(' ')), SOFT = new Set('et eting ettir ettiring etaver beraman iltimos sherz sherzz шерз endi men shuni hammasini albatta qil go ahead do it all please и все всё это конечно пожалуйста'.split(' '));
const NO = new Set('yoq kerakmas bekor qilma qilmang no nope dont cancel нет отмена отмени ненадо йўқ'.split(' ')), HALT = new Set('toxta toxtat toxtang toxtating stop halt стоп остановись остановить хватит тўхта'.split(' '));
/** → 'yes' | 'no' | 'stop' | null (something else was said) */
function spokenAnswer(text) {
  const w = String(text || '').toLowerCase().replace(/[‘’'ʻʼ`]/g, '').split(/[^\p{L}\p{N}]+/u).filter(Boolean); if (!w.length || w.length > 7) return null;
  if (w.some((x) => HALT.has(x))) return 'stop'; if (w.some((x) => NO.has(x))) return 'no';
  return w.every((x) => YES.has(x) || SOFT.has(x)) && (w.some((x) => YES.has(x)) || /\b(go ahead|do it)\b/.test(w.join(' '))) ? 'yes' : null;
}
/** two small pictures of the same window: nothing but a blinking cursor changed? */
function same(a, b) { if (!a || !b || a.length !== b.length) return false; let n = 0; for (let i = 0; i < a.length; i += 4) if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 60) n++; return n <= a.length / 4 * 0.006; }
const one = (s, n) => String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
const BLOCKED = [['ctrl', 'escape'], ['ctrl', 'shift', 'escape'], ['alt', 'tab'], ['alt', 'escape'], ['alt', 'space'], ['ctrl', 'alt', 'delete']];      // they leave the chosen window
/** the server's action → a clean one, or null. x and y are 0…1000 across the picture. */
function cleanAction(a, where = '') {
  if (!a || typeof a !== 'object') return null;
  const base = { type: a.type, say: one(a.say, 200), label: one(a.label, 80), risky: a.risky === true }, at = () => { const x = Number(a.x), y = Number(a.y); return a.x != null && a.y != null && x >= 0 && x <= 1000 && y >= 0 && y <= 1000 ? { x, y } : null; };
  let r = null;
  if (['click', 'double_click', 'right_click', 'move'].includes(a.type)) { const p = at(); r = p && { ...base, ...p }; }
  else if (a.type === 'scroll') { const p = at(), n = Math.round(Number(a.amount)); r = p && n && Math.abs(n) <= 10 ? { ...base, ...p, amount: n } : null; }
  else if (a.type === 'type') { const text = String(a.text == null ? '' : a.text).replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ''); r = text && text.length <= MAX_TEXT && !SECRET.test(base.label) && !cardLike(text) ? { ...base, text } : null; }
  else if (a.type === 'keys') { const k = Array.isArray(a.keys) ? a.keys.map((x) => String(x).toLowerCase()) : []; const mods = k.filter((x) => ['ctrl', 'shift', 'alt'].includes(x)); r = k.length && k.length <= 4 && new Set(k).size === k.length && k.every((x) => KEYS.has(x)) && k.length - mods.length === 1 && !BLOCKED.some((b) => b.length === k.length && b.every((x) => k.includes(x))) ? { ...base, keys: [...mods, k.find((x) => !mods.includes(x))] } : null; }
  if (!r) return null;
  const k = r.keys || [], sends = CHAT.test(where);
  if (RISKY.test(r.label) || RISKY.test(r.say) || (sends && ((r.text && /\n/.test(r.text)) || k.includes('enter'))) || (k.includes('enter') && k.includes('ctrl')) || (k.includes('delete') && k.includes('shift'))) r.risky = true;
  return r;
}

function createControl({ dir, input, grab, pickWindow, ask, mark = () => {}, makeRoom = () => {}, onStep = () => {}, ownPids = () => [], enabled = () => true, armStop = () => true, onChange = () => {}, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = Date.now }) {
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
  async function picture(me, wait = 0) {
    alive(me); target(me); await front(me); if (wait) await sleep(wait); alive(me); const w = target(me);
    for (let i = 1; i < 8; i++) for (let j = 1; j < 8; j++) { const h = input().at(w.x + w.width * i / 8, w.y + w.height * j / 8); if (h && h !== me.hwnd) { const o = input().window(h); if (o && !mine(me, { ...o, hwnd: h }) && isPrivate(o.title)) { stop('private'); throw new Stop('private'); } } }      // a private window lies on top of it
    let p = await grab(w); alive(me); if (!p) throw new Error('no picture');
    for (let n = 0; wait && p.sig && n < 8; n++) { await sleep(180); alive(me); const q = await grab(w); alive(me); if (!q) break; const calm = same(p.sig, q.sig); p = q; if (calm) break; }      // wait until the page has finished changing, not a fixed time
    me.rect = { x: p.x, y: p.y, width: p.width, height: p.height }; me.win = { x: w.x, y: w.y, width: w.width, height: w.height }; me.fg = input().foreground(); me.zoom = p.zoom || null; return { jpeg: p.jpeg };
  }
  const point = (me, a) => ({ x: me.rect.x + a.x / 1000 * (me.rect.width - 1), y: me.rect.y + a.y / 1000 * (me.rect.height - 1) });
  function pointOk(me, p) { const h = input().at(p.x, p.y), o = h ? input().window(h) : null; if (!h || (h !== me.hwnd && (!o || o.pid !== me.pid))) throw new Error('something else covers this place'); const bad = offLimits(o, ownPids()); if (bad) { stop(bad); throw new Stop(bad); } }

  function steady(me) { const w = target(me); if (me.win && ['x', 'y', 'width', 'height'].some((k) => Math.abs(w[k] - me.win[k]) > 2)) throw new Error('the window moved or changed its size: look again'); }

  async function run(me, a, n = 0) {
    const I = input(); let hand = I.cursor(), still = 0, drift = 0;
    if (n) { await sleep(220); alive(me); if (I.foreground() !== me.fg) throw new Error('something new opened: look again'); hand = I.cursor(); }      // a later step of a list: the picture must still be true
    else for (let i = 0; i < 40 && still < 3; i++) { await sleep(40); alive(me); const c = I.cursor(); still = Math.hypot(c.x - hand.x, c.y - hand.y) < 3 ? still + 1 : 0; hand = c; }      // let the person's hand rest after the click on Allow
    const watch = () => { alive(me); const c = I.cursor(); drift = Math.max(0, drift - 1) + Math.hypot(c.x - hand.x, c.y - hand.y); hand = c; if (drift > HAND_PX) { stop('hand'); throw new Stop('hand'); } };      // a small knock on the table is not a hand
    steady(me); await front(me); if (!n) me.fg = I.foreground();
    if ('x' in a) {
      const p = point(me, a), from = I.cursor(); pointOk(me, p);
      const far = Math.hypot(p.x - from.x, p.y - from.y), steps = Math.max(8, Math.min(24, Math.round(far / 45)));
      for (let i = 1; i <= steps; i++) { const k = i / steps, e = k * k * (3 - 2 * k), x = Math.round(from.x + (p.x - from.x) * e), y = Math.round(from.y + (p.y - from.y) * e); I.move(x, y); hand = I.cursor(); if (Math.hypot(hand.x - x, hand.y - y) > 2) hand = { x, y }; await sleep(10); watch(); }      // starts and lands softly
      I.move(Math.round(p.x), Math.round(p.y)); hand = { x: Math.round(p.x), y: Math.round(p.y) }; await sleep(50); watch(); steady(me); pointOk(me, p);      // buttons that react to the mouse get a moment
      if (a.type === 'click') I.button('left'); else if (a.type === 'double_click') I.button('left', 2); else if (a.type === 'right_click') I.button('right'); else if (a.type === 'scroll') I.wheel(-a.amount);
    } else if (a.type === 'type') {
      for (const c of a.text) { watch(); keyboardOk(me); if (c === '\n') I.press(['enter']); else if (c === '\t') I.press(['tab']); else I.char(c); await sleep(12); }
    } else if (a.type === 'keys') { watch(); keyboardOk(me); I.press(a.keys); }
  }
  /** shows one group of steps, waits for the answer, does them in order → a result for each step that was reached */
  async function approve(me, group) {
    if (me.steps + group.length > MAX_STEPS) { stop('steps'); throw new Stop('steps'); }
    alive(me); target(me); const out = []; let at = 0;
    try {
      const places = group.filter((a) => 'x' in a).map((a) => point(me, a));
      if (places.length) { await front(me); steady(me); makeRoom(places); places.forEach((p) => pointOk(me, p)); if (!me.trusted || group[0].risky) mark(places); } else mark(null);
      const free = me.trusted && !group[0].risky, answer = free ? 'yes' : await new Promise((resolve) => { const timer = setTimeout(() => resolve('late'), ASK_MS); me.cancelAsk = () => { clearTimeout(timer); resolve('stop'); }; Promise.resolve(ask({ steps: group, once: !group[0].risky, step: me.steps + 1, name: me.name })).then((x) => { clearTimeout(timer); resolve(x); }, () => resolve('stop')); });
      me.cancelAsk = null; mark(null); alive(me);
      if (answer === 'stop' || answer === 'late') { stop(answer === 'late' ? 'time' : 'stopped'); throw new Stop(me.ended); }
      if (answer !== 'yes') { const no = answer === 'wrong' ? 'wrong_place' : 'refused'; log(`${no}  ${group.map(words).join('  +  ')}`); return [no]; }
      if (!free && !group[0].risky) { me.trusted = true; log('approved  this task'); }
      for (; at < group.length; at++) { me.steps++; onStep(group[at], me.name); await run(me, group[at], at); log(`done  ${words(group[at])}`); out.push('done'); }
    } catch (e) { if (e instanceof Stop) throw e; input().releaseAll(); out.push('failed: ' + e.message); log(`failed  ${words(group[at])}  (${e.message})`); }
    return out;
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
        const hwnd = await pickWindow((h) => !offLimits(input().window(h), ownPids()), one(goal, 600)); if (!hwnd) return { ok: false, error: 'canceled' };
        const w = input().window(hwnd), bad = offLimits(w, ownPids()); if (bad) { log(`refused  ${bad}`); return { ok: false, error: bad }; }
        const me = { hwnd, pid: w.pid, name: one(w.title, 80), goal: one(goal, 300), steps: 0, since: now(), rect: null };
        if (!armStop(() => stop('stopped'))) return { ok: false, error: 'nostop' };                      // no emergency key → no control
        s = me; log(`started  window: ${me.name}  (${exeOf(w)})`); onChange({ active: true, name: me.name, goal: me.goal });
        return { ok: true, ...(await picture(me)) };
      } catch (e) { const why = e instanceof Stop ? e.why : 'failed'; if (!(e instanceof Stop)) log('failed  ' + e.message); stop(why); return { ok: false, error: why }; } finally { opening = false; }
    },
    /** the full-size picture around one place (x, y 0…1000), to aim better → { ok, jpeg, box } with the box in the same 0…1000 measure */
    zoom(x, y) { const z = s && !s.busy && s.zoom, ok = [x, y].every((n) => Number.isFinite(n) && n >= 0 && n <= 1000), r = z && ok ? z(x, y) : null; return r ? { ok: true, ...r } : { ok: false }; },
    /** one action or a list of up to 5: shown, approved, checked again, done → { ok, results: one for each step reached, result: the last one, jpeg } or { ok:false, stopped }
     *  a result is 'done' | 'refused' | 'wrong_place' | 'failed: …' */
    async act(raw) {
      const me = s; if (!me || me.busy) return { ok: false, stopped: 'stopped' };
      me.busy = true;
      try {
        const raws = (Array.isArray(raw) ? raw.slice(0, MAX_LIST) : [raw]), where = `${me.name} ${exeOf(target(me))} ${target(me).title}`, list = raws.map((a) => cleanAction(a, where)), results = [];
        for (let i = 0; i < list.length;) {
          if (!list[i]) { results.push('failed: this action is not allowed'); break; }
          const group = [list[i]]; while (!list[i].risky && list[i + group.length] && !list[i + group.length].risky) group.push(list[i + group.length]);      // a risky step is always asked alone
          if (i) { await sleep(250); alive(me); if (input().foreground() !== me.fg) { results.push('failed: something new opened: look again'); break; } }
          const r = await approve(me, group); results.push(...r); if (r[r.length - 1] !== 'done') break; i += group.length;
        }
        mark(null); if (!list.length) throw new Error('nothing to do');
        return { ok: true, results, result: results[results.length - 1], ...(await picture(me, results.includes('done') ? 200 : 60)) };
      } catch (e) { const why = e instanceof Stop ? e.why : 'failed'; if (!(e instanceof Stop)) log('failed  ' + e.message); if (s === me) stop(why); return { ok: false, stopped: why }; } finally { me.busy = false; }
    },
    end(why) { stop(why === 'finished' ? 'finished' : 'stopped'); },
  };
}
module.exports = { createControl, cleanAction, offLimits, spokenAnswer };
