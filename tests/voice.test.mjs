import { fileURLToPath } from 'node:url';
// tests/voice.test.mjs — the real-time voice gateway, offline: real WebSocket server + client, fake speech-to-text / brain / voice.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import { KIND, packAudio, unpackAudio, parseJson } from '../lib/voice/protocol.js';
import { createSpeechSplitter, cleanForSpeech } from '../lib/voice/text.js';
import { createTurnTimer, createStats } from '../lib/voice/metrics.js';
import { createSpeaker } from '../lib/voice/speaker.js';
import { connectScribe, scribeUrl } from '../lib/voice/scribeRealtime.js';
import { attachVoiceGateway, originAllowed } from '../lib/voice/gateway.js';
import { elevenStreamTts } from '../lib/voice/tts.js';
import { parseWav, toPcm16k } from '../tools/voice_bench.mjs';
import { runWithTiming, markTiming, timingLine } from '../lib/voice/timing.js';
import { stripWakeWord } from '../lib/voice/text.js';
import fs from 'node:fs';
import vm from 'node:vm';

const wakeMatch = (() => { const sb = { window: {} }; sb.globalThis = sb; vm.runInNewContext(fs.readFileSync(new URL('../public/wake-match.js', import.meta.url), 'utf8'), sb); return sb.window.SherzWakeMatch; })();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const quiet = { info() {}, warn() {}, error() {} };

test('protocol: audio frames round-trip, bad json is rejected', () => {
  const f = packAudio(KIND.ENCODED, 7, Buffer.from('abc'));
  const u = unpackAudio(f);
  assert.equal(u.kind, 1); assert.equal(u.seq, 7); assert.equal(u.payload.toString(), 'abc');
  assert.equal(unpackAudio(Buffer.from([1, 2])), null);
  assert.equal(parseJson('{"type":"x"}').type, 'x');
  assert.equal(parseJson('nope'), null); assert.equal(parseJson('[1]'), null);
});

test('text: the first sentence is released early, decimals stay whole, markdown is not spoken', () => {
  const sp = createSpeechSplitter();
  const out = [];
  for (const d of ['Salom, qan', 'day yordam bera olaman? ', 'Narxi 3.5 ming so‘m ', 'bo‘ladi. Yana', ' bir gap.']) out.push(...sp.push(d));
  out.push(...sp.flush());
  assert.equal(out[0], 'Salom, qanday yordam bera olaman?');
  assert.ok(out.join(' ').includes('3.5 ming'));
  assert.equal(out.join(' ').replace(/\s+/g, ' ').trim(), 'Salom, qanday yordam bera olaman? Narxi 3.5 ming so‘m bo‘ladi. Yana bir gap.');
  assert.equal(cleanForSpeech('LISTEN: **Muhim** [havola](https://x.io) `kod` 😊'), 'Muhim havola kod');
  assert.equal(cleanForSpeech('😊 ...'), '');
  assert.equal(cleanForSpeech('```js\nalert(1)\n```Tayyor'), 'Tayyor');
});

test('text: a long run without full stops is cut so audio can start', () => {
  const sp = createSpeechSplitter();
  const long = 'so‘z '.repeat(80);
  const out = sp.push(long);
  assert.ok(out.length >= 1 && out[0].length <= 185);
});

test('metrics: stage durations and percentiles', () => {
  let t = 1000; const timer = createTurnTimer(() => t);
  timer.touch('lastPartial'); t += 700; timer.mark('commit'); t += 5; timer.mark('turnStart');
  t += 400; timer.mark('firstToken'); timer.mark('firstSentence'); t += 250; timer.mark('ttsFirstByte'); t += 20; timer.mark('firstAudio');
  const s = timer.summary();
  assert.equal(s.endpointMs, 700); assert.equal(s.brainFirstTokenMs, 400); assert.equal(s.ttsFirstByteMs, 250); assert.equal(s.afterCommitMs, 675);
  const st = createStats(); for (const x of [100, 200, 300, 400, 500]) st.add({ afterCommitMs: x });
  assert.equal(st.snapshot().afterCommitMs.p50, 300);
});

test('speaker: sentences leave in order even when a later one is synthesised first; cancel stops everything', async () => {
  const got = [];
  const synth = async function* ({ text }) { await sleep(text === 'one' ? 40 : 1); yield { kind: 1, buf: Buffer.from(text) }; };
  const sp = createSpeaker({ synth, onAudio: (seq, c) => got.push([seq, c.buf.toString()]), concurrency: 3 });
  sp.say('one'); sp.say('two'); sp.say('three'); await sp.end();
  assert.deepEqual(got, [[0, 'one'], [1, 'two'], [2, 'three']]);

  const got2 = [];
  const slow = async function* () { await sleep(30); yield { kind: 1, buf: Buffer.from('x') }; };
  const sp2 = createSpeaker({ synth: slow, onAudio: () => got2.push(1) });
  sp2.say('a'); sp2.cancel(); await sleep(60);
  assert.equal(got2.length, 0); assert.equal(sp2.say('b'), -1);
});

test('scribe client: url, auth header, audio chunks and events against a fake ElevenLabs server', async () => {
  const wss = new WebSocketServer({ port: 0 });
  const seen = { headers: null, url: '', chunks: [] };
  wss.on('connection', (ws, req) => {
    seen.headers = req.headers; seen.url = req.url;
    ws.send(JSON.stringify({ message_type: 'session_started', session_id: 's1' }));
    ws.on('message', (raw) => {
      const m = JSON.parse(String(raw)); seen.chunks.push(m);
      ws.send(JSON.stringify({ message_type: 'partial_transcript', text: 'sal' }));
      ws.send(JSON.stringify({ message_type: 'committed_transcript', text: 'salom' }));
      ws.send(JSON.stringify({ message_type: 'auth_error', error: 'bad key' }));
    });
  });
  const port = wss.address().port;
  const ev = { partial: [], commit: [], err: [], ready: 0 };
  const c = connectScribe({ apiKey: 'k123', url: `ws://127.0.0.1:${port}/v1/speech-to-text/realtime`, language: 'uz', silenceSecs: 0.5,
    onReady: () => ev.ready++, onPartial: (t) => ev.partial.push(t), onCommit: (t) => ev.commit.push(t), onError: (e) => ev.err.push(e) });
  c.send(Buffer.from([1, 2, 3, 4]));                                  // sent before the socket is open: must be queued, not lost
  await sleep(150);
  assert.equal(seen.headers['xi-api-key'], 'k123');
  assert.match(seen.url, /model_id=scribe_v2_realtime/); assert.match(seen.url, /audio_format=pcm_16000/); assert.match(seen.url, /commit_strategy=vad/);
  assert.match(seen.url, /language_code=uz/); assert.match(seen.url, /vad_silence_threshold_secs=0.5/);
  assert.equal(seen.chunks[0].message_type, 'input_audio_chunk'); assert.equal(seen.chunks[0].sample_rate, 16000); assert.equal(seen.chunks[0].commit, false);
  assert.equal(Buffer.from(seen.chunks[0].audio_base_64, 'base64').length, 4);
  assert.deepEqual(ev.partial, ['sal']); assert.deepEqual(ev.commit, ['salom']); assert.equal(ev.ready, 1);
  assert.equal(ev.err[0].code, 'auth_error'); assert.equal(ev.err[0].fatal, true);
  c.close(); wss.close();
  assert.throws(() => connectScribe({ apiKey: '' }), /ELEVENLABS_API_KEY/);
  assert.ok(!scribeUrl().includes('language_code'));
});

test('streaming TTS adapter never splits a 16-bit sample across frames', async () => {
  const body = (async function* () { yield Buffer.from([1, 2, 3]); yield Buffer.from([4, 5]); yield Buffer.from([6]); })();
  const synth = elevenStreamTts({ apiKey: 'k', voiceId: 'v', fetchImpl: async () => ({ ok: true, status: 200, body }) });
  const frames = []; for await (const c of synth({ text: 'hi' })) frames.push(c);
  assert.ok(frames.every((f) => f.buf.length % 2 === 0));
  assert.deepEqual(Buffer.concat(frames.map((f) => f.buf)), Buffer.from([1, 2, 3, 4, 5, 6]));
  assert.ok(frames.every((f) => f.kind === KIND.PCM24));
});

test('origin check: same host, localhost, native apps and an allow-list pass; strangers do not', () => {
  const req = (origin, host = 'sherz.app') => ({ headers: { origin, host } });
  assert.ok(originAllowed(req(undefined)));
  assert.ok(originAllowed(req('https://sherz.app')));
  assert.ok(originAllowed(req('http://localhost:3000')));
  assert.ok(originAllowed(req('capacitor://localhost')));
  assert.ok(!originAllowed(req('https://evil.example')));
  assert.ok(originAllowed(req('https://evil.example'), { VOICE_ALLOWED_ORIGINS: 'https://evil.example' }));
});

// ───────── end to end: real sockets, fake STT / brain / voice ─────────
async function rig({ runTurn, onInterrupted, getVocab, env = {} } = {}) {
  const ttsCalls = [];
  const server = http.createServer((req, res) => {                     // stands in for SHERZ's own /api/tts
    if (req.method === 'POST' && req.url === '/api/tts') {
      let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => { const { text } = JSON.parse(b); ttsCalls.push(text); res.writeHead(200, { 'Content-Type': 'audio/mpeg' }); res.end(Buffer.from(`AUDIO:${text}`)); });
    } else { res.writeHead(404); res.end(); }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const stt = { opts: null, sent: [], closed: false };
  const gw = attachVoiceGateway(server, {
    env: { VOICE_TTS_BASE_URL: `http://127.0.0.1:${port}`, ELEVENLABS_API_KEY: 'k', VOICE_TURN_GRACE_MS: '10', VOICE_SMART_ENDPOINT: '0', ...env },
    logger: quiet,
    verifyToken: async (t) => (t === 'good' ? { id: 'u1' } : t === 'good2' ? { id: 'u1' } : null),
    runTurn: runTurn || (async ({ onToken }) => { for (const d of ['Salom! ', 'Qalaysiz, ', 'yaxshimisiz? ']) { onToken(d); await sleep(5); } return { said: 'Salom! Qalaysiz, yaxshimisiz? ', conversationId: 'c1' }; }),
    onInterrupted, getVocab,
    connectStt: (opts) => { stt.opts = opts; return { send: (b) => stt.sent.push(b), close: () => { stt.closed = true; } }; },
  });
  const connect = async (token = 'good', extra = {}) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/voice`);
    const msgs = [], frames = [];
    const closed = new Promise((res) => ws.on('close', (code) => res(code)));
    ws.on('message', (d, bin) => { if (bin) frames.push(unpackAudio(d)); else msgs.push(JSON.parse(String(d))); });
    await new Promise((r) => ws.on('open', r));
    ws.send(JSON.stringify({ type: 'hello', token, lang: 'uz', ...extra }));
    return { ws, msgs, frames, closed, has: (type) => msgs.find((m) => m.type === type), all: (type) => msgs.filter((m) => m.type === type) };
  };
  const waitFor = async (fn, ms = 2000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const v = fn(); if (v) return v; await sleep(10); } throw new Error('timeout waiting'); };
  const close = () => { gw.close(); server.close(); };
  return { gw, stt, ttsCalls, connect, waitFor, close, port };
}

test('gateway: wrong token is refused, nothing else is served before login', async () => {
  const r = await rig(); const c = await r.connect('bad');
  await r.waitFor(() => c.has('error'));
  assert.equal(c.has('error').code, 'unauthorized');
  assert.equal(await c.closed, 1008);
  r.close();
});

test('gateway: a spoken turn end to end — audio in, transcript, sentences, audio frames out, metrics', async () => {
  const r = await rig(); const c = await r.connect();
  await r.waitFor(() => c.has('ready'));
  assert.equal(c.has('ready').engine, 'pipeline');
  c.ws.send(Buffer.alloc(640));                                        // 20 ms of microphone silence
  await r.waitFor(() => r.stt.sent.length === 1);
  r.stt.opts.onPartial('Salom');
  await r.waitFor(() => c.has('partial'));
  assert.equal(c.has('state').state, 'listening');
  r.stt.opts.onCommit('Salom, SHERZ');
  await r.waitFor(() => c.has('reply_done'));
  assert.equal(c.has('transcript').text, 'Salom, SHERZ');
  const segs = c.all('segment').map((s) => s.text);
  assert.ok(segs.length >= 2, `sentences: ${JSON.stringify(segs)}`);
  assert.equal(segs.join(' ').replace(/\s+/g, ' '), 'Salom! Qalaysiz, yaxshimisiz?');
  assert.deepEqual(c.frames.map((f) => f.seq), segs.map((_, i) => i));       // audio arrives in sentence order
  assert.equal(c.frames[0].payload.toString(), `AUDIO:${segs[0]}`);
  assert.deepEqual(c.all('state').map((s) => s.state).slice(0, 3), ['listening', 'thinking', 'speaking']);
  const m = c.has('turn_metrics');
  assert.ok(typeof m.afterCommitMs === 'number' && m.afterCommitMs >= 0);
  assert.equal(c.has('reply_done').conversationId, 'c1');
  c.ws.send(JSON.stringify({ type: 'playback', state: 'idle' }));
  await r.waitFor(() => c.all('state').at(-1).state === 'listening');
  c.ws.send(JSON.stringify({ type: 'metric', perceivedMs: 900 }));
  await sleep(30);
  assert.equal(r.gw.stats().perceivedMs.p50, 900);
  c.ws.close(); r.close();
});

test('gateway: a transcript heard while SHERZ is speaking is its own echo and is ignored; after a barge-in it counts', async () => {
  const turns = [];
  const r = await rig({ runTurn: async ({ text, onToken }) => { turns.push(text); onToken('Bir gap. Ikkinchi gap. Uchinchi gap. '); return { said: 'Bir gap. Ikkinchi gap. Uchinchi gap. ', conversationId: 'c1' }; } });
  const c = await r.connect(); await r.waitFor(() => c.has('ready'));
  r.stt.opts.onCommit('birinchi savol');
  await r.waitFor(() => c.has('reply_done'));
  r.stt.opts.onCommit('bu SHERZ ning o‘z ovozi');                       // still "speaking": the browser has not reported the end of playback
  await sleep(120);
  assert.deepEqual(turns, ['birinchi savol']);
  c.ws.send(JSON.stringify({ type: 'barge_in', spokenSeq: 0 }));
  await r.waitFor(() => c.has('interrupted'));
  r.stt.opts.onCommit('to‘xta, boshqa narsa');
  await r.waitFor(() => turns.length === 2);
  assert.equal(turns[1], 'to‘xta, boshqa narsa');
  c.ws.close(); r.close();
});

test('gateway: barge-in rewrites the saved reply to what was heard (reported once, even when the brain is still running)', async () => {
  const reports = [];
  let release;
  const gate = new Promise((res) => { release = res; });
  const r = await rig({
    onInterrupted: (x) => reports.push(x),
    runTurn: async ({ onToken }) => { onToken('Birinchi gap shu yerda. '); onToken('Ikkinchi gap shu yerda. '); await gate; return { said: 'Birinchi gap shu yerda. Ikkinchi gap shu yerda. ', conversationId: 'c1' }; },
  });
  const c = await r.connect(); await r.waitFor(() => c.has('ready'));
  r.stt.opts.onCommit('gapir');
  await r.waitFor(() => c.frames.length >= 1);
  c.ws.send(JSON.stringify({ type: 'barge_in', spokenSeq: 0 }));
  const it = await r.waitFor(() => c.has('interrupted'));
  assert.equal(it.heard, 'Birinchi gap shu yerda. …');
  assert.equal(reports.length, 0);                                     // the full reply is not known yet
  release(); await r.waitFor(() => reports.length === 1);
  await sleep(50);
  assert.equal(reports.length, 1);
  assert.equal(reports[0].fullText, 'Birinchi gap shu yerda. Ikkinchi gap shu yerda. ');
  assert.equal(reports[0].spokenText, 'Birinchi gap shu yerda. …');
  assert.equal(reports[0].userId, 'u1');
  c.ws.close(); r.close();
});

test('gateway: more speech while SHERZ is still thinking replaces the turn and keeps both parts', async () => {
  const turns = [];
  let n = 0;
  const r = await rig({ runTurn: async ({ text, onToken, signal }) => {
    turns.push(text); n++;
    if (n === 1) { await sleep(150); return { said: 'eski javob', conversationId: 'c1' }; }
    onToken('Yangi javob. '); return { said: 'Yangi javob. ', conversationId: 'c1' };
  } });
  const c = await r.connect(); await r.waitFor(() => c.has('ready'));
  r.stt.opts.onCommit('birinchi qism');
  await sleep(40);
  r.stt.opts.onCommit('va ikkinchi qism');
  await r.waitFor(() => c.has('reply_done'));
  assert.deepEqual(turns, ['birinchi qism', 'birinchi qism va ikkinchi qism']);
  assert.equal(c.all('reply_done').length, 1);
  assert.equal(c.has('reply_done').text, 'Yangi javob. ');
  c.ws.close(); r.close();
});

test('gateway: a second session by the same person replaces the first; the brain failing is reported, not hung', async () => {
  const r = await rig({ runTurn: async () => { throw new Error('boom'); } });
  const a = await r.connect(); await r.waitFor(() => a.has('ready'));
  const b = await r.connect('good2'); await r.waitFor(() => b.has('ready'));
  await r.waitFor(() => a.has('limit'));
  assert.equal(a.has('limit').reason, 'replaced');
  r.stt.opts.onCommit('salom');
  await r.waitFor(() => b.has('error'));
  assert.equal(b.has('error').code, 'brain_failed');
  assert.equal(b.all('state').at(-1).state, 'listening');
  b.ws.close(); r.close();
});

test('gateway: an engine that is not built yet fails with a clear code', async () => {
  const r = await rig({ env: { VOICE_ENGINE: 'openai-realtime' } });
  const c = await r.connect();
  await r.waitFor(() => c.has('error'));
  assert.equal(c.has('error').code, 'engine_unavailable');
  r.close();
});

test('voice_bench: reads a WAV of any rate / channels and gives 16 kHz mono PCM', () => {
  const mk = (rate, ch, secs) => { const n = rate * secs * ch, d = Buffer.alloc(44 + n * 2); d.write('RIFF', 0); d.writeUInt32LE(36 + n * 2, 4); d.write('WAVEfmt ', 8); d.writeUInt32LE(16, 16); d.writeUInt16LE(1, 20); d.writeUInt16LE(ch, 22); d.writeUInt32LE(rate, 24); d.writeUInt32LE(rate * ch * 2, 28); d.writeUInt16LE(ch * 2, 32); d.writeUInt16LE(16, 34); d.write('data', 36); d.writeUInt32LE(n * 2, 40); for (let i = 0; i < n; i++) d.writeInt16LE(Math.round(Math.sin(i / 20) * 12000), 44 + i * 2); return d; };
  for (const [rate, ch] of [[48000, 1], [44100, 2], [16000, 1]]) {
    const out = toPcm16k(parseWav(mk(rate, ch, 2)));
    assert.ok(Math.abs(out.length / 2 - 32000) <= 2, `${rate}/${ch}: ${out.length / 2} samples`);
  }
  assert.throws(() => parseWav(Buffer.from('not a wav file at all')), /not a WAV/);
});

test('timing: marks follow the turn through awaits, only the first mark counts, normal chat is unaffected', async () => {
  markTiming('anything');                                                    // outside a voice turn: no effect, no crash
  let t = 1000;
  const line = await runWithTiming(async (store) => {
    markTiming('conv_ready'); t += 100;
    await new Promise((r) => setTimeout(r, 1));
    markTiming('skills_done'); t += 50; markTiming('flow_start'); markTiming('brain_start'); t += 80; markTiming('safety_done'); t += 600; markTiming('context_done');
    markTiming('llm_request'); t += 400; markTiming('first_token'); t += 5000; markTiming('first_token');
    return timingLine(store);
  }, () => t);
  assert.match(line, /conversation 0ms/);
  assert.match(line, /safety 80ms/); assert.match(line, /memory\+context 600ms/); assert.match(line, /model-first-word 400ms/); assert.match(line, /TOTAL-to-first-word 1230ms/);
});

test('wake word: "SHERZ" is heard in the ways recognizers write it, not in ordinary sentences', () => {
  const { matchWake } = wakeMatch;
  for (const t of ['Sherz', 'sherz!', 'Hey Sherz', 'hey, Sherz', 'Шерз', 'Эй шерз', 'sherz what is the weather', 'what is the weather sherz', 'Hay Shers']) assert.ok(matchWake([t], 'plain'), t);
  for (const t of ['I bought shares today', 'the chairs are here', 'tell me about the sherz project and what it does for everyone today', '', 'salom']) assert.ok(!matchWake([t], 'plain'), t);
  assert.ok(matchWake(['no', 'sherz'], 'plain'), 'any of the recognizer alternatives counts');
  assert.ok(matchWake(['Şeys'], 'plain') && matchWake(['Salam, şeys'], 'plain'), 'how the speech service wrote it for Bekzod');
});

test('wake word: "Hey SHERZ" mode needs the "hey" — plain SHERZ is ignored there', () => {
  const { matchWake } = wakeMatch;
  assert.ok(matchWake(['hey sherz'], 'hey')); assert.ok(matchWake(['Эй Шерз'], 'hey')); assert.ok(matchWake(['hey, sherz, qalaysan'], 'hey'));
  assert.ok(!matchWake(['sherz'], 'hey')); assert.ok(!matchWake(['sherz qalaysan'], 'hey'));
});

test('wake word: it is cut off the start of the first question — browser and server agree', () => {
  for (const strip of [wakeMatch.stripWake, stripWakeWord]) {
    assert.equal(strip('Hey SHERZ, what is the weather'), 'what is the weather');
    assert.equal(strip('Sherz. Bugun nima qilamiz?'), 'Bugun nima qilamiz?');
    assert.equal(strip('Sherz'), '');
    assert.equal(strip('Шерз, привет'), 'привет');
    assert.equal(strip('Salom sherz'), 'Salom sherz');                 // only the very start is cut
    assert.equal(strip('Tell me about Sherz'), 'Tell me about Sherz');
  }
});

test('gateway: a hands-free session drops the wake word — a bare "SHERZ" starts no turn, "Hey SHERZ, …" asks only the question', async () => {
  const turns = [];
  const r = await rig({ runTurn: async ({ text, onToken }) => { turns.push(text); onToken('Mayli. '); return { said: 'Mayli. ', conversationId: 'c1' }; } });
  const c = await r.connect('good', { wake: true }); await r.waitFor(() => c.has('ready'));
  r.stt.opts.onCommit('Sherz');
  await sleep(80);
  assert.deepEqual(turns, []); assert.ok(!c.has('transcript'));
  r.stt.opts.onCommit('Hey Sherz, ob-havo qanday?');
  await r.waitFor(() => c.has('transcript') && c.all('reply_done').length >= 2);       // the first reply_done is the short greeting
  assert.deepEqual(turns, ['ob-havo qanday?']);
  c.ws.close(); r.close();
});

test('gateway: a tapped session keeps the words exactly as spoken', async () => {
  const turns = [];
  const r = await rig({ runTurn: async ({ text, onToken }) => { turns.push(text); onToken('Mayli. '); return { said: 'Mayli. ', conversationId: 'c1' }; } });
  const c = await r.connect(); await r.waitFor(() => c.has('ready'));
  r.stt.opts.onCommit('Sherz haqida gapirib ber');
  await r.waitFor(() => c.has('reply_done'));
  assert.deepEqual(turns, ['Sherz haqida gapirib ber']);
  c.ws.close(); r.close();
});

test('wake: real-word mishearings ("Shares", "шерсть") wake SHERZ only as the whole utterance, and are cut from the start of a wake session', async () => {
  const { matchWake, stripWake } = (await import('../public/wake-match.js')).default || globalThis.SherzWakeMatch;
  for (const t of ['Shares', 'hey shares', 'Эй, шерсть', 'шерсть']) assert.ok(matchWake([t], 'plain'), t);
  for (const t of ['I bought shares today', 'shares are up', 'мне нужна шерсть для свитера', 'hey shares are up today']) assert.ok(!matchWake([t], 'plain'), t);
  assert.equal(stripWake('Shares what is the weather'), 'what is the weather');
  assert.equal(stripWake('Эй, шерсть, привет'), 'привет');
  const { stripWakeWord } = await import('../lib/voice/text.js');
  assert.equal(stripWakeWord('Hey shares, what is the weather'), 'what is the weather');
});

test('voice language: the person\'s language is the default for spoken turns; recognition slips do not switch it; unknown language adds nothing', async () => {
  const { withVoiceStyle, voiceLanguageRule } = await import('../brain/voiceStyle.js');
  const uz = withVoiceStyle('BASE', true, 'uz');
  assert.ok(uz.startsWith('BASE') && uz.includes('Reply in Uzbek') && /never answer in Russian/i.test(uz) && uz.includes('misheard "SHERZ"'));
  assert.ok(withVoiceStyle('BASE', true, 'ru').includes('Reply in Russian by default'));
  assert.equal(voiceLanguageRule(null), ''); assert.equal(voiceLanguageRule('xx'), '');
  assert.equal(withVoiceStyle('BASE', false, 'uz'), 'BASE');                       // text chat is untouched
  assert.ok(!withVoiceStyle('BASE', true).includes('VOICE LANGUAGE'));            // old callers keep the old behaviour
});

test('greeting stage: a bare "SHERZ" (however it was written) is greeted, never answered as a question; the request after it is then answered', async () => {
  const turns = [];
  const r = await rig({ runTurn: async ({ text, onToken }) => { turns.push(text); onToken('Mayli. '); return { said: 'Mayli. ', conversationId: 'c1' }; } });
  const c = await r.connect('good', { wake: true }); await r.waitFor(() => c.has('ready'));
  r.stt.opts.onCommit('Эй, шерсть');                                             // the way a Russian recognizer wrote "Hey SHERZ"
  await r.waitFor(() => c.has('ack') && c.has('reply_done'));
  assert.deepEqual(turns, [], 'the wake word was not sent to the brain');
  assert.ok(!c.has('transcript'));
  assert.ok(c.has('ack').text.length > 0);
  assert.ok(c.frames.length > 0, 'a spoken greeting went out as audio');
  assert.equal(r.ttsCalls.length, 1);
  assert.ok(['Eshitayapman.', 'Eshitaman, ayt.', 'Men shu yerdaman.', 'Ha, eshitaman.'].includes(r.ttsCalls[0]));
  c.ws.send(JSON.stringify({ type: 'playback', state: 'idle' })); await sleep(500);
  r.stt.opts.onCommit('ob-havo qanday?');
  await r.waitFor(() => c.all('reply_done').length === 2);
  assert.deepEqual(turns, ['ob-havo qanday?']);
  c.ws.close(); r.close();
});

test('greeting stage: the greeting\'s own voice coming back through the microphone is not taken as a request; speaking over it is', async () => {
  const turns = [];
  const r = await rig({ runTurn: async ({ text, onToken }) => { turns.push(text); onToken('Mayli. '); return { said: 'Mayli. ', conversationId: 'c1' }; } });
  const c = await r.connect('good', { wake: true }); await r.waitFor(() => c.has('ready'));
  r.stt.opts.onCommit('Sherz');
  await r.waitFor(() => c.has('ack'));
  const said = c.has('ack').text;
  r.stt.opts.onCommit(said);                                                      // echo of the greeting
  await sleep(120); assert.deepEqual(turns, []);
  r.stt.opts.onCommit('bugun nima gap');                                          // the person talks over it
  await r.waitFor(() => c.has('transcript'));
  assert.deepEqual(turns, ['bugun nima gap']);
  c.ws.close(); r.close();
});

test('greeting stage: a request in the same breath is answered at once, with no greeting; nothing said for a moment → greeted anyway; tapped sessions are never greeted', async () => {
  let r = await rig({ runTurn: async ({ text, onToken }) => { onToken('Mayli. '); return { said: 'Mayli. ', conversationId: 'c1' }; } });
  let c = await r.connect('good', { wake: true }); await r.waitFor(() => c.has('ready'));
  r.stt.opts.onCommit('Hey Sherz, ob-havo qanday?');
  await r.waitFor(() => c.has('reply_done'));
  assert.ok(!c.has('ack')); c.ws.close(); r.close();

  r = await rig({ env: { VOICE_ACK_AFTER_MS: '60' } });
  c = await r.connect('good', { wake: true }); await r.waitFor(() => c.has('ready'));
  await r.waitFor(() => c.has('ack')); c.ws.close(); r.close();

  r = await rig({ env: { VOICE_ACK_AFTER_MS: '60' } });
  c = await r.connect('good'); await r.waitFor(() => c.has('ready'));
  await sleep(250); assert.ok(!c.has('ack')); c.ws.close(); r.close();
});

test('greeting stage: only the sound of the wake word counts — real first requests are never swallowed', async () => {
  const { isWakeOnly, ackPhrase } = await import('../lib/voice/text.js');
  for (const t of ['Sherz', 'Hey Sherz', 'Shares', 'Эй, шерсть', 'sharz', 'Şeys', 'шерс']) assert.ok(isWakeOnly(t), t);
  for (const t of ['Sherz haqida gapirib ber', 'what is the weather', 'salom', 'Hello', 'ha', 'ayt', 'Shares are up', 'Hey there friend', '']) assert.ok(!isWakeOnly(t), t);
  assert.equal(ackPhrase('ru', () => 0), 'Слушаю.'); assert.equal(ackPhrase('en', () => 0), "I'm listening."); assert.equal(ackPhrase('uz', () => 0), 'Eshitayapman.');
});

// ───────── end-of-speech: finished vs pausing ─────────
import { endpointHold } from '../lib/voice/endpoint.js';

test('endpoint: finished thoughts are answered at once', () => {
  for (const [t, lang] of [['Bugun ob-havo qanday bo‘ladi?', 'uz'], ['Мне нужно подготовиться к завтрашней встрече.', 'ru'], ['What time is it in Tashkent?', 'en'], ['Ertaga soat nechada uchrashamiz', 'uz'], ['Ha', 'uz'], ['Спасибо', 'ru'], ['to‘xta', 'uz']])
    assert.deepEqual(endpointHold(t, { lang }), { kind: 'complete', holdMs: 0 }, t);
});
test('endpoint: a sentence that is clearly still going waits for the rest', () => {
  for (const [t, lang] of [['Menga kerak edi, lekin', 'uz'], ['Men bugun ishga bordim va', 'uz'], ['Bu narsa shuning uchun', 'uz'], ['Я хотел спросить про', 'ru'], ['Ну, значит,', 'ru'], ['I was thinking that we could', 'en'], ['Well, umm', 'en'], ['Menga ayt…', 'uz'], ['and then', 'en']]) {
    const h = endpointHold(t, { lang }); assert.equal(h.kind, 'incomplete', t); assert.ok(h.holdMs >= 1000, t);
  }
});
test('endpoint: short and unclear gets a short wait; knobs are respected and capped', () => {
  assert.equal(endpointHold('Menga kerak', { lang: 'uz' }).kind, 'uncertain');
  assert.equal(endpointHold('', {}).kind, 'uncertain');
  assert.equal(endpointHold('va', { lang: 'uz', incompleteMs: 9000, maxMs: 2000 }).holdMs, 2000);
});

test('pipeline: "…lekin" is held, the rest joins it, and ONE turn is answered', async () => {
  const turns = []; const r = await rig({ env: { VOICE_SMART_ENDPOINT: '1', VOICE_HOLD_INCOMPLETE_MS: '400', VOICE_HOLD_UNCERTAIN_MS: '100' }, runTurn: async ({ text, onToken }) => { turns.push(text); onToken('Tushunarli. Davom eting. Eshitayapman. '); return { said: 'Tushunarli. Davom eting. Eshitayapman. ', conversationId: 'c1' }; } });
  const c = await r.connect(); await r.waitFor(() => c.has('ready'));
  r.stt.opts.onCommit('Men bir narsa so‘ramoqchi edim, lekin');
  await sleep(150); assert.equal(turns.length, 0, 'still waiting for the rest');
  r.stt.opts.onPartial('nima desam');                                  // they resumed
  await sleep(500); assert.equal(turns.length, 0, 'resumed speech keeps the wait open');
  r.stt.opts.onCommit('nima desam bilmayapman.');
  await r.waitFor(() => c.has('reply_done'));
  assert.deepEqual(turns, ['Men bir narsa so‘ramoqchi edim, lekin nima desam bilmayapman.']);
  const m = c.has('turn_metrics'); assert.equal(m.endpointKind, 'complete'); assert.equal(m.holdMs, 0);
  c.ws.close(); r.close();
});
test('pipeline: a finished question starts the turn without the extra wait, and the speech cut-off is 0.5 s', async () => {
  const turns = []; const r = await rig({ env: { VOICE_SMART_ENDPOINT: '1', VOICE_HOLD_INCOMPLETE_MS: '1500' }, runTurn: async ({ text, onToken }) => { turns.push(text); onToken('Yaxshi. Rahmat. Sog‘ bo‘ling. '); return { said: 'Yaxshi. Rahmat. Sog‘ bo‘ling. ', conversationId: 'c1' }; } });
  const c = await r.connect(); await r.waitFor(() => c.has('ready'));
  assert.equal(r.stt.opts.silenceSecs, 0.5);
  const t0 = Date.now(); r.stt.opts.onCommit('Bugun nima qilsam bo‘ladi?');
  await r.waitFor(() => turns.length === 1, 800); assert.ok(Date.now() - t0 < 400);
  await r.waitFor(() => c.has('turn_metrics')); assert.equal(c.has('turn_metrics').endpointKind, 'complete');
  c.ws.close(); r.close();
});

test('wake match: sound-alikes wake it, ordinary words and names do not', () => {
  const { matchWake } = wakeMatch;
  for (const t of ['Shersz', 'шэрз', 'Шерс.', 'ширс', 'Sherze', 'Şerz', 'Cherz', 'hey sherzz', 'Sherz what time is it']) assert.ok(matchWake([t], 'plain'), t);
  for (const t of ['shirt', 'my shirt', 'shore', 'sherzod', 'Шерзод', 'Шерлок', 'Сергей', 'I bought shares today', 'she is here']) assert.ok(!matchWake([t], 'plain'), t);
});

// ───────── the person's own words ─────────
import { buildLexicon, correctTranscript } from '../lib/voice/text.js';

test('personal words: names heard by ear are put right, ordinary words are left alone', () => {
  const lex = buildLexicon('Sherzod, Dilnoza, Samarqand, Rano, Бекзод');
  const fix = (t) => correctTranscript(t, lex);
  assert.equal(fix('Men Sherzot bilan gaplashdim'), 'Men Sherzod bilan gaplashdim');
  assert.equal(fix('Dilnoz a kecha qo‘ng‘iroq qildi'), 'Dilnoza kecha qo‘ng‘iroq qildi');
  assert.equal(fix('Samarkand ga bordim'), 'Samarqand ga bordim');
  assert.equal(fix('sherz od keldi'), 'Sherzod keldi');
  assert.equal(fix('Samarkandda yashayman'), 'Samarqandda yashayman');          // the ending stays
  assert.equal(fix('Sherzotning uyi'), 'Sherzodning uyi');
  for (const same of ['Sherzod keldi', 'Samarqandda yashayman', 'Bugun rang yaxshi', 'Menga rang kerak', 'Men ranglarni yaxshi ko‘raman', 'Shersiz holda', 'Bekzot aka', 'shares', '']) assert.equal(fix(same), same, same);
  assert.equal(correctTranscript('Sherzot', buildLexicon([])), 'Sherzot');            // no words known → no change
});
test('personal words: the brand word goes to the engine as a keyterm but never rewrites speech', () => {
  const lex = buildLexicon(['Dilnoza']);
  assert.deepEqual(lex.terms.slice(0, 2), ['SHERZ', 'Dilnoza']);
  assert.equal(correctTranscript('Shersiz holda', lex), 'Shersiz holda');
});
test('scribe url: keyterms are repeated query parameters', () => {
  const u = new URL(scribeUrl({ keyterms: ['SHERZ', 'Dilnoza'] }));
  assert.deepEqual(u.searchParams.getAll('keyterms'), ['SHERZ', 'Dilnoza']);
  assert.ok(!scribeUrl().includes('keyterms'));
});
test('scribe: an engine that refuses keyterms is retried without them, and the early audio is not lost', async () => {
  const wss = new WebSocketServer({ port: 0 }); await new Promise((r) => wss.on('listening', r));
  const urls = [], chunks = [];
  wss.on('connection', (ws, req) => {
    urls.push(req.url);
    if (req.url.includes('keyterms')) { ws.close(1008); return; }                  // refuses
    ws.send(JSON.stringify({ message_type: 'session_started' }));
    ws.on('message', (raw) => chunks.push(JSON.parse(String(raw))));
  });
  let ready = 0, errs = 0, closes = 0;
  const c = connectScribe({ apiKey: 'k', url: `ws://127.0.0.1:${wss.address().port}/x`, keyterms: ['Dilnoza'], onReady: () => ready++, onError: () => errs++, onClose: () => closes++ });
  c.send(Buffer.from([1, 2, 3, 4]));
  await sleep(400);
  assert.equal(urls.length, 2); assert.ok(urls[0].includes('keyterms')); assert.ok(!urls[1].includes('keyterms'));
  assert.equal(ready, 1); assert.equal(errs, 0); assert.equal(closes, 0);
  assert.equal(chunks.length, 1); assert.equal(Buffer.from(chunks[0].audio_base_64, 'base64').length, 4);
  c.close(); wss.close();
});
test('pipeline: the person’s words reach the engine and fix the transcript before SHERZ answers', async () => {
  const turns = [];
  const r = await rig({ getVocab: async (id) => (id === 'u1' ? 'Sherzod, Dilnoza' : ''), runTurn: async ({ text, onToken }) => { turns.push(text); onToken('Yaxshi. Tushundim. Rahmat. '); return { said: 'Yaxshi. Tushundim. Rahmat. ', conversationId: 'c1' }; } });
  const c = await r.connect(); await r.waitFor(() => c.has('ready'));
  await r.waitFor(() => r.stt.opts); assert.ok(r.stt.opts.keyterms.includes('Dilnoza') && r.stt.opts.keyterms.includes('SHERZ'));
  r.stt.opts.onCommit('Men Sherzot bilan gaplashdim.');
  await r.waitFor(() => turns.length === 1); assert.equal(turns[0], 'Men Sherzod bilan gaplashdim.');
  await r.waitFor(() => c.msgs.some((m) => m.type === 'transcript' && /Sherzod/.test(m.text || '')));
  c.ws.close(); r.close();
});
test('pipeline: a broken word list never blocks the voice', async () => {
  const r = await rig({ getVocab: async () => { throw new Error('db down'); } });
  const c = await r.connect(); await r.waitFor(() => c.has('ready')); await r.waitFor(() => r.stt.opts);
  assert.deepEqual(r.stt.opts.keyterms, ['SHERZ']); c.ws.close(); r.close();
});

// ── reply guard: the two failures from the live test (a sentence in the wrong language, a robotic disclaimer) never reach the speaker ──
import { createReplyGuard } from '../lib/voice/text.js';

test('reply guard: unit — wrong-language sentence and disclaimer are caught; honest answers and legitimate cases are kept', () => {
  const en = createReplyGuard({ userText: 'Is your name ChatGPT?', lang: 'uz' });
  assert.equal(en.expected, 'en');
  assert.equal(en.check('No, I am SHERZ.').ok, true);
  assert.equal(en.check('Sen xohlasang, boshqa laqab ham o‘ylab topishing mumkin.').reason, 'language:uz!=en');   // the real failure
  assert.equal(en.check('I don’t have a personal life or favorite food, but I enjoy learning.').reason, 'disclaimer');   // the real failure
  assert.equal(en.check('As an AI, I cannot feel anything.').reason, 'disclaimer');
  assert.equal(en.check('I\'m your digital buddy.').reason, 'disclaimer');
  assert.equal(en.check('Yes.').ok, true);                                            // too short to judge
  assert.equal(en.check('Inception, probably — the dream layers are my kind of structure.').ok, true);
  const uz = createReplyGuard({ userText: 'Bugun juda charchadim, hech narsa qilgim kelmayapti', lang: 'uz' });
  assert.equal(uz.check('Tushunaman, bugun og‘ir kun bo‘lgan ko‘rinadi.').ok, true);
  assert.equal(uz.check('I am sorry to hear that you feel this way today.').reason, 'language:en!=uz');
  assert.equal(uz.check('Men sun’iy intellektman, shuning uchun his qilmayman.').reason, 'disclaimer');
  const ru = createReplyGuard({ userText: 'Ты кто такой вообще, расскажи нормально', lang: 'uz' });
  assert.equal(ru.expected, null);                                                    // recognition writes Uzbek as Russian: never judge on that
  // legitimate cases stay untouched
  assert.equal(createReplyGuard({ userText: 'Are you a human or an AI?', lang: 'en' }).check('I\'m an AI, yes — but SHERZ is who I am.').ok, true);   // they asked
  assert.equal(createReplyGuard({ userText: 'How do you say good morning in Russian?', lang: 'en' }).check('Dobroye utro, or in Russian доброе утро.').ok, true);
  assert.equal(createReplyGuard({ userText: 'Menga meeting uchun deadline kerak, tez bo‘ling', lang: 'uz' }).expected, null);   // they mix languages themselves
  assert.deepEqual(createReplyGuard({}).check(undefined), { ok: true });             // never throws
});

test('pipeline: the guard drops the wrong-language sentence and the disclaimer before they are spoken; the good sentence is', async () => {
  const said = 'No, I am SHERZ. Sen xohlasang, boshqa laqab ham o‘ylab topishing mumkin. I don’t have a personal life, but I have my own taste.';
  const r = await rig({ runTurn: async ({ onToken }) => { onToken(said); return { said, conversationId: 'c1' }; } });
  const c = await r.connect(); await r.waitFor(() => c.has('ready'));
  r.stt.opts.onCommit('Is your name ChatGPT?');
  await r.waitFor(() => c.has('reply_done'));
  assert.deepEqual(r.ttsCalls, ['No, I am SHERZ.'], 'only the good sentence reached the voice');
  c.ws.close(); r.close();
});

test('pipeline: if the guard would drop everything the person still hears the reply (never silence); VOICE_REPLY_GUARD=0 turns it off', async () => {
  const said = 'I don’t have a body, honestly.';
  let r = await rig({ runTurn: async ({ onToken }) => { onToken(said); return { said, conversationId: 'c1' }; } });
  let c = await r.connect(); await r.waitFor(() => c.has('ready'));
  r.stt.opts.onCommit('Tell me something about yourself please');
  await r.waitFor(() => c.has('reply_done'));
  assert.equal(r.ttsCalls.length, 1); c.ws.close(); r.close();
  r = await rig({ env: { VOICE_REPLY_GUARD: '0' }, runTurn: async ({ onToken }) => { const t = 'Hello there friend. Sen xohlasang, boshqa laqab ham topishing mumkin.'; onToken(t); return { said: t, conversationId: 'c1' }; } });
  c = await r.connect(); await r.waitFor(() => c.has('ready'));
  r.stt.opts.onCommit('Is your name ChatGPT?');
  await r.waitFor(() => c.has('reply_done'));
  assert.equal(r.ttsCalls.length, 2); c.ws.close(); r.close();
});

// ── week 2: streaming speech, ElevenLabs circuit breaker ───────────────────────────────────────────────────────────────────────────────
import { openaiStreamTts, fallbackTts, makeSynth } from '../lib/voice/tts.js';
import { KIND as TTS_KIND } from '../lib/voice/protocol.js';
const body = (parts) => ({ async *[Symbol.asyncIterator]() { for (const p of parts) yield Buffer.from(p); } });
const drain = async (it) => { const out = []; for await (const c of it) out.push(c); return out; };

test('openai stream: asks for raw PCM, sends the key, and never splits a 16-bit sample across two frames', async () => {
  let seen;
  const fetchImpl = async (url, init) => { seen = { url, init, body: JSON.parse(init.body) }; return { ok: true, status: 200, body: body([[1, 2, 3], [4, 5], [6, 7, 8, 9]]) }; };
  const out = await drain(openaiStreamTts({ apiKey: 'sk', fetchImpl })({ text: 'Salom.' }));
  assert.equal(seen.url, 'https://api.openai.com/v1/audio/speech');
  assert.equal(seen.body.response_format, 'pcm'); assert.equal(seen.body.input, 'Salom.'); assert.equal(seen.init.headers.Authorization, 'Bearer sk');
  assert.ok(out.every((c) => c.kind === TTS_KIND.PCM24 && c.buf.length % 2 === 0));
  assert.deepEqual(Buffer.concat(out.map((c) => c.buf)), Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]));   // the odd last byte waits for a partner that never came: dropped, never half a sample
});

test('fallback voice: a failing primary is skipped for the cooldown (not retried per sentence), retried after it, never restarted mid-sentence', async () => {
  let t = 0, primaryCalls = 0, backupCalls = 0, mode = 'fail';
  const primary = async function* () { primaryCalls++; if (mode === 'fail') throw new Error('elevenlabs tts HTTP 402'); yield { kind: 1, buf: Buffer.from('P') }; if (mode === 'half') throw new Error('cut'); };
  const backup = async function* () { backupCalls++; yield { kind: 1, buf: Buffer.from('B') }; };
  const synth = fallbackTts(primary, backup, { cooldownMs: 1000, now: () => t, log: quiet });
  assert.equal(String((await drain(synth({ text: 'a' })))[0].buf), 'B');       // 402 → backup right away
  await drain(synth({ text: 'b' })); await drain(synth({ text: 'c' }));
  assert.equal(primaryCalls, 1, 'one failed try, then it is left alone'); assert.equal(backupCalls, 3);
  t = 1500; mode = 'ok';
  assert.equal(String((await drain(synth({ text: 'd' })))[0].buf), 'P'); assert.equal(primaryCalls, 2);   // cooldown over → primary again
  mode = 'half';
  await assert.rejects(() => drain(synth({ text: 'e' })), /cut/);              // it had already spoken: no second voice in the middle of a sentence
});

test('makeSynth: VOICE_TTS=openai streams from OpenAI; elevenlabs mode with an OpenAI key gets the automatic backup', async () => {
  const calls = [];
  const fetchImpl = async (url) => { calls.push(String(url)); return url.includes('elevenlabs') ? { ok: false, status: 402, body: null } : { ok: true, status: 200, body: body([[1, 2]]) }; };
  const s1 = makeSynth({ env: { VOICE_TTS: 'openai', OPENAI_API_KEY: 'sk' }, token: 't', fetchImpl, log: quiet });
  assert.equal((await drain(s1({ text: 'x' })))[0].kind, TTS_KIND.PCM24); assert.match(calls[0], /api\.openai\.com\/v1\/audio\/speech/);
  calls.length = 0;
  const s2 = makeSynth({ env: { VOICE_TTS: 'elevenlabs', ELEVENLABS_API_KEY: 'k', ELEVENLABS_VOICE_ID: 'v', OPENAI_API_KEY: 'sk' }, token: 't', fetchImpl, log: quiet });
  assert.equal((await drain(s2({ text: 'x' })))[0].kind, TTS_KIND.PCM24);
  await drain(s2({ text: 'y' }));
  assert.equal(calls.filter((u) => u.includes('elevenlabs')).length, 1, 'ElevenLabs tried once, then paused');
  const s3 = makeSynth({ env: { VOICE_TTS: 'openai' }, token: 't', fetchImpl, log: quiet });          // no key → the normal /api/tts voice
  assert.equal(typeof s3, 'function');
});

const hasNodeFetch = await import('node-fetch').then(() => true, () => false);
test('services/tts.js: 402 trips the breaker once; later requests go straight to OpenAI; ElevenLabs is retried after the cooldown; OpenAI audio streams out', { skip: !hasNodeFetch && 'node-fetch not installed' }, async () => {
  const hits = { el: 0, oai: 0 }; let elMode = 402;
  const srv = http.createServer((req, res) => {
    if (req.url.startsWith('/v1/text-to-speech/')) { hits.el++; if (elMode === 402) { res.writeHead(402, { 'Content-Type': 'application/json' }); res.end('{"detail":{"code":"paid_plan_required"}}'); } else { res.writeHead(200, { 'Content-Type': 'audio/mpeg' }); res.end('ELEVEN'); } }
    else if (req.url === '/v1/audio/speech') { hits.oai++; res.writeHead(200, { 'Content-Type': 'audio/mpeg' }); res.write('OPE'); setTimeout(() => res.end('NAI'), 30); }
    else { res.writeHead(404); res.end(); }
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${srv.address().port}`;
  Object.assign(process.env, { ELEVENLABS_API_KEY: 'k', OPENAI_API_KEY: 'sk', ELEVENLABS_BASE_URL: base, OPENAI_BASE_URL: base, TTS_EL_COOLDOWN_MS: '300' });
  const quietLog = console.warn, quietInfo = console.log; console.warn = () => {}; console.log = () => {};
  try {
    const tts = await import('../services/tts.js?breaker=' + Date.now());
    tts.resetTTSBreaker();
    assert.equal((await tts.getTTSBuffer('Salom, dunyo.')).provider, 'openai');
    assert.equal((await tts.getTTSBuffer('Yana bir gap.')).provider, 'openai');
    assert.equal(hits.el, 1, 'ElevenLabs was asked once, not once per sentence');
    const h = await tts.pingElevenLabs().catch(() => ({})); assert.equal(h.elevenlabs?.paused, true);
    // streamed: the first bytes arrive before the provider has finished
    const out = http.createServer((q, s) => { tts.streamTTS('Salom.', s).catch(() => s.end()); });
    await new Promise((r) => out.listen(0, '127.0.0.1', r));
    const r = await fetch(`http://127.0.0.1:${out.address().port}/`);
    assert.equal(r.headers.get('x-tts-provider'), 'openai'); assert.equal(r.headers.get('content-length'), null);
    assert.equal(await r.text(), 'OPENAI'); out.close();
    await sleep(350); elMode = 200;                                                            // cooldown over, ElevenLabs paid again
    assert.equal((await tts.getTTSBuffer('Qayta urinish.')).provider, 'elevenlabs');
    assert.equal((await tts.getTTSBuffer('Davom.')).provider, 'elevenlabs');
  } finally { console.warn = quietLog; console.log = quietInfo; srv.close(); }
});

// ── week 2 backend: time budget for memory lookups, apply_week2.mjs patches ──────────────────────────────────────────────────────────────
import { withBudget } from '../lib/voice/timing.js';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

test('withBudget: a slow lookup gives way to the fallback, still finishes in the background; a fast or failing one behaves', async () => {
  const slow = new Promise((r) => setTimeout(() => r('facts'), 120));
  let late = null;
  const t0 = Date.now();
  assert.deepEqual(await withBudget(slow, 20, [], { onLate: (v) => { late = v; } }), []);
  assert.ok(Date.now() - t0 < 100, 'did not wait for the slow one');
  await sleep(150); assert.equal(late, 'facts', 'the slow result is still delivered to onLate');
  assert.equal(await withBudget(Promise.resolve('fast'), 500, []), 'fast');
  assert.deepEqual(await withBudget(Promise.reject(new Error('db down')), 500, []), []);    // a failing lookup never breaks the turn
  assert.equal(await withBudget(new Promise((r) => setTimeout(() => r('x'), 30)), 0, []), 'x');   // 0 = no limit
});

test('apply_week2.mjs: patches server.js, systemContext.js and brain.js; result is valid JS; running it twice changes nothing more', () => {
  const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wk2-'));
  fs.mkdirSync(path.join(tmp, 'brain'), { recursive: true });
  for (const f of ['server.js', 'brain/brain.js', 'brain/systemContext.js']) fs.copyFileSync(path.join(root, f), path.join(tmp, f));
  const run = () => String(execFileSync('node', [path.join(root, 'apply_week2.mjs')], { cwd: tmp }));
  const first = run(); assert.doesNotMatch(first, /^! /m); assert.match(first, /✓ server\.js/); assert.match(first, /✓ brain\/systemContext\.js/); assert.match(first, /✓ brain\/brain\.js/);
  for (const f of ['server.js', 'brain/brain.js', 'brain/systemContext.js']) execFileSync('node', ['--check', path.join(tmp, f)]);
  const sc = fs.readFileSync(path.join(tmp, 'brain/systemContext.js'), 'utf8');
  assert.match(sc, /withBudget\(__early\.facts, __ms/); assert.match(sc, /VOICE_MEMORY_BUDGET_MS/); assert.match(sc, /voice = false/);
  assert.match(fs.readFileSync(path.join(tmp, 'server.js'), 'utf8'), /if \(guestReady\) await guestReady;/);
  assert.match(fs.readFileSync(path.join(tmp, 'brain/brain.js'), 'utf8'), /voice,   \/\/ week2/);
  const second = run(); assert.doesNotMatch(second, /✓/); assert.match(second, /already applied/);
});

test('apply_week2.mjs: also fits a systemContext.js without the summarizeUsedFacts import (older version of the file)', () => {
  const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wk2c-'));
  fs.mkdirSync(path.join(tmp, 'brain'), { recursive: true });
  for (const f of ['server.js', 'brain/brain.js']) fs.copyFileSync(path.join(root, f), path.join(tmp, f));
  const old = fs.readFileSync(path.join(root, 'brain/systemContext.js'), 'utf8').split('\n').filter((l) => !l.includes('summarizeUsedFacts')).join('\n');
  fs.writeFileSync(path.join(tmp, 'brain/systemContext.js'), old.replace(/\n/g, '\r\n'));            // and with Windows line endings
  const out = String(execFileSync('node', [path.join(root, 'apply_week2.mjs')], { cwd: tmp }));
  assert.doesNotMatch(out, /^! /m); assert.match(out, /✓ brain\/systemContext\.js/);
  execFileSync('node', ['--check', path.join(tmp, 'brain/systemContext.js')]);
  const sc = fs.readFileSync(path.join(tmp, 'brain/systemContext.js'), 'utf8');
  assert.match(sc, /import \{ withBudget \}/); assert.match(sc, /withBudget\(__early\.summary, __ms, ''\)/); assert.ok(sc.includes('\r\n'), 'line endings kept');
});

test('apply_week2.mjs: a runBrainFlow that does not accept lang / voice gets them added (signature and runBrain call), once', () => {
  const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wk2b-'));
  fs.mkdirSync(path.join(tmp, 'brain'), { recursive: true });
  for (const f of ['brain/brain.js', 'brain/systemContext.js']) fs.copyFileSync(path.join(root, f), path.join(tmp, f));
  let s = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
  s = s.replace('{ onToken, onProgress = null, expertMode = false, conversationId, conversation, docRequest = null, lang = null, voice = false } = {}', '{ onToken, expertMode = false, conversationId, conversation, docRequest = null } = {}')
       .replace(': await runBrain({ userId, messages, prisma, image: image ?? null, onToken, workMode, lang, voice });', ': await runBrain({ userId, messages, prisma, image: image ?? null, onToken, workMode });');
  fs.writeFileSync(path.join(tmp, 'server.js'), s);
  const run = () => String(execFileSync('node', [path.join(root, 'apply_week2.mjs')], { cwd: tmp }));
  assert.match(run(), /forwards lang \+ voice/);
  const out = fs.readFileSync(path.join(tmp, 'server.js'), 'utf8');
  assert.match(out, /async function runBrainFlow\(userId, clean, image, \{[^}]*lang = null, voice = false \} = \{\}\)/);
  assert.match(out, /await runBrain\(\{ userId, messages, prisma, image: image \?\? null, onToken, workMode, lang, voice \}\)/);
  execFileSync('node', ['--check', path.join(tmp, 'server.js')]);
  assert.match(run(), /lang \+ voice forwarding — already in place/);
});
