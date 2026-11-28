// lib/voiceClone/service.js — "SHERZ speaks in a voice the person gives it".
//   rules: ONE CLONE PER ACCOUNT (the main rule); the network address (IP, stored only as a keyed hash) is only a backup abuse signal — a small cap per address, so shared networks still work; a recorded consent, the recording is never stored,
//          the ElevenLabs voice id never leaves the server, and the person can delete the clone (which deletes it at ElevenLabs too).
import crypto from 'node:crypto';

export const CONSENT_VERSION = 'v1';
export const LIMITS = { minBytes: 30_000, maxBytes: 12 * 1024 * 1024, minSeconds: 15, maxSeconds: 300, nameMax: 40, perIpDefault: 3, pendingStaleMs: 10 * 60 * 1000, voiceCacheMs: 60 * 1000 };

export class CloneError extends Error {
  constructor(code, status = 400, message) { super(message || code); this.code = code; this.status = status; }
}

// "::ffff:1.2.3.4" → "1.2.3.4"; IPv6 → its /64 (one home = one prefix, so a person cannot get a fresh "address" by rotating the last 64 bits)
export function normalizeIp(ip) {
  let s = String(ip || '').trim().toLowerCase();
  if (s.startsWith('::ffff:') && s.includes('.')) s = s.slice(7);
  if (s.includes(':') && !s.includes('.')) {
    const [head, tail = ''] = s.split('::');
    const a = head ? head.split(':') : [], b = tail ? tail.split(':') : [];
    const full = [...a, ...Array(Math.max(0, 8 - a.length - b.length)).fill('0'), ...b].map((x) => x.padStart(4, '0'));
    return full.slice(0, 4).join(':') + '::/64';
  }
  return s;
}
export const hashIp = (ip, secret) => crypto.createHmac('sha256', String(secret || '')).update(normalizeIp(ip)).digest('hex');

// what the file really is (the declared type is not trusted)
export function sniffAudio(b) {
  if (!Buffer.isBuffer(b) || b.length < 12) return null;
  const s4 = b.toString('latin1', 0, 4);
  if (s4 === 'RIFF' && b.toString('latin1', 8, 12) === 'WAVE') return { ext: 'wav', mime: 'audio/wav' };
  if (s4 === 'OggS') return { ext: 'ogg', mime: 'audio/ogg' };
  if (s4 === 'fLaC') return { ext: 'flac', mime: 'audio/flac' };
  if (s4.startsWith('ID3') || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0)) return { ext: 'mp3', mime: 'audio/mpeg' };
  if (b.toString('latin1', 4, 8) === 'ftyp') return { ext: 'm4a', mime: 'audio/mp4' };
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return { ext: 'webm', mime: 'audio/webm' };
  return null;
}
// seconds for plain PCM WAV (other formats: the browser checked, ElevenLabs checks again)
export function wavSeconds(b) {
  try {
    let p = 12, rate = 0, ch = 0, bits = 0;
    while (p + 8 <= b.length) {
      const id = b.toString('latin1', p, p + 4), size = b.readUInt32LE(p + 4);
      if (id === 'fmt ') { ch = b.readUInt16LE(p + 10); rate = b.readUInt32LE(p + 12); bits = b.readUInt16LE(p + 22); }
      if (id === 'data') { const bytes = Math.min(size, b.length - p - 8); return rate && ch && bits ? bytes / (rate * ch * (bits / 8)) : null; }
      p += 8 + size + (size % 2);
    }
  } catch { /* not a clean wav */ }
  return null;
}

export function createVoiceCloneService({ store, eleven, env = process.env, secret, now = Date.now, log = console }) {
  const configured = () => !!(eleven && env.ELEVENLABS_API_KEY);
  const cache = new Map();                                   // userId → { at, voiceId }
  const perIp = Math.max(1, parseInt(env.VOICE_CLONE_PER_IP, 10) || LIMITS.perIpDefault);   // backup signal only: how many accounts may clone from one address

  async function status(userId) {
    const row = await store.findByUser(userId);
    return { available: configured(), has: !!row && row.status === 'ready', pending: !!row && row.status === 'pending', name: row?.name || null, active: !!row?.active, createdAt: row?.createdAt || null };
  }

  async function create({ userId, ip, name, audio, consent }) {
    if (!configured()) throw new CloneError('not_configured', 503);
    if (consent !== CONSENT_VERSION) throw new CloneError('consent_required', 400);
    const clean = String(name || '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, LIMITS.nameMax) || 'My voice';
    if (!Buffer.isBuffer(audio) || audio.length < LIMITS.minBytes) throw new CloneError('audio_too_short', 400);
    if (audio.length > LIMITS.maxBytes) throw new CloneError('audio_too_large', 413);
    const kind = sniffAudio(audio); if (!kind) throw new CloneError('audio_invalid', 415);
    if (kind.ext === 'wav') { const s = wavSeconds(audio); if (s != null && s < LIMITS.minSeconds) throw new CloneError('audio_too_short', 400); if (s != null && s > LIMITS.maxSeconds) throw new CloneError('audio_too_long', 400); }

    await store.purgeStale(new Date(now() - LIMITS.pendingStaleMs));            // a crashed attempt must not hold the slot forever
    if (await store.findByUser(userId)) throw new CloneError('already_have', 409);   // the main rule: one per account
    const ipHash = hashIp(ip, secret);
    if ((await store.countByIp(ipHash)) >= perIp) throw new CloneError('ip_limit', 409);   // backup signal: many accounts from one address
    const slot = await store.reserve({ userId, ipHash, name: clean, consentVersion: CONSENT_VERSION });   // throws already_have if two attempts of one account race
    let voiceId;
    try {
      voiceId = await eleven.addVoice({ name: `SHERZ · ${clean}`, audio, filename: `sample.${kind.ext}`, mime: kind.mime });
    } catch (e) {
      await store.release(slot.id).catch(() => {});                              // the attempt did not happen: give the slot back
      log.warn?.(`[voice-clone] provider refused: ${e.message}`);
      throw new CloneError('provider_rejected', e.status === 401 || e.status === 403 ? 502 : 422);
    }
    await store.ready(slot.id, voiceId);
    cache.delete(userId);
    return status(userId);
  }

  async function setActive(userId, on) {
    const row = await store.findByUser(userId);
    if (!row || row.status !== 'ready') throw new CloneError('no_clone', 404);
    await store.setActive(row.id, !!on); cache.delete(userId);
    return status(userId);
  }

  async function remove(userId) {
    const row = await store.findByUser(userId);
    if (!row) return status(userId);
    if (row.voiceId && configured()) { try { await eleven.deleteVoice(row.voiceId); } catch (e) { log.warn?.(`[voice-clone] could not delete the remote voice: ${e.message}`); throw new CloneError('provider_error', 502); } }
    await store.release(row.id); cache.delete(userId);
    return status(userId);
  }

  // the voice the real-time pipeline should speak with for this person (null = SHERZ's normal voice). Cached briefly: it is read at every session start.
  async function voiceFor(userId) {
    const hit = cache.get(userId);
    if (hit && now() - hit.at < LIMITS.voiceCacheMs) return hit.voiceId;
    let voiceId = null;
    try { const row = await store.findByUser(userId); if (row && row.status === 'ready' && row.active && row.voiceId && configured()) voiceId = row.voiceId; }
    catch (e) { log.warn?.(`[voice-clone] lookup failed: ${e.message}`); return null; }
    cache.set(userId, { at: now(), voiceId });
    return voiceId;
  }

  return { status, create, setActive, remove, voiceFor, configured };
}

// Prisma adapter — the unique index on userId is what makes "one per account" race-proof; ipHash is a plain index (counted, not unique)
export function prismaVoiceCloneStore(prisma) {
  const m = () => prisma.voiceClone;
  return {
    findByUser: (userId) => m().findUnique({ where: { userId } }),
    countByIp: (ipHash) => m().count({ where: { ipHash } }),
    purgeStale: (before) => m().deleteMany({ where: { status: 'pending', createdAt: { lt: before } } }),
    async reserve({ userId, ipHash, name, consentVersion }) {
      try { return await m().create({ data: { userId, ipHash, name, consentVersion, status: 'pending' } }); }
      catch (e) {
        if (e?.code === 'P2002') throw new CloneError('already_have', 409);
        throw e;
      }
    },
    ready: (id, voiceId) => m().update({ where: { id }, data: { voiceId, status: 'ready' } }),
    setActive: (id, active) => m().update({ where: { id }, data: { active } }),
    release: (id) => m().delete({ where: { id } }),
  };
}
