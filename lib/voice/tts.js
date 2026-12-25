// lib/voice/tts.js — voice synthesis adapters. Each factory returns synth({text, signal}) → async iterable of {kind, buf}.
//   loopback    (default) calls SHERZ's own /api/tts per sentence — the voice that already works for Uzbek today (whole sentence, then sent)
//   elevenlabs  streams audio from ElevenLabs while it is generated (first bytes sooner). VOICE_TTS=elevenlabs, VOICE_TTS_VOICE_ID (or ELEVENLABS_VOICE_ID),
//               VOICE_TTS_MODEL (default: ELEVENLABS_MODEL, so live voice and /api/tts are the same model).
//               With OPENAI_API_KEY set it falls back to OpenAI streaming by itself (and skips ElevenLabs for a while after a 402 / timeout).
//               With AZURE_SPEECH_KEY + AZURE_SPEECH_REGION set, Azure Speech is the first backup and OpenAI only the last one.
//   openai      streams raw PCM from OpenAI TTS as it is generated — first sound after ~0.3–0.6 s instead of waiting for the whole file. VOICE_TTS=openai
//               (OPENAI_TTS_MODEL, OPENAI_TTS_VOICE are shared with /api/tts)
import { KIND } from './protocol.js';
import { azureConfig, azureSpeak, AZURE_PCM, speechLang } from '../azureTts.js';
import { detectLanguage } from '../langDetect.js';

/** the language ElevenLabs is told: 'uz' | 'ru' | 'en', or '' when the text does not say. Without it the model guesses for every sentence (short Uzbek ones come out Turkish or English).
 *  A very short sentence with no clear language ("OK.", "Ha.") keeps the language of the one before it. */
export function elevenLang(text, before = '', lock = '') {
  const t = String(text || ''); if (lock) return otherLanguage(t, lock) || lock;
  const l = speechLang(t); if (l !== 'other') return l;
  if (detectLanguage(t).lang === 'en') return 'en';
  return before && t.trim().length < 25 && !/[^\u0000-\u007f\u2010-\u201f\u2026\u02bb\u02bc]/.test(t) ? before : '';
}

/** the chosen language counts for every sentence, except one that is plainly in another language (a translation they asked for) */
function otherLanguage(t, lock) {
  if (/[Ѐ-ӿ]/.test(t) !== (lock === 'ru') && /\p{L}{3}/u.test(t)) { const l = speechLang(t); if (l !== 'other' && l !== lock && (lock === 'ru' || /[Ѐ-ӿ]/.test(t) || detectLanguage(t).confidence >= 0.6)) return l; }
  const d = detectLanguage(t); return d.lang && d.lang !== lock && d.confidence >= 0.8 && t.trim().split(/\s+/).length >= 4 ? d.lang : '';
}
/** who spoke last in live voice, for /api/tts/health */
export const liveSpoke = { who: '' };

const V3UP = /^eleven_v[3-9]/, viaDialogue = new Set();
/** One text → ElevenLabs audio (a fetch Response). v3 / v4 models are told the language. If the normal address does not take the model, the Text to Dialogue address is used from then on. */
export async function elevenFetch({ baseUrl = 'https://api.elevenlabs.io', apiKey, voiceId, model, text, lang = '', format, query = '', settings, headers = {}, signal, fetchImpl = fetch, log = console }) {
  const speak = (dialogue) => fetchImpl(`${baseUrl}/v1/${dialogue ? 'text-to-dialogue' : 'text-to-speech/' + encodeURIComponent(voiceId)}/stream?output_format=${format}${dialogue ? '' : query}`, {
    method: 'POST', signal,
    headers: { 'xi-api-key': apiKey, 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ ...(dialogue ? { inputs: [{ text, voice_id: voiceId }] } : { text, ...(settings ? { voice_settings: settings } : {}) }), model_id: model, ...(lang && V3UP.test(model) ? { language_code: lang } : {}) }),
  });
  if (viaDialogue.has(model)) return speak(true);
  const r = await speak(false); if (r.status !== 400 || !V3UP.test(model)) return r;
  const why = typeof r.text === 'function' ? await r.text().catch(() => '') : '';
  if (!/unsupported_model|text.to.dialogue/i.test(why)) return { ok: false, status: 400, body: null, text: async () => why };
  const d = await speak(true); if (d.ok) { viaDialogue.add(model); log.log?.(`[tts] ${model} speaks through the Text to Dialogue address`); }
  return d;
}

export function loopbackTts({ baseUrl, token, lock = '', fetchImpl = fetch }) {
  let last = '';
  return async function* synth({ text, signal }) {
    const lang = elevenLang(text, last, lock); last = lang || last;
    const r = await fetchImpl(`${baseUrl}/api/tts`, {
      method: 'POST', signal,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({ text, ...(lang ? { lang } : {}) }),
    });
    if (!r.ok) throw new Error(`tts HTTP ${r.status}`);
    const buf = Buffer.from(await r.arrayBuffer());
    liveSpoke.who = 'same as chat (/api/tts)'; if (buf.length) yield { kind: KIND.ENCODED, buf };
  };
}

export function elevenStreamTts({ apiKey, voiceId, model = 'eleven_flash_v2_5', settings, lock = '', own = false, fetchImpl = fetch, baseUrl = 'https://api.elevenlabs.io' }) {
  let last = '';
  return async function* synth({ text, signal }) {
    const lang = elevenLang(text, last, lock); last = lang || last;
    const r = await elevenFetch({ baseUrl, apiKey, voiceId, model, text, lang, settings, format: 'pcm_24000', signal, fetchImpl });
    if (!r.ok || !r.body) throw new Error(`elevenlabs tts HTTP ${r.status}`);
    liveSpoke.who = `ElevenLabs (${model}, ${own ? 'own voice' : 'voice ' + voiceId})`;
    let carry = null;                                              // PCM16 samples are 2 bytes: never split one across two frames
    for await (const part of r.body) {
      let b = Buffer.from(part);
      if (carry) { b = Buffer.concat([carry, b]); carry = null; }
      if (b.length % 2) { carry = b.subarray(b.length - 1); b = b.subarray(0, b.length - 1); }
      if (b.length) yield { kind: KIND.PCM24, buf: b };
    }
  };
}

// OpenAI speech as raw PCM (24 kHz, 16-bit mono = the same format as the ElevenLabs stream): playable from the very first chunk
export function openaiStreamTts({ apiKey, voice = 'nova', model = 'tts-1', fetchImpl = fetch, baseUrl = 'https://api.openai.com' }) {
  return async function* synth({ text, signal }) {
    const r = await fetchImpl(`${String(baseUrl).replace(/\/+$/, '')}/v1/audio/speech`, {
      method: 'POST', signal,
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, voice, input: text, response_format: 'pcm' }),
    });
    if (!r.ok || !r.body) throw new Error(`openai tts HTTP ${r.status}`);
    liveSpoke.who = `OpenAI backup (${model}, ${voice})`;
    let carry = null;
    for await (const part of r.body) {
      let b = Buffer.from(part);
      if (carry) { b = Buffer.concat([carry, b]); carry = null; }
      if (b.length % 2) { carry = b.subarray(b.length - 1); b = b.subarray(0, b.length - 1); }
      if (b.length) yield { kind: KIND.PCM24, buf: b };
    }
  };
}

// Azure Speech as raw PCM, the same 24 kHz 16-bit mono format as the two streams above
export function azureStreamTts({ cfg, fetchImpl = fetch }) {
  return async function* synth({ text, signal }) {
    const { response } = await azureSpeak(text, { cfg, format: AZURE_PCM, fetchImpl, signal });
    if (!response.body) throw new Error('azure tts: empty answer');
    let carry = null;
    for await (const part of response.body) {
      if (signal?.aborted) return;
      let b = Buffer.from(part);
      if (carry) { b = Buffer.concat([carry, b]); carry = null; }
      if (b.length % 2) { carry = b.subarray(b.length - 1); b = b.subarray(0, b.length - 1); }
      if (b.length) yield { kind: KIND.PCM24, buf: b };
    }
  };
}

/** primary, and when it fails BEFORE producing any audio: the backup, and the primary is left alone for cooldownMs (a 402 must not be retried on every sentence) */
export function fallbackTts(primary, backup, { cooldownMs = 10 * 60 * 1000, now = Date.now, log = console } = {}) {
  let downUntil = 0;
  return async function* synth(args) {
    if (now() >= downUntil) {
      let started = false;
      try {
        for await (const c of primary(args)) { started = true; yield c; }
        return;
      } catch (e) {
        if (started || args.signal?.aborted) throw e;                 // half-spoken sentences are not restarted on another voice; an interrupt is not a failure
        downUntil = now() + cooldownMs;
        log.warn?.(`[voice] primary voice failed (${String(e.message).slice(0, 60)}) — backup voice for the next ${Math.round(cooldownMs / 1000)}s`);
      }
    }
    yield* backup(args);
  };
}

// one synth per session (the loopback needs that person's login token)
export function makeSynth({ env = process.env, token, voiceId: ownVoiceId, lang = null, fetchImpl = fetch, log = console }) {
  const lock = String(lang || '').slice(0, 2);
  const chatModel = env.VOICE_TTS_MODEL || env.ELEVENLABS_MODEL || '', settings = (m) => (/^eleven_v[4-9]/.test(m) ? { stability: Number(env.ELEVENLABS_STABILITY || 0.85), similarity_boost: Number(env.ELEVENLABS_SIMILARITY_BOOST || 0.82) } : undefined);      // the same sound as /api/tts
  // the person's own cloned voice (voice-clone feature) always streams from ElevenLabs, with the same model as the chat (it used to stay on eleven_v3). v3 and newer list Uzbek;
  // flash / multilingual v2 do not — override with VOICE_CLONE_MODEL only after listening to the result in Uzbek.
  if (ownVoiceId && env.ELEVENLABS_API_KEY) { const model = env.VOICE_CLONE_MODEL || (V3UP.test(chatModel) ? chatModel : 'eleven_v3'); return withBackup(elevenStreamTts({ apiKey: env.ELEVENLABS_API_KEY, voiceId: ownVoiceId, model, settings: settings(model), lock, own: true, fetchImpl }), env, fetchImpl, log); }
  if (String(env.VOICE_TTS || '').toLowerCase() === 'elevenlabs') {
    const voiceId = env.VOICE_TTS_VOICE_ID || env.ELEVENLABS_VOICE_ID;
    if (env.ELEVENLABS_API_KEY && voiceId) {
      const el = elevenStreamTts({ apiKey: env.ELEVENLABS_API_KEY, voiceId, model: chatModel || undefined, settings: settings(chatModel), lock, fetchImpl });
      return withBackup(el, env, fetchImpl, log);
    }
    log.warn?.('[voice] VOICE_TTS=elevenlabs but ELEVENLABS_API_KEY / VOICE_TTS_VOICE_ID is missing — using the normal /api/tts voice');
  }
  if (String(env.VOICE_TTS || '').toLowerCase() === 'openai') {
    if (env.OPENAI_API_KEY) {
      const az = azureConfig(env), oai = openaiSynthFrom(env, fetchImpl);
      return az ? fallbackTts(oai, azureStreamTts({ cfg: az, fetchImpl }), { log }) : oai;
    }
    log.warn?.('[voice] VOICE_TTS=openai but OPENAI_API_KEY is missing — using the normal /api/tts voice');
  }
  return loopbackTts({ baseUrl: env.VOICE_TTS_BASE_URL || `http://127.0.0.1:${env.PORT || 3000}`, token, lock, fetchImpl });
}

// ElevenLabs first; when it fails: Azure Speech, then OpenAI — whichever of them have keys
function withBackup(primary, env, fetchImpl, log) {
  const cooldownMs = Number(env.TTS_EL_COOLDOWN_MS || 10 * 60 * 1000);
  const az = azureConfig(env), oai = env.OPENAI_API_KEY ? openaiSynthFrom(env, fetchImpl) : null;
  const azure = az ? azureStreamTts({ cfg: az, fetchImpl }) : null;
  const backup = azure && oai ? fallbackTts(azure, oai, { cooldownMs: 30 * 1000, log }) : (azure || oai);
  return backup ? fallbackTts(primary, backup, { cooldownMs, log }) : primary;
}

function openaiSynthFrom(env, fetchImpl) {
  return openaiStreamTts({ apiKey: env.OPENAI_API_KEY, voice: env.OPENAI_TTS_VOICE || 'nova', model: env.OPENAI_TTS_MODEL || 'tts-1', baseUrl: env.OPENAI_BASE_URL || 'https://api.openai.com', fetchImpl });
}
