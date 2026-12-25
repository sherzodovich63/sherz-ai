import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { azureConfig, azureRequest, speechLang } from '../lib/azureTts.js';
import { makeSynth, elevenLang, elevenFetch } from '../lib/voice/tts.js';

const quiet = { warn() {}, log() {} };
const AZ = { AZURE_SPEECH_KEY: 'az', AZURE_SPEECH_REGION: 'West Europe' };
const drain = async (it) => { const out = []; for await (const c of it) out.push(c.buf); return Buffer.concat(out); };
const body = (...parts) => ({ async *[Symbol.asyncIterator]() { for (const p of parts) yield Buffer.from(p); } });

test('Azure is off without a key and region; the region is accepted the way the portal shows it', () => {
  assert.equal(azureConfig({}), null);
  assert.equal(azureConfig({ AZURE_SPEECH_KEY: 'k' }), null);
  assert.equal(azureConfig({ AZURE_SPEECH_KEY: 'k', AZURE_SPEECH_REGION: 'evil.example/x' }), null);
  assert.equal(azureConfig(AZ).baseUrl, 'https://westeurope.tts.speech.microsoft.com');
});

test('each sentence gets a voice that can speak its language', () => {
  for (const t of ['Salom!', "Zo'r!", 'To‘g‘ri.', 'Hammasi yaxshi.', 'Салом, қандай?']) assert.equal(speechLang(t), 'uz', t);
  for (const t of ['Привет!', 'Хорошо, давай.']) assert.equal(speechLang(t), 'ru', t);
  for (const t of ['Hello.', "It's five o'clock.", "O'Brien called.", 'Bugün hava çok güzel.', 'Bonjour, ça va?', 'Привіт, як справи?', 'OK.']) assert.equal(speechLang(t), 'other', t);
});

test('the text is escaped, and Cyrillic Uzbek is handed over in Latin', () => {
  const cfg = azureConfig(AZ);
  assert.match(azureRequest('Tom & Jerry <b>', cfg).ssml, /Tom &amp; Jerry &lt;b&gt;/);
  const uz = azureRequest('Салом, қандай?', cfg);
  assert.match(uz.ssml, /xml:lang="uz-UZ"><voice name="uz-UZ-MadinaNeural">Salom, qanday\?</);
});

test('voice mode: ElevenLabs fails → Azure; Azure fails too → OpenAI; a cloned voice has the same backup', async () => {
  let azureOk = true; const calls = [];
  const fetchImpl = async (url) => {
    const who = url.includes('elevenlabs') ? 'el' : url.includes('microsoft') ? 'az' : 'oai'; calls.push(who);
    if (who === 'el') return { ok: false, status: 402, body: null };
    if (who === 'az') return azureOk ? { ok: true, status: 200, body: body([1, 2, 3], [4]) } : { ok: false, status: 429, statusText: 'busy', text: async () => '' };
    return { ok: true, status: 200, body: body([9, 9]) };
  };
  const env = { ...AZ, VOICE_TTS: 'elevenlabs', ELEVENLABS_API_KEY: 'k', ELEVENLABS_VOICE_ID: 'v', OPENAI_API_KEY: 'sk' };
  const make = (more = {}) => makeSynth({ env, token: 't', fetchImpl, log: quiet, ...more });
  assert.deepEqual([...await drain(make()({ text: 'Salom.' }))], [1, 2, 3, 4]); assert.deepEqual(calls, ['el', 'az']);
  calls.length = 0; await drain(make({ voiceId: 'clone' })({ text: 'Salom.' })); assert.deepEqual(calls, ['el', 'az']);
  calls.length = 0; azureOk = false;
  assert.deepEqual([...await drain(make()({ text: 'Salom.' }))], [9, 9]); assert.deepEqual(calls, ['el', 'az', 'oai']);
});

test('/api/tts: v4 is asked without the refused setting, older models keep it, and Azure speaks when ElevenLabs fails', async () => {
  const seen = []; let elMode = 200, azMode = 200;
  const srv = http.createServer((req, res) => {
    let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => {
      seen.push({ url: req.url, body: b, headers: req.headers });
      if (req.url.startsWith('/v1/text-to-speech/')) {
        const { model_id: model } = JSON.parse(b);
        if (/^eleven_v[34]/.test(model) && req.url.includes('optimize_streaming_latency')) { res.writeHead(400); return res.end('{"detail":{"code":"unsupported_model"}}'); }   // what the real service does
        res.writeHead(elMode); return res.end('EL');
      }
      if (req.url === '/cognitiveservices/v1') { res.writeHead(azMode, { 'Content-Type': 'audio/mpeg' }); return res.end('AZ'); }
      if (req.url === '/v1/audio/speech') { res.writeHead(200, { 'Content-Type': 'audio/mpeg' }); return res.end('OA'); }
      res.writeHead(404); res.end();
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${srv.address().port}`;
  const before = { ...process.env }, log = console.log, warn = console.warn; console.log = () => {}; console.warn = () => {};
  Object.assign(process.env, { ELEVENLABS_API_KEY: 'k', ELEVENLABS_MODEL: 'eleven_v4_turbo', OPENAI_API_KEY: 'sk', ELEVENLABS_BASE_URL: base, OPENAI_BASE_URL: base, ...AZ, AZURE_SPEECH_BASE_URL: base });
  delete process.env.TTS_FORCE_BACKUP;
  try {
    const tts = await import('../services/tts.js?azure=' + Date.now());
    assert.equal((await tts.getTTSBuffer('Salom.')).provider, 'elevenlabs');
    assert.deepEqual(Object.keys(JSON.parse(seen.at(-1).body).voice_settings).sort(), ['similarity_boost', 'stability']); assert.equal(JSON.parse(seen.at(-1).body).language_code, 'uz');
    await tts.getTTSBuffer('Hello.', { model: 'eleven_flash_v2_5' });
    assert.match(seen.at(-1).url, /optimize_streaming_latency=3/); assert.equal(JSON.parse(seen.at(-1).body).voice_settings.use_speaker_boost, true); assert.ok(!('language_code' in JSON.parse(seen.at(-1).body)));
    elMode = 402;
    const web = http.createServer((q, s) => { tts.streamTTS('Salom, dunyo.', s).catch(() => { s.statusCode = 500; s.end(); }); });
    await new Promise((r) => web.listen(0, '127.0.0.1', r));
    const r = await fetch(`http://127.0.0.1:${web.address().port}/`);
    assert.equal(r.headers.get('x-tts-provider'), 'azure'); assert.equal(await r.text(), 'AZ'); web.close();
    assert.equal(seen.at(-1).headers['ocp-apim-subscription-key'], 'az'); assert.match(seen.at(-1).body, /uz-UZ-MadinaNeural/);
    azMode = 401;
    assert.equal(String((await tts.getTTSBuffer('Yana.')).buffer), 'OA');
    azMode = 200; elMode = 200; tts.resetTTSBreaker(); process.env.TTS_FORCE_BACKUP = '1';
    const n = seen.length; assert.equal((await tts.getTTSBuffer('Sinov.')).provider, 'azure'); assert.equal(seen.length, n + 1, 'ElevenLabs was not asked');
  } finally {
    console.log = log; console.warn = warn; srv.close();
    for (const k of Object.keys(process.env)) if (!(k in before)) delete process.env[k];
    Object.assign(process.env, before);
  }
});

test('ElevenLabs is told the language: Uzbek, Russian, English; a short sentence keeps the one before; others are left to the model', () => {
  for (const [text, want, before] of [['Salom, qandaysiz?', 'uz'], ['Bo‘ldi.', 'uz'], ['Салом, қандай?', 'uz'], ['Привет, как дела?', 'ru'], ['Yes, I can help you with that.', 'en'], ['Merhaba, nasılsın?', '', 'uz'], ['Bonjour, ça va?', '', 'uz'], ['Hmm.', 'uz', 'uz'], ['Hmm.', '']]) assert.equal(elevenLang(text, before), want, text);
});

test('live voice: the same model as the chat, with the language; a model the normal address refuses goes to Text to Dialogue and stays there', async () => {
  const seen = []; let refuse = false;
  const fetchImpl = async (url, o) => { seen.push({ url, body: JSON.parse(o.body) }); if (refuse && url.includes('/text-to-speech/')) return { ok: false, status: 400, text: async () => '{"detail":{"code":"unsupported_model"}}' }; return { ok: true, status: 200, body: body([1, 2]), arrayBuffer: async () => new ArrayBuffer(2) }; };
  const env = { VOICE_TTS: 'elevenlabs', ELEVENLABS_API_KEY: 'k', ELEVENLABS_VOICE_ID: 'v', ELEVENLABS_MODEL: 'eleven_v4_turbo' }, synth = makeSynth({ env, token: 't', fetchImpl, log: quiet });
  await drain(synth({ text: 'Salom, qandaysiz?' })); assert.deepEqual([seen[0].body.model_id, seen[0].body.language_code], ['eleven_v4_turbo', 'uz']);
  const ask = () => elevenFetch({ apiKey: 'k', voiceId: 'v', model: 'eleven_v4_test', text: 'Salom', lang: 'uz', format: 'pcm_24000', fetchImpl, log: quiet }); refuse = true; seen.length = 0;
  assert.equal((await ask()).ok, true); assert.equal((await ask()).ok, true); assert.deepEqual(seen.map((x) => /dialogue/.test(x.url)), [false, true, true]); assert.deepEqual(seen[1].body, { inputs: [{ text: 'Salom', voice_id: 'v' }], model_id: 'eleven_v4_test', language_code: 'uz' });
  seen.length = 0; await drain(makeSynth({ env: { PORT: '1' }, token: 't', fetchImpl, log: quiet })({ text: 'Привет, как дела?' })); assert.equal(seen[0].body.lang, 'ru');
});

test('one sound everywhere: the person\'s own voice in live talk uses the chat model and settings; the chosen language is sent for every sentence', async () => {
  const seen = [], fetchImpl = async (url, o) => { seen.push({ url, ...JSON.parse(o.body) }); return { ok: true, status: 200, body: body([1, 2]), arrayBuffer: async () => new ArrayBuffer(2) }; };
  const env = { ELEVENLABS_API_KEY: 'k', ELEVENLABS_MODEL: 'eleven_v4_turbo' }, say = async (more, text) => { seen.length = 0; await drain(makeSynth({ env, token: 't', fetchImpl, log: quiet, ...more })({ text })); return seen[0]; };
  const own = await say({ voiceId: 'mine', lang: 'uz' }, 'OK.'); assert.deepEqual([own.model_id, own.language_code, own.voice_settings], ['eleven_v4_turbo', 'uz', { stability: 0.85, similarity_boost: 0.82 }]);
  assert.equal((await say({ voiceId: 'mine' }, 'Salom, qandaysiz?')).language_code, 'uz'); env.VOICE_CLONE_MODEL = 'eleven_v3'; assert.equal((await say({ voiceId: 'mine' }, 'Salom.')).model_id, 'eleven_v3');
  assert.equal((await say({ lang: 'uz' }, 'Hmm.')).lang, 'uz');                             // through /api/tts too
  for (const [text, lock, want] of [['Kompyuter', 'uz', 'uz'], ['Yes, OK.', 'uz', 'uz'], ['Tushundim.', 'ru', 'uz'], ['Хорошо, сейчас посмотрю.', 'uz', 'ru'], ['This is how you say it in English today.', 'uz', 'en'], ['Да.', 'ru', 'ru']]) assert.equal(elevenLang(text, '', lock), want, text);
});
