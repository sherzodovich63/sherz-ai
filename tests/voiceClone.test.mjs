// tests/voiceClone.test.mjs — custom voice: limits, consent, safety of the stored data, routing into the live voice pipeline
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import multer from 'multer';
import { createVoiceCloneService, CloneError, normalizeIp, hashIp, sniffAudio, wavSeconds, CONSENT_VERSION } from '../lib/voiceClone/service.js';
import { createElevenVoices } from '../lib/voiceClone/eleven.js';
import { voiceCloneRouter } from '../routes/voiceClone.js';
import { makeSynth } from '../lib/voice/tts.js';

const quiet = { warn() {}, info() {}, error() {} };
function wav(seconds, rate = 16000) { const n = Math.floor(seconds * rate), b = Buffer.alloc(44 + n * 2); b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40); return b; }

// in-memory store: unique on userId (like the database), ipHash is counted
function memStore() {
  const rows = []; let n = 0;
  return {
    rows,
    findByUser: async (userId) => rows.find((r) => r.userId === userId) || null,
    countByIp: async (ipHash) => rows.filter((r) => r.ipHash === ipHash).length,
    purgeStale: async (before) => { for (let i = rows.length - 1; i >= 0; i--) if (rows[i].status === 'pending' && rows[i].createdAt < before) rows.splice(i, 1); },
    reserve: async ({ userId, ipHash, name, consentVersion }) => {
      if (rows.some((r) => r.userId === userId)) throw new CloneError('already_have', 409);
      const row = { id: 'r' + ++n, userId, ipHash, name, consentVersion, status: 'pending', active: true, voiceId: null, createdAt: new Date() };
      rows.push(row); return row;
    },
    ready: async (id, voiceId) => { Object.assign(rows.find((r) => r.id === id), { voiceId, status: 'ready' }); },
    setActive: async (id, active) => { rows.find((r) => r.id === id).active = active; },
    release: async (id) => { const i = rows.findIndex((r) => r.id === id); if (i >= 0) rows.splice(i, 1); },
  };
}
function rig(over = {}) {
  const store = memStore(); const calls = { add: [], del: [] };
  const eleven = over.eleven || { addVoice: async (a) => { calls.add.push(a); return 'voice_' + calls.add.length; }, deleteVoice: async (id) => { calls.del.push(id); } };
  const svc = createVoiceCloneService({ store, eleven, env: { ELEVENLABS_API_KEY: 'k' }, secret: 's3cret', log: quiet, now: over.now });
  return { store, calls, svc };
}
const GOOD = { name: 'Mom', audio: wav(40), consent: CONSENT_VERSION };

test('ip: IPv4-mapped and IPv6 addresses collapse to one stable key; the stored value is a keyed hash', () => {
  assert.equal(normalizeIp('::ffff:1.2.3.4'), '1.2.3.4');
  assert.equal(normalizeIp('2001:db8:1:2:aaaa:bbbb:cccc:dddd'), normalizeIp('2001:db8:1:2:1:2:3:4'));
  assert.notEqual(normalizeIp('2001:db8:1:2::1'), normalizeIp('2001:db8:1:3::1'));
  assert.equal(hashIp('1.2.3.4', 'a'), hashIp('::ffff:1.2.3.4', 'a'));
  assert.notEqual(hashIp('1.2.3.4', 'a'), hashIp('1.2.3.4', 'b'));
  assert.ok(!hashIp('1.2.3.4', 'a').includes('1.2.3.4'));
});

test('audio: the real file type is detected, wav length is read', () => {
  assert.equal(sniffAudio(wav(1)).ext, 'wav');
  assert.equal(sniffAudio(Buffer.concat([Buffer.from('ID3'), Buffer.alloc(20)])).ext, 'mp3');
  assert.equal(sniffAudio(Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(20)])).ext, 'webm');
  assert.equal(sniffAudio(Buffer.from('<?php echo 1; ?> definitely not audio')), null);
  assert.ok(Math.abs(wavSeconds(wav(42)) - 42) < 0.01);
});

test('create: consent is required, the recording must be real audio of enough length', async () => {
  const { svc, calls } = rig();
  await assert.rejects(svc.create({ userId: 'u1', ip: '1.1.1.1', ...GOOD, consent: undefined }), { code: 'consent_required' });
  await assert.rejects(svc.create({ userId: 'u1', ip: '1.1.1.1', ...GOOD, audio: Buffer.alloc(100000, 7) }), { code: 'audio_invalid' });
  await assert.rejects(svc.create({ userId: 'u1', ip: '1.1.1.1', ...GOOD, audio: wav(5) }), { code: 'audio_too_short' });
  await assert.rejects(svc.create({ userId: 'u1', ip: '1.1.1.1', ...GOOD, audio: Buffer.alloc(13 * 1024 * 1024) }), { code: 'audio_too_large' });
  assert.equal(calls.add.length, 0, 'nothing reached the provider');
});

test('create: one clone per account (main rule); the address is only a backup cap, so a shared network still works; the status never contains the voice id', async () => {
  const { svc, calls, store } = rig();
  const s = await svc.create({ userId: 'u1', ip: '5.5.5.5', ...GOOD });
  assert.deepEqual([s.has, s.name, s.active], [true, 'Mom', true]);
  assert.ok(!JSON.stringify(s).includes('voice_1'));
  await svc.create({ userId: 'u2', ip: '::ffff:5.5.5.5', ...GOOD });                                                // same address, other account: allowed
  await svc.create({ userId: 'u3', ip: '5.5.5.5', ...GOOD });
  await assert.rejects(svc.create({ userId: 'u4', ip: '5.5.5.5', ...GOOD }), { code: 'ip_limit' });                 // the 4th account from one address: backup cap
  await assert.rejects(svc.create({ userId: 'u1', ip: '6.6.6.6', ...GOOD }), { code: 'already_have' });             // same account, other address: the main rule
  assert.equal(calls.add.length, 3);
  assert.ok(!JSON.stringify(store.rows).includes('5.5.5.5'), 'the raw address is not stored');
  assert.equal(calls.add[0].name, 'SHERZ · Mom'); assert.equal(calls.add[0].filename, 'sample.wav');
});

test('create: two simultaneous attempts from one account → exactly one succeeds', async () => {
  const { svc, calls } = rig({ eleven: { addVoice: async () => { await new Promise((r) => setTimeout(r, 20)); return 'v'; }, deleteVoice: async () => {} } });
  const res = await Promise.allSettled([svc.create({ userId: 'a', ip: '9.9.9.9', ...GOOD }), svc.create({ userId: 'a', ip: '9.9.9.8', ...GOOD })]);
  assert.deepEqual(res.map((r) => r.status).sort(), ['fulfilled', 'rejected']);
  assert.equal(res.find((r) => r.status === 'rejected').reason.code, 'already_have');
});

test('create: when the provider refuses, the slot is given back so the person can try again', async () => {
  let fail = true;
  const { svc, store } = rig({ eleven: { addVoice: async () => { if (fail) { const e = new Error('bad sample'); e.status = 422; throw e; } return 'v'; }, deleteVoice: async () => {} } });
  await assert.rejects(svc.create({ userId: 'u1', ip: '2.2.2.2', ...GOOD }), { code: 'provider_rejected' });
  assert.equal(store.rows.length, 0);
  fail = false;
  assert.equal((await svc.create({ userId: 'u1', ip: '2.2.2.2', ...GOOD })).has, true);
});

test('create: an abandoned half-finished attempt does not block the address or the account forever', async () => {
  let t = 1_000_000; const { svc, store } = rig({ now: () => t });
  await store.reserve({ userId: 'ghost', ipHash: hashIp('3.3.3.3', 's3cret'), name: 'x', consentVersion: 'v1' });   // a crashed attempt
  store.rows[0].createdAt = new Date(t - 11 * 60 * 1000);
  assert.equal((await svc.create({ userId: 'u1', ip: '3.3.3.3', ...GOOD })).has, true);
});

test('voiceFor: only a ready, switched-on clone is used; switching off or deleting returns SHERZ to its normal voice; delete also removes it at the provider', async () => {
  let t = 0; const { svc, calls } = rig({ now: () => t });
  assert.equal(await svc.voiceFor('u1'), null);
  await svc.create({ userId: 'u1', ip: '4.4.4.4', ...GOOD });
  assert.equal(await svc.voiceFor('u1'), 'voice_1');
  await svc.setActive('u1', false); assert.equal(await svc.voiceFor('u1'), null);
  await svc.setActive('u1', true); assert.equal(await svc.voiceFor('u1'), 'voice_1');
  const after = await svc.remove('u1');
  assert.deepEqual(calls.del, ['voice_1']); assert.equal(after.has, false); assert.equal(await svc.voiceFor('u1'), null);
  assert.equal((await svc.create({ userId: 'u1', ip: '4.4.4.4', ...GOOD })).has, true, 'deleting frees the slot');
});

test('provider client: multipart request with the key, the file and the name; returns the voice id', async () => {
  let seen;
  const fetchImpl = async (url, init) => { seen = { url, init }; return { ok: true, status: 200, text: async () => JSON.stringify({ voice_id: 'abc', requires_verification: false }) }; };
  const el = createElevenVoices({ apiKey: 'KEY', fetchImpl });
  assert.equal(await el.addVoice({ name: 'SHERZ · Mom', audio: wav(1), filename: 'sample.wav', mime: 'audio/wav' }), 'abc');
  assert.equal(seen.url, 'https://api.elevenlabs.io/v1/voices/add'); assert.equal(seen.init.headers['xi-api-key'], 'KEY');
  assert.equal(seen.init.body.get('name'), 'SHERZ · Mom'); assert.equal(seen.init.body.get('files').name, 'sample.wav');
  const bad = createElevenVoices({ apiKey: 'K', fetchImpl: async () => ({ ok: false, status: 422, text: async () => JSON.stringify({ detail: [{ msg: 'too short' }] }) }) });
  await assert.rejects(bad.addVoice({ name: 'x', audio: wav(1), filename: 's.wav', mime: 'audio/wav' }), /too short/);
});

test('routing: a cloned voice speaks through ElevenLabs with the v3 model (Uzbek); without one SHERZ keeps its normal voice', async () => {
  const urls = []; const fetchImpl = async (u, init) => { urls.push({ u, body: JSON.parse(init.body) }); return { ok: true, status: 200, body: (async function* () { yield Buffer.from([1, 2]); })() }; };
  const env = { ELEVENLABS_API_KEY: 'k' };
  const own = makeSynth({ env, token: 't', voiceId: 'VOICE9', fetchImpl });
  for await (const _ of own({ text: 'Salom' })) { /* drain */ }
  assert.match(urls[0].u, /text-to-speech\/VOICE9\/stream/); assert.equal(urls[0].body.model_id, 'eleven_v3');
  const normal = makeSynth({ env, token: 't', fetchImpl: async (u) => { urls.push({ u }); return { ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(4) }; } });
  for await (const _ of normal({ text: 'Salom' })) { /* drain */ }
  assert.match(urls[1].u, /\/api\/tts$/);
});

// ───────── http: auth, guests, multipart ─────────
async function web(env = {}) {
  const { svc } = rig();
  const app = express();
  app.use('/api/voice-clone', voiceCloneRouter({ service: svc, upload: multer({ storage: multer.memoryStorage() }), env, verifyToken: async (t) => (t === 'good' ? { id: 'u1' } : t === 'guest' ? { id: 'guest_7' } : null) }));
  const server = http.createServer(app); await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}/api/voice-clone`;
  return { base, svc, close: () => server.close() };
}
const form = (audio, extra = {}) => { const fd = new FormData(); fd.append('name', 'Mom'); fd.append('consent', extra.consent ?? CONSENT_VERSION); fd.append('audio', new Blob([audio], { type: 'audio/wav' }), 'a.wav'); return fd; };

test('http: login is required, guests are refused, a signed-in person can create, see status and delete', async () => {
  const w = await web();
  assert.equal((await fetch(`${w.base}/status`)).status, 401);
  const g = await fetch(`${w.base}/status`, { headers: { Authorization: 'Bearer guest' } });
  assert.equal(g.status, 403); assert.equal((await g.json()).error, 'account_required');
  const H = { Authorization: 'Bearer good' };
  const made = await (await fetch(`${w.base}/create`, { method: 'POST', headers: H, body: form(wav(40)) })).json();
  assert.equal(made.ok, true); assert.equal(made.has, true); assert.ok(!JSON.stringify(made).includes('voice_'));
  assert.equal((await (await fetch(`${w.base}/status`, { headers: H })).json()).name, 'Mom');
  const noConsent = await fetch(`${w.base}/create`, { method: 'POST', headers: H, body: form(wav(40), { consent: 'no' }) });
  assert.equal((await noConsent.json()).error, 'consent_required');
  assert.equal((await (await fetch(`${w.base}`, { method: 'DELETE', headers: H })).json()).has, false);
  w.close();
});

test('http: guests may be allowed by an explicit switch; the 7th attempt in an hour from one address is slowed', async () => {
  const w = await web({ VOICE_CLONE_ALLOW_GUESTS: '1' });
  assert.equal((await fetch(`${w.base}/status`, { headers: { Authorization: 'Bearer guest' } })).status, 200);
  let last; for (let i = 0; i < 7; i++) last = await fetch(`${w.base}/create`, { method: 'POST', headers: { Authorization: 'Bearer good' }, body: form(wav(5)) });
  assert.equal(last.status, 429);
  w.close();
});
