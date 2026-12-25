// lib/voice/scribeRealtime.js — streaming speech-to-text over ElevenLabs Scribe v2 Realtime (WebSocket).
// Message shapes follow ElevenLabs' public API reference (wss://api.elevenlabs.io/v1/speech-to-text/realtime, header xi-api-key,
// client → {message_type:'input_audio_chunk', audio_base_64, commit, sample_rate}, server → session_started / partial_transcript / committed_transcript / *error).
// `WebSocketImpl` and `url` are injectable so the tests run against a local fake server.
import WebSocket from 'ws';
import { allowedLangs, normLang } from '../stt.js';

const OLDER_MODEL = 'scribe_v2_realtime';

/** Which languages voice mode listens for. Without a list the engine guesses among 90+ languages and often writes Uzbek as Turkish or Kazakh.
 *  STT_LANGS (default uz,ru,en) is the list; the app language leads it. The page also reports "en" for a language it does not know, so "en" alone does not lead.
 *  VOICE_STT_LANG = uz | ru | en … forces the main language; VOICE_STT_LANG=auto returns to guessing. */
export function listenLanguages(env = process.env, appLang = null, lock = false) {
  const forced = String(env.VOICE_STT_LANG || '').trim().toLowerCase();
  if (forced === 'auto') return { language: '', secondary: [] };
  const list = [...allowedLangs(env)], app = normLang(appLang);
  if (lock && !forced && list.includes(app)) return { language: app, secondary: [] };      // chosen in the settings: Uzbek is no longer written down as Russian
  const language = normLang(forced) || (app && app !== 'en' && list.includes(app) ? app : list[0]) || '';
  return { language, secondary: list.filter((l) => l !== language) };
}

const ERROR_TYPES = new Set(['error', 'auth_error', 'quota_exceeded', 'commit_throttled', 'unaccepted_terms', 'rate_limited', 'queue_overflow', 'resource_exhausted',
  'session_time_limit_exceeded', 'input_error', 'invalid_request', 'chunk_size_exceeded', 'insufficient_audio_activity', 'transcriber_error']);
const FATAL_TYPES = new Set(['auth_error', 'quota_exceeded', 'unaccepted_terms']);
const MAX_QUEUED_BYTES = 16000 * 2 * 4;          // audio spoken before the socket is open is kept (≈4 s), older audio is dropped

export function scribeUrl({ url = 'wss://api.elevenlabs.io/v1/speech-to-text/realtime', model = OLDER_MODEL, language = '', secondary = [], silenceSecs = 0.7, strategy = 'vad', keepaliveMs = 5000, keyterms = [] } = {}) {
  const p = new URLSearchParams({ model_id: model, audio_format: 'pcm_16000', commit_strategy: strategy, keepalive_interval_ms: String(keepaliveMs) });
  if (strategy === 'vad') p.set('vad_silence_threshold_secs', String(silenceSecs));
  if (language) { p.set('language_code', language); for (const l of secondary || []) p.append('secondary_languages', l); }   // detection is limited to these
  for (const k of (keyterms || []).slice(0, 40)) if (k) p.append('keyterms', String(k).slice(0, 50));   // "keyterms the model is biased towards" — the person's own names
  return `${url}?${p}`;
}

function connectOnce({ apiKey, onPartial, onCommit, onError, onClose, onReady, WebSocketImpl = WebSocket, ...opts }) {
  if (!apiKey) throw Object.assign(new Error('ELEVENLABS_API_KEY missing'), { code: 'not_configured' });
  const ws = new WebSocketImpl(scribeUrl(opts), { headers: { 'xi-api-key': apiKey } });
  let open = false, closed = false, queued = [], queuedBytes = 0;
  const OPEN = 1;

  const sendChunk = (buf) => ws.send(JSON.stringify({ message_type: 'input_audio_chunk', audio_base_64: buf.toString('base64'), commit: false, sample_rate: 16000 }));

  ws.on('open', () => {
    open = true;
    for (const b of queued) { try { sendChunk(b); } catch { /* socket died: onClose reports it */ } }
    queued = []; queuedBytes = 0;
  });
  ws.on('message', (raw) => {
    let m; try { m = JSON.parse(String(raw)); } catch { return; }
    const t = m?.message_type;
    if (t === 'session_started') onReady?.(m);
    else if (t === 'partial_transcript') onPartial?.(String(m.text || ''));
    else if (t === 'committed_transcript') onCommit?.(String(m.text || ''));
    else if (ERROR_TYPES.has(t)) onError?.({ code: t, message: String(m.error || t), fatal: FATAL_TYPES.has(t) });
  });
  ws.on('error', (e) => { if (!closed) onError?.({ code: 'socket_error', message: String(e?.message || e), fatal: false }); });
  ws.on('close', (code) => { open = false; if (!closed) { closed = true; onClose?.(code); } });

  return {
    send(buf) {
      if (closed || !buf?.length) return;
      if (open && ws.readyState === OPEN) { try { sendChunk(buf); } catch { /* reported by close */ } return; }
      queued.push(buf); queuedBytes += buf.length;
      while (queuedBytes > MAX_QUEUED_BYTES && queued.length > 1) queuedBytes -= queued.shift().length;
    },
    close() { if (closed) return; closed = true; try { ws.close(); } catch { /* already gone */ } },
    get isOpen() { return open && !closed; },
  };
}

// Same as connectOnce, with a safety net: a session that is refused before it ever starts is opened again with simpler settings
// (without the personal words → the older model → without the extra languages). An unsupported option must never cost the person their voice.
export function connectScribe(args) {
  const steps = [args];
  if (args?.keyterms?.length) steps.push({ ...args, keyterms: [] });
  if (args?.model && args.model !== OLDER_MODEL) steps.push({ ...args, keyterms: [], model: OLDER_MODEL });
  if (args?.language && args?.secondary?.length) steps.push({ ...args, keyterms: [], model: OLDER_MODEL, secondary: [] });
  let step = 0, ready = false, closedByCaller = false, cur;
  const early = []; let earlyBytes = 0;                       // audio sent before the engine said "ready" (replayed on the next try)
  const open = (n) => {
    const a = steps[n], mine = () => step === n && !closedByCaller;
    const next = () => { step = n + 1; try { cur.close(); } catch { /* gone */ } cur = open(step); for (const b of early) cur.send(b); };
    const more = () => !ready && n + 1 < steps.length;
    return connectOnce({
      ...a,
      onReady: (m) => { if (!mine()) return; ready = true; early.length = 0; a.onReady?.(m, { model: a.model || OLDER_MODEL, language: a.language || '', secondary: a.secondary || [] }); },
      onError: (e) => { if (!mine()) return; if (more() && !e.fatal) return next(); a.onError?.(e); },
      onClose: (c) => { if (!mine()) return; if (more()) return next(); a.onClose?.(c); },
    });
  };
  cur = open(0);
  return {
    send(buf) { if (!ready && buf?.length && earlyBytes < 16000 * 2 * 4) { early.push(buf); earlyBytes += buf.length; } cur.send(buf); },
    close() { closedByCaller = true; cur.close(); },
    get isOpen() { return cur.isOpen; },
  };
}
