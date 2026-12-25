import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';

test('one voice: a short ElevenLabs problem is retried in the same voice; only a real outage uses the backup, which is a similar (female) voice', async () => {
  const seen = []; let plan = [];
  const srv = http.createServer((req, res) => {
    let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => {
      if (req.url.startsWith('/v1/text-to-speech/')) {
        const s = plan.length ? plan.shift() : 200; seen.push('el' + s);
        if (s === 'hang') return;                                              // never answers
        res.writeHead(s); return res.end(s === 200 ? 'EL' : '{"detail":{"code":"x"}}');
      }
      seen.push('oai:' + JSON.parse(b).voice); res.writeHead(200, { 'Content-Type': 'audio/mpeg' }); res.end('OA');
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${srv.address().port}`;
  const before = { ...process.env }, log = console.log, warn = console.warn; console.log = () => {}; console.warn = () => {};
  Object.assign(process.env, { ELEVENLABS_API_KEY: 'k', ELEVENLABS_MODEL: 'eleven_v4_turbo', OPENAI_API_KEY: 'sk', ELEVENLABS_BASE_URL: base, OPENAI_BASE_URL: base, ELEVENLABS_TIMEOUT_MS: '200' });
  for (const k of ['OPENAI_TTS_VOICE', 'AZURE_SPEECH_KEY', 'AZURE_SPEECH_REGION', 'TTS_FORCE_BACKUP']) delete process.env[k];
  try {
    const tts = await import('../services/tts.js?steady=' + Date.now());
    const run = async (p) => { plan = p; seen.length = 0; tts.resetTTSBreaker(); return (await tts.getTTSBuffer('Salom.')).provider; };
    assert.equal(await run([429]), 'elevenlabs'); assert.deepEqual(seen, ['el429', 'el200']);
    assert.equal(await run([503, 429]), 'elevenlabs'); assert.equal(seen.length, 3);
    assert.equal(await run(['hang']), 'elevenlabs'); assert.deepEqual(seen, ['elhang', 'el200']);
    assert.equal(await run([500, 500, 500]), 'openai'); assert.deepEqual(seen, ['el500', 'el500', 'el500', 'oai:nova']);
    assert.equal(await run([402]), 'openai'); assert.deepEqual(seen, ['el402', 'oai:nova'], 'a plan problem is not retried');
  } finally {
    console.log = log; console.warn = warn; srv.closeAllConnections(); srv.close();
    for (const k of Object.keys(process.env)) if (!(k in before)) delete process.env[k];
    Object.assign(process.env, before);
  }
});
test('voice mode: connects while the microphone opens, and an early goodbye never leaves the microphone on', () => {
  const vm = fs.readFileSync(new URL('../public/voice-mode.js', import.meta.url), 'utf8'), open = vm.slice(vm.indexOf('async function open(opts)'), vm.indexOf('async function unlockAudio'));
  assert.ok(open.indexOf('connect();') > 0 && open.indexOf('connect();') < open.indexOf('getUserMedia'));
  assert.match(open, /if \(!S\.active\) \{ stream\.getTracks\(\)/);
});
