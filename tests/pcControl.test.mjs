import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { cleanStep, cleanHistory, nextStep, controlRoute, takeStep, CONTROL_SYSTEM } from '../lib/controlStep.js';
import { lookGate, controlGoal, withoutControl, startPhrase } from '../lib/screenAsk.js';
import { isScreenPicture } from '../lib/chatImage.js';
const req = createRequire(import.meta.url), { createControl, cleanAction, offLimits } = req('../apps/desktop/src/control.cjs');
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
  const r = await c.act(click); assert.equal(r.result, 'done'); assert.deepEqual(before, []); assert.deepEqual(D.did, ['left1@500,300']); assert.deepEqual(D.marks.find(Boolean), { x: 500, y: 300 });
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
  for (const x of [{ ...click, label: 'Send' }, { ...click, label: 'Delete file' }, { ...click, label: 'Yuborish' }, { ...click, label: 'O‘chirish' }, { ...click, label: 'Отправить' }, { ...click, say: 'Buy now' }, { type: 'keys', keys: ['enter'] }, { type: 'keys', keys: ['ctrl', 'w'] }, { type: 'type', text: 'hi\n' }, { ...click, risky: true }]) assert.equal(cleanAction(x).risky, true, JSON.stringify(x));
  for (const x of [click, { type: 'type', text: 'Salom' }, { type: 'keys', keys: ['ctrl', 'c'] }]) assert.equal(cleanAction(x).risky, false, JSON.stringify(x));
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
  assert.equal((await nextStep({ goal: 'g', history: '[]', image: 'data:x', lang: 'uz', openai })).type, 'done'); assert.equal(n, 2); assert.match(seen.messages[1].content[0].text, /Uzbek/);
  const image = ['data:x']; Object.defineProperty(image, 'meta', { value: { kind: 'screen' } }); const lines = [], call = async (r, halted = false) => { const res = { code: 200, status(c) { this.code = c; return this; }, json(o) { this.out = o; return this; } }; await controlRoute({ openai, isScreenPicture, isHalted: () => halted, isProd: true, log: { log: (x) => lines.push(x), warn() {} } })(r, res); return res; };
  assert.equal((await call({ body: { image, goal: 'g' } })).code, 401); assert.equal((await call({ user: { id: 'a' }, body: { goal: 'g' } })).code, 400); assert.equal((await call({ user: { id: 'a' }, body: { image, goal: 'g' } }, true)).code, 503);
  assert.equal((await call({ user: { id: 'a' }, body: { image, goal: 'my goal' } })).out.action.type, 'done'); assert.ok(!lines.join().includes('my goal'));
  for (let i = 0; i < 3; i++) assert.equal(takeStep('z', 3, 1000), true); assert.equal(takeStep('z', 3, 1000), false); assert.equal(takeStep('z', 3, 1000 + 3600e3), true);
});
test('chat: the goal is taken out of the reply and never shown, in any chunking', () => {
  const text = '[[CONTROL Open the File menu and type "Salom"]] Mayli, boshlayman.'; assert.equal(controlGoal(text), 'Open the File menu and type "Salom"'); assert.equal(withoutControl(text), 'Mayli, boshlayman.'); assert.equal(controlGoal('hello [x]'), null); assert.ok(startPhrase('hi', 'uz'));
  for (const n of [1, 2, 7, 200]) { let out = ''; const { push, end } = lookGate((d) => { out += d; }, true); for (let i = 0; i < text.length; i += n) push(text.slice(i, i + n)); end(); assert.equal(out, 'Mayli, boshlayman.', 'n=' + n); }
});
test('wiring: the page cannot approve; only the panel window can; the native file is the one built from the source here', () => {
  const pre = read('apps/desktop/src/preload.cjs'), main = read('apps/desktop/src/main.cjs'); assert.doesNotMatch(pre, /panel:|win-input/); assert.match(main, /if \(!panel \|\| e\.sender !== panel\.webContents\) return;/); assert.match(main, /setContentProtection\(true\)/); assert.match(main, /'Control\+Alt\+S'/);
  const bin = fs.readFileSync(new URL('../apps/desktop/native/win-input.node', import.meta.url)); assert.equal(bin.subarray(0, 2).toString(), 'MZ'); assert.ok(bin.length < 60000);
});
