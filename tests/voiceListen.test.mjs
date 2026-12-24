import test from 'node:test';
import assert from 'node:assert/strict';
import { WebSocketServer } from 'ws';
import { connectScribe, scribeUrl, listenLanguages } from '../lib/voice/scribeRealtime.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('voice mode listens only for the languages SHERZ is used in, never for "any language"', () => {
  assert.deepEqual(listenLanguages({}, 'uz'), { language: 'uz', secondary: ['ru', 'en'] });
  assert.deepEqual(listenLanguages({}, 'ru-RU'), { language: 'ru', secondary: ['uz', 'en'] });
  assert.deepEqual(listenLanguages({}, 'en'), { language: 'uz', secondary: ['ru', 'en'] });      // English is also what the page says when it does not know
  assert.deepEqual(listenLanguages({}, null), { language: 'uz', secondary: ['ru', 'en'] });
  assert.deepEqual(listenLanguages({ VOICE_STT_LANG: 'en' }, 'uz'), { language: 'en', secondary: ['uz', 'ru'] });
  assert.deepEqual(listenLanguages({ STT_LANGS: 'en,de' }, 'en'), { language: 'en', secondary: ['de'] });
  assert.deepEqual(listenLanguages({ VOICE_STT_LANG: 'auto' }, 'uz'), { language: '', secondary: [] });   // the old behaviour, on request
});

test('scribe url: the main language and one parameter per further language', () => {
  const u = new URL(scribeUrl({ language: 'uz', secondary: ['ru', 'en'] }));
  assert.equal(u.searchParams.get('language_code'), 'uz');
  assert.deepEqual(u.searchParams.getAll('secondary_languages'), ['ru', 'en']);
  assert.ok(!scribeUrl({ secondary: ['ru'] }).includes('secondary_languages'));                   // only together with a main language
});

async function engine(refuse, how = 'close') {
  const wss = new WebSocketServer({ port: 0 }); await new Promise((r) => wss.on('listening', r));
  const urls = [], chunks = [];
  wss.on('connection', (ws, req) => {
    const u = new URL(req.url, 'ws://x'); urls.push(u.searchParams);
    if (refuse(u.searchParams)) { if (how === 'message') ws.send(JSON.stringify({ message_type: 'invalid_request', error: 'no' })); ws.close(1008); return; }
    ws.send(JSON.stringify({ message_type: 'session_started' }));
    ws.on('message', (raw) => { chunks.push(JSON.parse(String(raw))); ws.send(JSON.stringify({ message_type: 'committed_transcript', text: 'Salom' })); });
  });
  return { wss, urls, chunks, url: `ws://127.0.0.1:${wss.address().port}/x` };
}
const args = { apiKey: 'k', model: 'scribe_v3_live', language: 'uz', secondary: ['ru', 'en'], keyterms: ['Dilnoza'] };

for (const how of ['close', 'message']) test(`a refused new model falls back to the older one, keeps the languages and loses no audio (${how})`, async () => {
  const e = await engine((p) => p.get('model_id') === 'scribe_v3_live', how);
  const got = { ready: [], commit: [], err: 0, close: 0 };
  const c = connectScribe({ ...args, url: e.url, onReady: (m, used) => got.ready.push(used.model), onCommit: (t) => got.commit.push(t), onError: () => got.err++, onClose: () => got.close++ });
  c.send(Buffer.from([1, 2, 3, 4])); await sleep(500);
  assert.deepEqual(e.urls.map((p) => p.get('model_id')), ['scribe_v3_live', 'scribe_v3_live', 'scribe_v2_realtime']);
  assert.deepEqual(e.urls.at(-1).getAll('secondary_languages'), ['ru', 'en']);
  assert.deepEqual(got, { ready: ['scribe_v2_realtime'], commit: ['Salom'], err: 0, close: 0 });
  assert.equal(e.chunks.length, 1);
  c.close(); e.wss.close();
});

test('an engine that refuses everything is reported once, not retried forever', async () => {
  const e = await engine(() => true); let closes = 0;
  const c = connectScribe({ ...args, url: e.url, onClose: () => closes++ });
  await sleep(500);
  assert.equal(e.urls.length, 4); assert.equal(closes, 1); assert.equal(e.urls.at(-1).get('language_code'), 'uz');
  c.close(); e.wss.close();
});

test('a wrong key is reported at once, without trying the other settings', async () => {
  const wss = new WebSocketServer({ port: 0 }); await new Promise((r) => wss.on('listening', r)); let n = 0; const errs = [];
  wss.on('connection', (ws) => { n++; ws.send(JSON.stringify({ message_type: 'auth_error', error: 'bad key' })); });
  const c = connectScribe({ ...args, url: `ws://127.0.0.1:${wss.address().port}/x`, onError: (x) => errs.push(x) });
  await sleep(200); assert.equal(n, 1); assert.equal(errs[0].fatal, true); c.close(); wss.close();
});
