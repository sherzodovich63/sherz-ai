import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { LOOK, lookGate, lookPrompt, asksToLook, pointsAtSomething, screenMode, lookPhrase } from '../lib/screenAsk.js';
import { createEngine } from '../lib/voice/engines/index.js';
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
  return { e, sent, calls, spoken, say: (x) => hear.onCommit(x), start: () => e.start() };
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
  await v.start(); v.say('Ekranimga qara'); await until(() => v.sent.some((m) => m.type === 'look')); v.e.screen(null);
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
