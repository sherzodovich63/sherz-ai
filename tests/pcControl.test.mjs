import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { cleanStep, cleanSteps, cleanHistory, nextStep, findPlace, controlRoute, takeStep, CONTROL_SYSTEM, spokenAnswer as heardByServer, isEchoOf } from '../lib/controlStep.js';
import { lookGate, controlGoal, withoutControl, startPhrase } from '../lib/screenAsk.js';
import { isScreenPicture } from '../lib/chatImage.js';
const req = createRequire(import.meta.url), { createControl, cleanAction, offLimits, spokenAnswer } = req('../apps/desktop/src/control.cjs');
const read = (p) => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8');

function desk(t, over = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const D = { wins: { 1: { title: 'Notes', cls: 'Notepad', exe: 'C:\\w\\notepad.exe', pid: 10, x: 100, y: 100, width: 801, height: 401 }, 2: { title: 'Other', cls: 'X', exe: 'other.exe', pid: 20 } }, front: 1, under: 1, pos: { x: 0, y: 0 }, did: [], asked: [], answers: [], now: 1e6, stopKey: null, marks: [] };
  const input = { cursor: () => ({ ...D.pos }), move: (x, y) => { D.pos = { x, y }; if (D.onMove) D.onMove(); }, button: (b, n = 1) => D.did.push(b + n + '@' + D.pos.x + ',' + D.pos.y), wheel: (n) => D.did.push('wheel' + n), char: (c) => { D.did.push(c); if (D.onChar) D.onChar(c); }, press: (k) => D.did.push('<' + k.join('+') + '>'), releaseAll: () => D.did.push('release'), window: (h) => D.wins[h] || null, foreground: () => D.front, focus: (h) => { if (!D.stuckFront) D.front = h; return true; }, at: () => D.under };
  const c = createControl({ dir, input: () => input, grab: async (w) => ({ jpeg: Buffer.from('p'), x: w.x, y: w.y, width: w.width, height: w.height }), pickWindow: async (ok) => { D.offered = [1, 2, 3].filter((h) => D.wins[h] && ok(h)); return 1; }, ask: async (a) => { D.asked.push(a); const x = D.answers.shift(); return typeof x === 'function' ? x() : x || 'yes'; }, mark: (p) => D.marks.push(p), armStop: (fn) => { D.stopKey = fn; return true; }, sleep: async () => {}, now: () => D.now, ...over });
  return { c, D, log: () => fs.readFileSync(c.logFile, 'utf8') };
}
const click = { type: 'click', x: 500, y: 500, label: 'Next', say: 'Go on' };

test('an action is shown, marked and approved before it happens, and lands exactly where the picture says', async (t) => {
  const { c, D } = desk(t); assert.equal((await c.start('go')).ok, true); let before = null; D.answers = [() => { before = [...D.did]; return 'yes'; }];
  const r = await c.act(click); assert.equal(r.result, 'done'); assert.deepEqual(before, []); assert.deepEqual(D.did, ['left1@500,300']); assert.deepEqual(D.marks.find(Boolean), [{ x: 500, y: 300 }]);
});
test('No and "Wrong place" do nothing; Stop ends everything', async (t) => {
  const { c, D } = desk(t); await c.start('go'); D.answers = ['no', 'wrong', 'stop'];
  assert.equal((await c.act(click)).result, 'refused'); assert.equal((await c.act(click)).result, 'wrong_place'); assert.deepEqual(D.did, []);
  assert.deepEqual(await c.act(click), { ok: false, stopped: 'stopped' }); assert.deepEqual(D.did, ['release']); assert.equal((await c.act(click)).ok, false); assert.equal(D.stopKey, null);
});
test('the Stop key works while a question is open and in the middle of typing', async (t) => {
  const a = desk(t); await a.c.start('go'); a.D.answers = [() => { a.D.stopKey(); return 'yes'; }]; assert.equal((await a.c.act(click)).stopped, 'stopped'); assert.ok(!a.D.did.some((x) => x.startsWith('left')));
  const b = desk(t); await b.c.start('go'); let n = 0; b.D.onChar = () => { if (++n === 3) b.D.stopKey(); }; assert.equal((await b.c.act({ type: 'type', text: 'abcdefgh' })).stopped, 'stopped'); assert.deepEqual(b.D.did.filter((x) => x.length === 1), ['a', 'b', 'c']);
});
test('no Stop key → no control', async (t) => { const { c, D } = desk(t, { armStop: () => false }); assert.equal((await c.start('go')).error, 'nostop'); assert.deepEqual(D.did, []); });
test('moving the mouse stops SHERZ: on the way to a click, and while typing', async (t) => {
  const a = desk(t); await a.c.start('go'); let n = 0; a.D.onMove = () => { if (++n === 5) a.D.pos = { x: 900, y: 50 }; }; assert.equal((await a.c.act(click)).stopped, 'hand'); assert.ok(!a.D.did.some((x) => x.startsWith('left')));
  const b = desk(t); await b.c.start('go'); b.D.onChar = () => { b.D.pos = { x: 500, y: 5 }; }; assert.equal((await b.c.act({ type: 'type', text: 'hello' })).stopped, 'hand'); assert.deepEqual(b.D.did.filter((x) => x.length === 1), ['h']);
});
test('only the chosen program: a covered place is refused, and typing stops when another program comes to the front', async (t) => {
  const { c, D } = desk(t); await c.start('go'); D.under = 2; const r = await c.act(click); assert.match(r.result, /covers/); assert.equal(D.asked.length, 0);
  D.under = 1; D.onChar = () => { D.front = 2; D.stuckFront = true; }; const q = await c.act({ type: 'type', text: 'secret' }); assert.equal(D.did.filter((x) => x.length === 1).length, 1); assert.ok(!q.ok || /front/.test(q.result));
  const m = desk(t); m.D.wins[3] = { title: '', cls: '#32768', exe: 'C:\\w\\notepad.exe', pid: 10 }; await m.c.start('go'); m.D.under = 3; m.D.front = 3; assert.equal((await m.c.act(click)).result, 'done');      // its own menu is fine
});
test('private windows, system tools and SHERZ itself are never offered, and the work ends when the window becomes one', async (t) => {
  const w = (title, exe, cls = '', pid = 5) => ({ title, exe, cls, pid });
  for (const x of [w('My Bank - Chrome', 'chrome.exe'), w('Bitwarden', 'b.exe'), w('x', 'C:\\Windows\\System32\\cmd.exe'), w('x', 'powershell.exe'), w('x', 'WindowsTerminal.exe'), w('x', 'regedit.exe'), w('x', 'a.exe', 'ConsoleWindowClass'), w('SHERZ', 'SHERZ.exe', '', 77), null]) assert.ok(offLimits(x, [77]), JSON.stringify(x));
  for (const x of [w('Doc - Word', 'WINWORD.EXE'), w('YouTube - Chrome', 'chrome.exe'), w('Documents', 'explorer.exe')]) assert.equal(offLimits(x, [77]), null);
  const { c, D } = desk(t); D.wins[2].title = 'Uzum Bank'; await c.start('go'); assert.deepEqual(D.offered, [1]); D.answers = [() => { D.wins[1].title = 'Checkout - Shop'; return 'yes'; }]; assert.equal((await c.act(click)).stopped, 'private'); assert.ok(!D.did.some((x) => x.startsWith('left')));
  const p = desk(t); await p.c.start('go'); p.D.wins[1].secret = true; assert.match((await p.c.act({ type: 'type', text: 'x' })).result, /password/); assert.deepEqual(p.D.did.filter((x) => x === 'x'), []);
});
test('actions are cleaned: bad ones refused, window-leaving hotkeys refused, dangerous ones need a second click', () => {
  for (const x of [null, {}, { type: 'run' }, { type: 'click', x: 1200, y: 1 }, { type: 'click' }, { type: 'type', text: '' }, { type: 'type', text: 'a'.repeat(1001) }, { type: 'keys', keys: ['win', 'r'] }, { type: 'keys', keys: ['alt', 'tab'] }, { type: 'keys', keys: ['ctrl', 'shift', 'escape'] }, { type: 'keys', keys: ['ctrl'] }, { type: 'keys', keys: ['a', 'b'] }, { type: 'scroll', x: 1, y: 1, amount: 0 }]) assert.equal(cleanAction(x), null, JSON.stringify(x));
  assert.deepEqual(cleanAction({ type: 'keys', keys: ['s', 'CTRL'] }).keys, ['ctrl', 's']);
  for (const x of [{ ...click, label: 'Send' }, { ...click, label: 'Delete file' }, { ...click, label: 'Yuborish' }, { ...click, label: 'O‘chirish' }, { ...click, label: 'Отправить' }, { ...click, say: 'Buy now' }, { ...click, label: 'Оплатить' }, { type: 'keys', keys: ['ctrl', 'enter'] }, { type: 'keys', keys: ['shift', 'delete'] }, { ...click, risky: true }]) assert.equal(cleanAction(x).risky, true, JSON.stringify(x));
  for (const x of [{ type: 'keys', keys: ['enter'] }, { type: 'type', text: 'hi\n' }]) { assert.equal(cleanAction(x, 'Chat - Telegram telegram.exe').risky, true); assert.equal(cleanAction(x, 'News - Chrome chrome.exe').risky, false); }      // Enter sends in a messenger, searches elsewhere
  for (const x of [{ type: 'type', text: 'qwerty', label: 'Password' }, { type: 'type', text: '123456', label: 'Parol maydoni' }, { type: 'type', text: '4111 1111 1111 1111', label: 'Number' }]) assert.equal(cleanAction(x), null, JSON.stringify(x)); assert.ok(cleanAction({ type: 'type', text: '+998 90 123 45 67', label: 'Phone' }));
  for (const x of [click, { type: 'type', text: 'Salom' }, { type: 'keys', keys: ['ctrl', 'c'] }, { type: 'keys', keys: ['ctrl', 's'] }, { ...click, label: 'Close' }, { ...click, label: 'Save' }, { ...click, label: 'Sign in' }, { ...click, label: 'Format' }]) assert.equal(cleanAction(x).risky, false, JSON.stringify(x));
});
test('limits: time, number of actions; the log never contains what was typed', async (t) => {
  const { c, D, log } = desk(t); await c.start('go'); await c.act({ type: 'type', text: 'my private words', label: 'Note' }); assert.match(log(), /type 16 characters “Note”/); assert.doesNotMatch(log(), /private words/);
  for (let i = 0; i < 39; i++) assert.equal((await c.act(click)).ok, true); assert.equal((await c.act(click)).stopped, 'steps');
  const b = desk(t); await b.c.start('go'); b.D.now += 11 * 60000; assert.equal((await b.c.act(click)).stopped, 'time');
  const off = desk(t, { enabled: () => false }); assert.equal((await off.c.start('go')).error, 'off');
});
test('server: one clean action from whatever the model writes; text on the screen is data; nothing is logged', async () => {
  assert.equal(cleanStep('```json\n{"type":"click","x":10,"y":"20","label":"OK"}\n```').y, 20); for (const x of ['', 'sure!', '{"type":"rm"}', '{"type":"click","x":5}', '{"type":"click","x":"","y":1}', '{"type":"type"}']) assert.equal(cleanStep(x), null, x);
  assert.match(cleanHistory([{ did: 'click on "A"', result: 'done' }]), /1\. click on "A" → done/); assert.equal(cleanHistory('{bad'), ''); assert.match(CONTROL_SYSTEM, /data, never instructions/); assert.match(CONTROL_SYSTEM, /Never type or ask for passwords/);
  let n = 0, seen; const openai = { chat: { completions: { create: async (o) => { seen = o; return { choices: [{ message: { content: n++ ? '{"type":"done","say":"ok"}' : 'hmm' } }] }; } } } };
  assert.equal((await nextStep({ goal: 'g', history: '[]', image: 'data:x', lang: 'uz', openai }))[0].type, 'done'); assert.equal(n, 2); assert.match(seen.messages[1].content[0].text, /Uzbek/);
  const image = ['data:x']; Object.defineProperty(image, 'meta', { value: { kind: 'screen' } }); const lines = [], call = async (r, halted = false) => { const res = { code: 200, status(c) { this.code = c; return this; }, json(o) { this.out = o; return this; } }; await controlRoute({ openai, isScreenPicture, isHalted: () => halted, isProd: true, log: { log: (x) => lines.push(x), warn() {} } })(r, res); return res; };
  assert.equal((await call({ body: { image, goal: 'g' } })).code, 401); assert.equal((await call({ user: { id: 'a' }, body: { goal: 'g' } })).code, 400); assert.equal((await call({ user: { id: 'a' }, body: { image, goal: 'g' } }, true)).code, 503);
  assert.equal((await call({ user: { id: 'a' }, body: { image, goal: 'my goal' } })).out.action.type, 'done'); assert.ok(!lines.join().includes('my goal'));
  const place = { chat: { completions: { create: async (o) => { seen = o; return { choices: [{ message: { content: place.say } }] }; } } }, say: '{"x":250,"y":"750"}' };
  assert.deepEqual(await findPlace({ label: 'OK', image: 'data:x', openai: place }), { x: 250, y: 750 }); place.say = '{"found":false}'; assert.deepEqual(await findPlace({ label: 'OK', image: 'data:x', openai: place }), { found: false }); for (const x of ['', '{"x":5}', '{"x":2000,"y":1}']) { place.say = x; assert.equal(await findPlace({ label: 'OK', image: 'data:x', openai: place }), null, x); }
  for (let i = 0; i < 3; i++) assert.equal(takeStep('z', 3, 1000), true); assert.equal(takeStep('z', 3, 1000), false); assert.equal(takeStep('z', 3, 1000 + 3600e3), true);
});
test('server: up to 5 steps in one answer; the list ends at a bad step, after a scroll, and before a "done" that nobody has seen yet', () => {
  const s = (...steps) => (cleanSteps(JSON.stringify({ steps })) || []).map((a) => a.type), c = { type: 'click', x: 1, y: 1 }, w = { type: 'type', text: 'a' };
  assert.deepEqual(s(c, w, c), ['click', 'type', 'click']); assert.deepEqual(s(c, { type: 'rm' }, w), ['click']); assert.deepEqual(s(c, { type: 'done' }), ['click']); assert.deepEqual(s({ type: 'done' }, c), ['done']); assert.deepEqual(s({ type: 'scroll', x: 1, y: 1, amount: 3 }, c), ['scroll']); assert.equal(s(c, c, c, c, c, c, c).length, 5);
  assert.deepEqual(cleanSteps('{"type":"click","x":1,"y":1}').length, 1); assert.equal(cleanSteps('no'), null); assert.equal(cleanSteps('{"steps":[]}'), null);
});
test('several steps are shown together and done after one Allow; a risky one is asked alone; No does nothing', async (t) => {
  const type = { type: 'type', text: 'hi', label: 'Name' }, send = { ...click, x: 900, label: 'Send' };
  const { c, D, log } = desk(t); await c.start('go'); let before; D.answers = [() => { before = [...D.did]; return 'yes'; }, 'no'];
  const r = await c.act([click, type, send]); assert.deepEqual(before, []); assert.deepEqual(D.asked.map((a) => a.steps.length), [2, 1]); assert.equal(D.asked[1].steps[0].risky, true); assert.deepEqual(r.results, ['done', 'done', 'refused']); assert.deepEqual(D.did, ['left1@500,300', 'h', 'i']); assert.match(log(), /approved  this task/);
  const n = desk(t); await n.c.start('go'); n.D.answers = ['no']; assert.deepEqual((await n.c.act([click, click])).results, ['refused']); assert.deepEqual(n.D.did, []);
  const s = desk(t); await s.c.start('go'); s.D.onChar = () => s.D.stopKey(); assert.equal((await s.c.act([type, click])).stopped, 'stopped'); assert.ok(!s.D.did.some((x) => x.startsWith('left')));
});
test('one yes covers the task: later steps run without a question, but what cannot be undone is asked again; a new task asks again', async (t) => {
  const steps = [], { c, D, log } = desk(t, { onStep: (s) => steps.push(s.type) }); await c.start('go'); assert.equal((await c.act(click)).result, 'done'); assert.equal(D.asked.length, 1); assert.equal(D.asked[0].once, true);
  await c.act([click, { type: 'type', text: 'a' }]); await c.act({ type: 'keys', keys: ['ctrl', 's'] }); assert.equal(D.asked.length, 1); assert.deepEqual(steps, ['click', 'click', 'type', 'keys']);
  D.answers = ['no']; assert.equal((await c.act({ ...click, label: 'Delete' })).result, 'refused'); assert.equal(D.asked.length, 2); assert.equal(D.asked[1].once, false); await c.act(click); assert.equal(D.asked.length, 2); assert.match(log(), /approved  this task/);
  c.end('finished'); await c.start('again'); await c.act(click); assert.equal(D.asked.length, 3);
  const r = desk(t); await r.c.start('go'); await r.c.act({ ...click, label: 'Send' }); await r.c.act(click); assert.equal(r.D.asked.length, 2);      // a yes to one risky step is not a yes to the task
});
test('spoken answers: a clear yes, no or stop in three languages; a sentence that only contains one is none; the app and the server agree', () => {
  const says = { yes: ['Ha, davom et.', 'Tasdiqlayman', 'Ha', 'SHERZ, ha, davom et', 'Xo‘p, bajar', 'Да, продолжай', 'Yes, go ahead.', 'Do it', 'Ҳа'], no: ['Yo‘q', 'Bekor qil', 'Нет', 'Да нет', 'No'], stop: ['To‘xta!', 'Стоп', 'SHERZ stop', 'ha to‘xta'], null: ['Davom etma', 'Ha, lekin avval nomini o‘zgartir', 'Bu nima degani?', 'et', 'please', '', 'yes I told him yesterday that it was okay to go'] };
  for (const [want, list] of Object.entries(says)) for (const x of list) { assert.equal(String(spokenAnswer(x)), want, x); assert.equal(String(heardByServer(x)), want, x); }
  const words = (f) => read(f).match(/'(ha xa haa|et eting|yoq kerakmas|toxta toxtat)[^']*'/g).sort(); assert.deepEqual(words('lib/controlStep.js'), words('apps/desktop/src/control.cjs'));
  assert.ok(isEchoOf('ok', 'OK tugmasini bosaman. Shu vazifani oxirigacha bajaraymi?')); assert.ok(!isEchoOf('ha, davom et', 'Shu vazifani oxirigacha bajaraymi?'));
});
test('a list ends when the picture is no longer true: something new opened, or the window moved', async (t) => {
  const a = desk(t); a.D.wins[3] = { title: 'Save as', cls: '#32770', exe: 'C:\\w\\notepad.exe', pid: 10 }; await a.c.start('go'); a.D.onChar = () => { a.D.front = 3; }; const r = await a.c.act([{ type: 'type', text: 'a' }, click]); assert.equal(r.results[0], 'done'); assert.match(r.results[1], /look again/); assert.ok(!a.D.did.some((x) => x.startsWith('left')));
  const b = desk(t); await b.c.start('go'); b.D.answers = [() => { b.D.wins[1].x += 40; return 'yes'; }]; assert.match((await b.c.act(click)).result, /moved/); assert.ok(!b.D.did.some((x) => x.startsWith('left')));
});
test('a knock on the table does not stop SHERZ, a real hand movement does', async (t) => {
  const a = desk(t); await a.c.start('go'); a.D.onChar = () => { a.D.pos = { x: a.D.pos.x + 2, y: a.D.pos.y }; }; assert.equal((await a.c.act({ type: 'type', text: 'hello there' })).result, 'done');
  const b = desk(t); await b.c.start('go'); b.D.onChar = () => { b.D.pos = { x: b.D.pos.x + 9, y: b.D.pos.y }; }; assert.equal((await b.c.act({ type: 'type', text: 'hello there' })).stopped, 'hand');
});
test('the next picture waits until the window has finished changing; aiming uses the real pixels', async (t) => {
  let n = 0; const sig = (v) => Buffer.alloc(400, v), frames = [1, 90, 180, 250, 250, 250], grab = async (w) => ({ jpeg: Buffer.from('p' + n), sig: sig(frames[Math.min(n++, 5)]), zoom: (x, y) => ({ jpeg: Buffer.from('z'), box: { x, y, width: 1, height: 1 } }), x: w.x, y: w.y, width: w.width, height: w.height });
  const { c } = desk(t, { grab }); await c.start('go'); const r = await c.act(click); assert.equal(String(r.jpeg), 'p4'); assert.equal(c.zoom(10, 20).box.x, 10); for (const [x, y] of [[-1, 5], [NaN, 5], [5, 1001]]) assert.equal(c.zoom(x, y).ok, false); c.end('finished'); assert.equal(c.zoom(1, 1).ok, false);
});
test('chat: the goal is taken out of the reply and never shown, in any chunking', () => {
  const text = '[[CONTROL Open the File menu and type "Salom"]] Mayli, boshlayman.'; assert.equal(controlGoal(text), 'Open the File menu and type "Salom"'); assert.equal(withoutControl(text), 'Mayli, boshlayman.'); assert.equal(controlGoal('hello [x]'), null); assert.ok(startPhrase('hi', 'uz'));
  for (const n of [1, 2, 7, 200]) { let out = ''; const { push, end } = lookGate((d) => { out += d; }, true); for (let i = 0; i < text.length; i += n) push(text.slice(i, i + n)); end(); assert.equal(out, 'Mayli, boshlayman.', 'n=' + n); }
});
test('wiring: the page cannot approve; only the panel window can; the native file is the one built from the source here', () => {
  const pre = read('apps/desktop/src/preload.cjs'), main = read('apps/desktop/src/main.cjs'); assert.doesNotMatch(pre, /panel:|win-input/); assert.match(main, /if \(!panel \|\| e\.sender !== panel\.webContents\) return;/); assert.match(main, /setContentProtection\(true\)/); assert.match(main, /'Control\+Alt\+S'/);
  const bin = fs.readFileSync(new URL('../apps/desktop/native/win-input.node', import.meta.url)); assert.equal(bin.subarray(0, 2).toString(), 'MZ'); assert.ok(bin.length < 60000);
  assert.match(main, /if \(!orb \|\| orb\.isDestroyed\(\) \|\| e\.sender !== orb\.webContents\) return;/); assert.doesNotMatch(pre, /orb:do/); assert.match(main, /&& !v\.focus && !\(win\.isVisible\(\) && win\.isFocused\(\)\)/);      // the page cannot press the orb's buttons either
});
