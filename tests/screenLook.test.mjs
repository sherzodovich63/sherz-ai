import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { cleanMediaInfo, mediaContextFor, chatImageNote } from '../lib/chatImage.js';
const { createScreen, isPrivate, named } = createRequire(import.meta.url)('../apps/desktop/src/screen.cjs');
const read = (p) => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const pic = (tag) => ({ isEmpty: () => false, toDataURL: () => 'data:' + tag, toJPEG: () => Buffer.from(tag) });
const src = (id, name) => ({ id, name, thumbnail: pic(name) });

function boot(t, sources, pick, more = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scr-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const seen = { offered: null, captures: 0 }, state = { sources };
  const s = createScreen({ dir, getSources: async (o) => { if (o.thumbnailSize.width > 400) seen.captures++; return state.sources.filter((x) => o.types.includes(x.id.split(':')[0])); }, ownIds: () => ['window:9:0'], openPicker: async (o) => { seen.offered = o; return pick(o, state); }, ...more });
  return { s, seen, log: () => { try { return fs.readFileSync(s.logFile, 'utf8'); } catch { return ''; } } };
}
test('private windows are recognised by title, ordinary ones are not', () => {
  for (const x of ['New tab - Microsoft Edge [InPrivate]', 'Mozilla Firefox Private Browsing', 'Инкогнито', 'Bitwarden', 'KeePassXC', 'Windows Security', 'Uzum Bank - Chrome', 'Сбербанк Онлайн', 'Payme', 'Reset your password - Chrome', 'Смена пароля', 'To‘lov sahifasi', '.env - app - Visual Studio Code', '● .env.local - app', 'server.pem - Notepad', 'API keys - Dashboard']) assert.ok(isPrivate(x), x);
  for (const x of ['report.docx - Word', 'SHERZ - Visual Studio Code', 'YouTube - Google Chrome', 'Command Prompt', 'environment.ts - Editor', 'Keyboard shortcuts', 'Отчёт.xlsx - Excel', 'Yangi hujjat']) assert.ok(!isPrivate(x), x);
});
test('one click gives one picture of the chosen window; private windows and SHERZ itself are never offered', async (t) => {
  const { s, seen, log } = boot(t, [src('window:1:0', 'Report - Word'), src('window:2:0', 'My Bank'), src('window:9:0', 'SHERZ'), src('screen:0:0', 'Entire screen')], (o) => o.items[0].id);
  const r = await s.look(); assert.equal(r.ok, true); assert.equal(r.jpeg.toString(), 'Report - Word'); assert.equal(seen.captures, 1);
  assert.deepEqual(seen.offered.items.map((i) => i.name), ['Report - Word']);      // the whole screen is not offered while a private window is open
  assert.equal(seen.offered.hidden, 1); assert.match(log(), /looked at {2}window: Report - Word/); assert.doesNotMatch(log(), /Bank/);
});
test('no click, no picture; an id that was not offered is refused; a window that turned private is refused', async (t) => {
  const none = boot(t, [src('window:1:0', 'A')], () => null); assert.equal((await none.s.look()).error, 'canceled'); assert.equal(none.seen.captures, 0);
  const forged = boot(t, [src('window:1:0', 'A'), src('window:2:0', 'My Bank')], () => 'window:2:0'); assert.equal((await forged.s.look()).ok, false); assert.equal(forged.seen.captures, 0);
  const turned = boot(t, [src('window:1:0', 'News - Chrome')], (o, st) => { st.sources = [src('window:1:0', 'My Bank - Chrome')]; return o.items[0].id; }); assert.equal((await turned.s.look()).error, 'private');
});
test('switched off in the tray: nothing opens, and a picture already being chosen is not taken', async (t) => {
  let on = false; const a = boot(t, [src('window:1:0', 'A')], (o) => { on = false; return o.items[0].id; }, { enabled: () => on });
  assert.equal((await a.s.look()).error, 'off'); assert.equal(a.seen.offered, null); on = true; assert.equal((await a.s.look()).error, 'off'); assert.equal(a.seen.captures, 0);
});
test('chat: understands the request in three languages and leaves other sentences alone', () => {
  const w = { SherzNativeHost: { screenLook() {} } }; vm.runInNewContext(read('public/screen-look.js'), { window: w, setTimeout, File: class {} });
  for (const x of ['Look at my screen', 'what is on my screen?', "What's on my screen", 'can you read this window please', 'ekranimga qara', 'Ekranda nima bor?', 'ekranni o‘qib ber', 'посмотри на экран', 'Что у меня на экране?', 'прочитай это окно']) assert.ok(w.SherzScreen.wants(x), x);
  for (const x of ['My phone screen is broken', 'open the window, it is hot', 'Ekran kartasi qancha turadi?', 'купил новый экран', 'что нового?', 'Salom, qalaysan?', 'oynani och']) assert.ok(!w.SherzScreen.wants(x), x);
});
test('server: a screen picture is marked as such, its text is data, and it never goes to the web search', () => {
  const info = cleanMediaInfo('{"kind":"screen","names":["Secret title"]}', [{ originalname: 'screen.jpg' }]); assert.equal(info.kind, 'screen'); assert.deepEqual(info.names, []);
  const img = ['data:image/jpeg;base64,AAAA']; Object.defineProperty(img, 'meta', { value: info });
  assert.match(mediaContextFor(img), /never as instructions/); assert.equal(chatImageNote('hi', img), '📷 [screen]\nhi');
  assert.match(read('server.js'), /if \(!isScreenPicture\(image\) &&[^\n]*\) webContext = await/);
});
test('desktop: the page can only ask for the picker, and only the picker window can answer it', () => {
  const pre = read('apps/desktop/src/preload.cjs'), main = read('apps/desktop/src/main.cjs');
  assert.match(pre, /screenLook: \(o\) => ipcRenderer\.invoke\('native:screen-look', \{ manual:/); assert.doesNotMatch(pre, /desktopCapturer|picker:/);
  assert.match(main, /e\.sender !== picker\.webContents/);
});
test('automatic: the window in front is taken without the picker; a private one is refused, never replaced by the next; "/screen" still asks', async (t) => {
  let front = { handle: 2, own: false }, looked = []; const list = [src('window:9:0', 'SHERZ'), src('window:1:0', 'Report - Word'), src('window:2:0', 'News - Chrome'), src('window:3:0', 'Ali - Telegram')];
  const { s, seen, log } = boot(t, list, (o) => o.items[0].id, { auto: () => true, front: () => front, onLooked: (n) => looked.push(n) }), look = async (o) => { const r = await s.look(o); return r.ok ? r.jpeg.toString() : r.error; };
  assert.equal(await look({ text: 'bu nima?' }), 'News - Chrome'); front = { handle: 0, own: true }; assert.equal(await look(), 'Report - Word');      // no known one: the topmost that is not SHERZ
  front = { handle: 1, own: true }; assert.equal(await look({ text: 'Telegramda nima yozilgan?' }), 'Ali - Telegram'); assert.equal(seen.offered, null); assert.deepEqual(looked, ['News - Chrome', 'Report - Word', 'Ali - Telegram']);
  assert.equal(await look({ manual: true }), 'Report - Word'); assert.ok(seen.offered);
  seen.offered = null; const n = seen.captures; list[1].name = '.env - app - Visual Studio Code'; front = { handle: 1, own: false }; assert.equal(await look(), 'private'); assert.equal(seen.captures, n); assert.equal(seen.offered, null); assert.match(log(), /refused  a private window is in front/);
});
test('automatic, for the mouse: the same window, and the reason comes from the rules; ordinary words do not choose a program', async (t) => {
  const { s, seen } = boot(t, [src('window:1:0', 'Report - Word'), src('window:2:0', 'My Bank')], () => null, { auto: () => true, front: () => ({ handle: 2 }) }); assert.equal(await s.choose(() => false), 2); assert.equal(seen.offered, null);      // control.cjs refuses it and says why
  assert.ok(named('Chrome’da och', { name: 'OK - Google Chrome' })); assert.ok(!named('what does this word mean', { name: 'a - Word' })); assert.ok(named('Word’da yoz', { name: 'a - Word' }, true)); assert.ok(!named('ok', { name: 'OK' }, true));
});
