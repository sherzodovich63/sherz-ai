import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { LOOK, lookGate, lookPrompt, asksToLook, pointsAtSomething, screenMode, lookPhrase, clearlyScreen } from '../lib/screenAsk.js';
import { createEngine } from '../lib/voice/engines/index.js';
import { withLanguage, languageLocked, langLocked } from '../lib/locale.js';
import { listenLanguages } from '../lib/voice/scribeRealtime.js';
import { askedToSwitch, createReplyGuard } from '../lib/voice/text.js';
const { createScreen } = createRequire(import.meta.url)('../apps/desktop/src/screen.cjs');
const until = async (fn, ms = 4000) => { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return; await new Promise((r) => setTimeout(r, 10)); } assert.fail('waited too long'); };

test('the look mark is never shown, however the reply is cut into pieces; normal text with brackets arrives complete', () => {
  const run = (text, n) => { let out = ''; const g = lookGate((d) => { out += d; }, true); for (let i = 0; i < text.length; i += n) g.push(text.slice(i, i + n)); g.end(); return out; };
  for (const n of [1, 2, 3, 5, 50]) {
    assert.equal(run(LOOK, n), ''); assert.equal(run('Hozir. ' + LOOK, n), 'Hozir. ');
    for (const x of ['Salom!', 'See [1] and [[2]] here', 'a [[LO', '[x](https://a.b)', 'arr[[0]]']) assert.equal(run(x, n), x);
  }
  assert.ok(asksToLook(' ' + LOOK + '\n')); assert.ok(!asksToLook('LOOK here'));
});
test('the model is told it can see the screen only when it can; after a "no" it is told not to press', () => {
  assert.equal(lookPrompt(null), ''); assert.match(lookPrompt('can'), /Never say that you cannot see/); assert.ok(!lookPrompt('declined').includes(LOOK));
  assert.equal(screenMode({}), null); assert.equal(screenMode({ canSeeScreen: true }), 'can'); assert.equal(screenMode({ canSeeScreen: 'true', screenDeclined: 'true' }), 'declined');
  for (const x of ['bu xato nimani anglatadi?', 'что это значит?', 'what is this?']) assert.ok(pointsAtSomething(x), x);
  for (const x of ['who won the world cup?', 'Buxoro qayerda?', 'этика это']) assert.ok(x === 'этика это' || !pointsAtSomething(x), x);
  assert.match(lookPhrase('посмотри', 'uz'), /посмотрю/); assert.match(lookPhrase('qara', 'uz'), /ko‘raman/);
});

function voice(t, runTurn, session = {}) {
  const sent = [], calls = []; let hear;
  const s = { id: 's', userId: 'u', turns: 0, lang: 'uz', screen: true, log: { info() {}, warn() {} }, send: (o) => sent.push(o), sendAudio() {}, touch() {}, noteTurn() { s.turns++; }, close() {}, ...session };
  const spoken = [];
  const e = createEngine('pipeline', { session: s, deps: { env: { VOICE_TURN_GRACE_MS: '5', VOICE_SMART_ENDPOINT: '0', VOICE_FILLER: '0', ELEVENLABS_API_KEY: 'k' }, connectStt: (o) => { hear = o; return { send() {}, close() {} }; }, makeSynth: () => async function* (x) { spoken.push(typeof x === 'string' ? x : x.text); yield { kind: 1, buf: Buffer.from('a') }; }, runTurn: async (a) => { calls.push(a); return runTurn(a); } } });
  t.after(() => e.close());
  return { e, sent, calls, spoken, stt: () => hear, say: (x) => hear.onCommit(x), start: () => e.start() };
}
test('live voice: SHERZ asks to look, talk in the room does not disturb it, and the same question is answered with the picture', async (t) => {
  const v = voice(t, async (a) => (a.image ? { said: 'Bu xato ruxsat yo‘qligini bildiradi.', conversationId: 'c' } : { said: '', look: true, conversationId: 'c' }));
  await v.start(); v.say('Bu nima degani?'); await until(() => v.sent.some((m) => m.type === 'look'));
  assert.equal(v.calls[0].screen, 'can'); v.say('televizor ovozi'); await new Promise((r) => setTimeout(r, 60)); assert.equal(v.calls.length, 1);
  assert.equal(v.e.screen(['data:image/jpeg;base64,AAAA']), true); await until(() => v.sent.some((m) => m.type === 'reply_done' && m.text));
  assert.equal(v.calls[1].text, 'Bu nima degani?'); assert.equal(v.calls[1].screen, null); assert.ok(v.calls[1].image);
  assert.equal(v.sent.filter((m) => m.type === 'transcript').length, 1); assert.ok(v.sent.some((m) => m.type === 'again')); assert.equal(v.e.screen(['x']), false);
});
test('live voice: no window chosen → answered without it, and SHERZ cannot ask again for the same question', async (t) => {
  const v = voice(t, async (a) => (a.screen === 'declined' ? { said: 'Mayli.', conversationId: 'c' } : { said: '', look: true }));
  await v.start(); v.say('Bunga qara'); await until(() => v.sent.some((m) => m.type === 'look')); v.e.screen(null);
  await until(() => v.sent.some((m) => m.type === 'reply_done' && m.text === 'Mayli.')); assert.equal(v.calls.length, 2);
});
test('live voice on a phone or website: SHERZ is not offered a screen', async (t) => {
  const v = voice(t, async () => ({ said: 'Salom.', conversationId: 'c' }), { screen: false }); await v.start(); v.say('Salom'); await until(() => v.calls.length); assert.equal(v.calls[0].screen, null);
});

test('"for 10 minutes": the same window is not asked for again, until it is stopped, closed or turns private', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kp-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const pic = (n) => ({ isEmpty: () => false, toDataURL: () => 'd', toJPEG: () => Buffer.from(n) }); let list = [{ id: 'window:1:0', name: 'Report' }, { id: 'screen:0:0', name: 'S' }], opened = 0, keep = true, want = 'window:1:0';
  const s = createScreen({ dir, getSources: async (o) => list.filter((x) => o.types.includes(x.id.split(':')[0])).map((x) => ({ ...x, thumbnail: pic(x.name) })), openPicker: async () => { opened++; return { id: want, keep }; } });
  assert.equal((await s.look()).ok, true); assert.equal((await s.look()).ok, true); assert.equal(opened, 1); assert.equal(s.again().name, 'Report');
  s.forget(); keep = false; await s.look(); await s.look(); assert.equal(opened, 3); assert.equal(s.again(), null);
  keep = true; await s.look(); list = [{ id: 'window:1:0', name: 'My Bank' }, { id: 'window:2:0', name: 'B' }]; want = 'window:2:0'; assert.equal((await s.look()).jpeg.toString(), 'B'); assert.equal(opened, 5);      // turned private → asked again
  s.forget(); list = [{ id: 'screen:0:0', name: 'S' }]; want = 'screen:0:0'; await s.look(); list.push({ id: 'window:3:0', name: 'Bitwarden' }); assert.equal((await s.look()).ok, false);                       // the whole screen, but a private window is open now
});
test('live voice: "ekranimga qara" looks at once, without asking the model first; a private window is explained', async (t) => {
  const v = voice(t, async (a) => ({ said: a.screen === 'private' ? 'Bu oyna maxfiy.' : 'Ko‘ryapman.', conversationId: 'c' })); await v.start(); v.say('Ekranimga qara'); await until(() => v.sent.some((m) => m.type === 'look' && m.text === 'Ekranimga qara')); assert.equal(v.calls.length, 0);
  v.e.screen(null, true); await until(() => v.sent.some((m) => m.text === 'Bu oyna maxfiy.' && m.type === 'reply_done')); assert.equal(v.calls.length, 1); assert.match(lookPrompt('private'), /Do not guess/); assert.equal(screenMode({ screenDeclined: 'private' }), 'private'); assert.ok(!clearlyScreen('bugun nima qilamiz?'));
});
test('live voice while SHERZ works: it asks aloud, "ha, davom et" goes to the app and not to the brain, other talk is answered normally', async (t) => {
  const v = voice(t, async () => ({ said: 'Javob.', conversationId: 'c' }), { control: true }); await v.start(); const answers = () => v.sent.filter((m) => m.type === 'answer').map((m) => m.text);
  v.e.control('ask', 'OK tugmasini bosaman. Shu vazifani oxirigacha bajaraymi?'); await until(() => v.spoken.length); assert.ok(v.sent.some((m) => m.type === 'say')); assert.equal(v.calls.length, 0);
  v.say('ok'); assert.deepEqual(answers(), []);                                           // its own question, heard back
  v.say('Ha, davom et'); assert.deepEqual(answers(), ['Ha, davom et']); v.e.control('run'); v.say('To‘xta!'); assert.deepEqual(answers(), ['Ha, davom et', 'To‘xta!']); assert.equal(v.calls.length, 0);
  v.e.control('off'); await new Promise((r) => setTimeout(r, 450)); v.e.playbackIdle(); await new Promise((r) => setTimeout(r, 450)); v.say('Ha, davom et'); await until(() => v.calls.length); assert.equal(v.calls[0].text, 'Ha, davom et');
});
test('a language chosen in the settings: prompt, listening, spoken phrases and the reply guard all stay in it; "Auto" keeps following the person', () => {
  assert.equal(langLocked({ lang: 'uz', langLock: 'true' }), true); assert.equal(langLocked({ lang: 'uz' }), false); assert.equal(langLocked({ lang: 'xx', langLock: true }), false);
  assert.match(withLanguage('P', 'uz', true), /Reply ONLY in Uzbek/); assert.doesNotMatch(withLanguage('P', 'uz', true), /LATEST message/); assert.match(withLanguage('P', 'uz'), /LATEST message/); assert.equal(languageLocked('xx'), '');
  assert.deepEqual(listenLanguages({}, 'uz', true), { language: 'uz', secondary: [] }); assert.deepEqual(listenLanguages({}, 'en', true), { language: 'en', secondary: [] }); assert.equal(listenLanguages({}, 'uz').secondary.length, 2);
  assert.match(lookPhrase('посмотри', 'uz', true), /ko‘raman/);
  const g = createReplyGuard({ userText: 'Посмотри на мой экран пожалуйста сейчас', lang: 'uz', lock: true }); assert.equal(g.expected, 'uz'); assert.equal(g.check('Сейчас посмотрю, что у вас на экране.').ok, false); assert.equal(g.check('Hozir ekraningizga qarayman.').ok, true);
  assert.equal(createReplyGuard({ userText: 'Buni ruscha ayt: salom', lang: 'uz', lock: true }).expected, null);
  for (const [t, want] of [['Ruscha gapir', 'ru'], ['answer in English please', 'en'], ['Говори по-узбекски', 'uz'], ['Endi o‘zbekcha gaplashaylik', 'uz'], ['Govori po-russki', 'ru'], ['Ruscha gapirma', null], ['не говори по-русски', null], ['Translate this to English', null], ['Men rus tilini o‘rganyapman', null], ['I speak English and Russian', null]]) assert.equal(askedToSwitch(t), want, t);
});
test('the chosen language reaches the AI on every way a message can take', () => {
  const srv = fs.readFileSync(new URL('../server.js', import.meta.url), 'utf8'), calls = srv.split('runBrainFlow(userId, clean').slice(1).map((x) => x.slice(0, 520)); assert.ok(calls.length >= 4); for (const c of calls) assert.match(c, /langLock/);
  assert.match(srv, /docRequest, lang, langLock \}\)/); assert.match(fs.readFileSync(new URL('../brain/brain.js', import.meta.url), 'utf8'), /voice, langLock \? null : lang\)/);
});
test('live voice, language chosen: "ruscha gapir" switches this conversation and its listening, nothing else does', async (t) => {
  const v = voice(t, async (a) => ({ said: a.lang === 'ru' ? 'Хорошо.' : 'Mayli.', conversationId: 'c' }), { langLock: true, screen: false }); await v.start(); assert.equal(v.stt().language, 'uz'); assert.deepEqual(v.stt().secondary, []);
  v.say('Привет, как дела у тебя'); await until(() => v.calls.length === 1); assert.equal(v.calls[0].lang, 'uz'); assert.equal(v.calls[0].langLock, true); await new Promise((r) => setTimeout(r, 450)); v.e.playbackIdle(); await new Promise((r) => setTimeout(r, 450));
  v.say('Ruscha gapir'); await until(() => v.calls.length === 2); assert.equal(v.calls[1].lang, 'ru'); assert.equal(v.stt().language, 'ru');
});
