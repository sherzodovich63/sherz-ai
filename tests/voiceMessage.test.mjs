import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { transcribe } from '../lib/stt.js';
import { sttRouter } from '../routes/stt.js';
const read = (p) => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const quiet = { warn() {}, log() {}, error() {} };
const reply = (status, body) => ({ ok: status < 400, status, statusText: 'x', json: async () => body });
const audio = { buffer: Buffer.from('abc'), mime: 'audio/webm', filename: 'v.webm', log: quiet };
const langs = { language: 'uz', secondary: ['ru', 'en'] };

test('the microphone button records voice messages and nothing connects it to live voice', () => {
  const html = read('public/index.html'), vm = read('public/voice-mode.js'), msg = read('public/voice-message.js');
  assert.match(html, /id="pillMic"/); assert.match(html, /<script src="\/voice-message\.js" defer>/);
  assert.doesNotMatch(html, /pm\.addEventListener\('click', \(\)=> heroMicBtn\.click\(\)\)/);
  assert.doesNotMatch(vm, /pillMic/); assert.doesNotMatch(msg, /SherzVoice\.(open|toggle)/);
});
test('while a voice message is recorded the wake word is on hold', () => {
  const w = read('public/wake-word.js'), msg = read('public/voice-message.js');
  assert.match(w, /if \(W\.state !== 'armed' \|\| W\.hold\) return;/); assert.match(msg, /SherzWake\.hold\(true\)/); assert.match(msg, /SherzWake\.hold\(false\)/);
});
test('voice message: Scribe v3 is told the expected languages; Russian is not rewritten in Latin letters', async () => {
  let form; const fetchImpl = async (_u, o) => { form = o.body; return reply(200, { text: 'Привет, как дела?', language_code: 'uzb' }); };
  const out = await transcribe({ ...audio, provider: 'elevenlabs', langs, env: { ELEVENLABS_API_KEY: 'e' }, fetchImpl });
  assert.equal(form.get('model_id'), 'scribe_v3'); assert.equal(form.get('language_code'), 'uz'); assert.deepEqual(form.getAll('secondary_language_codes'), ['ru', 'en']);
  assert.equal(out.text, 'Привет, как дела?');
  const uz = await transcribe({ ...audio, provider: 'elevenlabs', langs, env: { ELEVENLABS_API_KEY: 'e' }, fetchImpl: async () => reply(200, { text: 'Салом, қандайсиз', language_code: 'uzb' }) });
  assert.equal(uz.text, 'Salom, qandaysiz');
});
test('voice message: if the language list is refused, the same engine is asked again without it', async () => {
  const seen = []; const fetchImpl = async (_u, o) => { seen.push(o.body.has('secondary_language_codes')); return seen.length === 1 ? reply(422, { detail: { message: 'bad field' } }) : reply(200, { text: 'salom', language_code: 'uzb' }); };
  const out = await transcribe({ ...audio, provider: 'elevenlabs', langs, env: { ELEVENLABS_API_KEY: 'e' }, fetchImpl });
  assert.equal(out.text, 'salom'); assert.deepEqual(seen, [true, false]);
});
test('the retired scribe_v1 is never asked for, even when an old setting still names it', async () => {
  let form; const fetchImpl = async (_u, o) => { form = o.body; return reply(200, { text: 'hi', language_code: 'eng' }); };
  await transcribe({ ...audio, provider: 'elevenlabs', env: { ELEVENLABS_API_KEY: 'e', ELEVENLABS_STT_MODEL: 'scribe_v1' }, fetchImpl });
  assert.equal(form.get('model_id'), 'scribe_v3');
});
test('route: kind=voice uses ElevenLabs first and OpenAI as the backup; everything else keeps its old engine', async () => {
  const run = async (body, fetchImpl) => {
    const r = sttRouter({ upload: { single: () => (_q, _s, n) => n() }, log: quiet, env: { ELEVENLABS_API_KEY: 'e', OPENAI_API_KEY: 'o' }, fetchImpl });
    const res = { code: 200, status(c) { this.code = c; return this; }, json(o) { this.out = o; return this; } };
    await r.stack.find((l) => l.route?.path === '/').route.stack.at(-1).handle({ body, file: { buffer: Buffer.from('a'), mimetype: 'audio/webm' } }, res); return res;
  };
  const both = async (u) => reply(200, /elevenlabs/.test(u) ? { text: 'a', language_code: 'uzb' } : { text: 'b', language: 'english' });
  assert.equal((await run({ kind: 'voice' }, both)).out.provider, 'elevenlabs'); assert.equal((await run({}, both)).out.provider, 'openai');
  const down = async (u) => /elevenlabs/.test(u) ? reply(500, {}) : reply(200, { text: 'b', language: 'english' });
  assert.equal((await run({ kind: 'voice' }, down)).out.text, 'b');
});
