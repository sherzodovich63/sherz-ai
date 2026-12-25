// lib/voice/gateway.js — the /ws/voice WebSocket: login, one session per person, limits, heartbeat, and routing to a voice engine.
// attachVoiceGateway(httpServer, deps) — deps: { verifyToken(token) → {id}|null, runTurn, onInterrupted?, warm?, getVoice?, getInstructions?, prepareConversation?, saveTurn? (speech-to-speech engine), env?, logger?, engineName?, createEngine? }
//   runTurn({userId, text, conversationId, lang, onToken, signal}) → {said, conversationId}   (server.js wires this to SHERZ's real brain)
import { WebSocketServer } from 'ws';
import { randomUUID } from 'node:crypto';
import { createEngine as defaultCreateEngine } from './engines/index.js';
import { makeSynth } from './tts.js';
import { createStats } from './metrics.js';
import { MAX_MIC_FRAME, parseJson, packAudio } from './protocol.js';

const LOCAL = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;

export function originAllowed(req, env = process.env) {
  const origin = req.headers.origin;
  if (!origin || origin === 'null') return true;                   // native apps (Capacitor / Electron / tools) send none or "null" — the login token is the real gate
  let host; try { host = new URL(origin).host; } catch { return false; }
  if (host === req.headers.host || LOCAL.test(host)) return true;
  const extra = String(env.VOICE_ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
  return extra.includes(origin) || extra.includes(host) || /^(capacitor|ionic|app):\/\//.test(origin);
}

export function attachVoiceGateway(server, deps) {
  const env = deps.env || process.env;
  const log = deps.logger || console;
  const path = deps.path || '/ws/voice';
  const makeEngine = deps.createEngine || defaultCreateEngine;
  const maxMs = Number(env.VOICE_MAX_MIN || 30) * 60000;
  const idleMs = Number(env.VOICE_IDLE_S || 180) * 1000;
  const maxSessions = Number(env.VOICE_MAX_SESSIONS || 50);
  const stats = createStats();
  let metricCount = 0;
  const sessions = new Map();                                      // userId → session (one live voice session per person)

  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MIC_FRAME + 1024, perMessageDeflate: false });

  server.on('upgrade', (req, socket, head) => {
    let pathname = '';
    try { pathname = new URL(req.url, 'http://x').pathname; } catch { return; }
    if (pathname !== path) return;                                 // not ours: other upgrade handlers (if any) deal with it
    if (!originAllowed(req, env)) { socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'); socket.destroy(); return; }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  });

  wss.on('connection', (ws) => {
    let session = null, engine = null, authTimer = null, beat = null, limitTimer = null, idleTimer = null, alive = true, ended = false;

    const sendJson = (o) => { if (ws.readyState === 1) { try { ws.send(JSON.stringify(o)); } catch { /* closing */ } } };
    const end = (reason, code = 1000) => {
      if (ended) return; ended = true;
      clearTimeout(authTimer); clearTimeout(limitTimer); clearTimeout(idleTimer); clearInterval(beat);
      try { engine?.close(); } catch { /* ok */ }
      if (session && sessions.get(session.userId) === session) sessions.delete(session.userId);
      if (session) log.info?.(`[voice] session ${session.id} closed (${reason}) after ${Math.round((Date.now() - session.startedAt) / 1000)}s, ${session.turns} turns`);
      try { ws.close(code, String(reason).slice(0, 100)); } catch { /* ok */ }
    };

    authTimer = setTimeout(() => end('no_hello', 1008), 8000);

    ws.on('pong', () => { alive = true; });
    ws.on('close', () => end('client_closed'));
    ws.on('error', () => end('socket_error', 1011));

    ws.on('message', async (data, isBinary) => {
      if (ended) return;
      if (isBinary) {                                              // microphone audio
        if (!engine || data.length > MAX_MIC_FRAME) return;
        engine.pushAudio(Buffer.isBuffer(data) ? data : Buffer.from(data));
        return;
      }
      const m = parseJson(data);
      if (!m) return end('bad_message', 1008);

      if (!session) {                                              // the very first message must be a login
        if (m.type !== 'hello') return end('hello_required', 1008);
        clearTimeout(authTimer);
        let user = null;
        try { user = await deps.verifyToken(String(m.token || '')); } catch { user = null; }
        if (!user?.id) { sendJson({ type: 'error', code: 'unauthorized', fatal: true }); return end('unauthorized', 1008); }
        if (ended) return;
        if (!sessions.has(user.id) && sessions.size >= maxSessions) { sendJson({ type: 'error', code: 'busy', fatal: true }); return end('busy', 1013); }
        sessions.get(user.id)?.close('replaced');                  // a second tab / device takes over

        let voiceId = null;                                          // the person's own cloned voice, if they made one and left it on
        try { voiceId = await Promise.race([Promise.resolve(deps.getVoice?.(user.id)), new Promise((r) => setTimeout(() => r(null), 1500))]) || null; } catch { voiceId = null; }
        if (ended) return;

        const s = {
          id: randomUUID().slice(0, 8), userId: user.id, token: String(m.token), startedAt: Date.now(), turns: 0,
          conversationId: m.conversationId ? String(m.conversationId) : undefined,
          lang: m.lang ? String(m.lang).slice(0, 12) : null,
          langLock: m.langLock === true && ['uz', 'ru', 'en'].includes(String(m.lang || '').slice(0, 2).toLowerCase()),      // chosen in the settings, not "Auto"
          voiceId,
          control: m.control === true,                               // the desktop app on Windows: mouse and keyboard, each action approved there
          screen: m.screen === true,                                 // the desktop app: one window can be shown when SHERZ asks to look
          wake: m.wake === true,                                     // opened by the wake word ("SHERZ"), not by a tap
          log, send: sendJson,
          sendAudio: (kind, seq, buf) => { if (ws.readyState === 1) { try { ws.send(packAudio(kind, seq, buf), { binary: true }); } catch { /* closing */ } } },
          touch: () => { clearTimeout(idleTimer); idleTimer = setTimeout(() => { sendJson({ type: 'limit', reason: 'idle' }); end('idle'); }, idleMs); },
          noteTurn: (summary) => { s.turns++; s.lastSummary = summary; stats.add(summary); log.info?.(`[voice] turn ${JSON.stringify(summary)}`); },
          close: (why) => { sendJson({ type: 'limit', reason: why }); end(why); },
        };
        try {
          engine = makeEngine((env.VOICE_ALLOW_ENGINE_CHOICE === '1' && m.engine) ? String(m.engine) : (deps.engineName || env.VOICE_ENGINE || 'pipeline'), {
            session: s,
            deps: { env, runTurn: deps.runTurn, onInterrupted: deps.onInterrupted, getInstructions: deps.getInstructions, prepareConversation: deps.prepareConversation, saveTurn: deps.saveTurn, connectRealtime: deps.connectRealtime, noteUserText: deps.noteUserText, getVocab: deps.getVocab, makeSynth: (sess) => makeSynth({ env, token: sess.token, voiceId: sess.voiceId, lang: sess.langLock ? sess.lang : null, log }), connectStt: deps.connectStt, now: deps.now },
          });
        } catch (e) {
          sendJson({ type: 'error', code: e.code || 'engine_unavailable', fatal: true });
          return end(e.code || 'engine_unavailable', 1011);
        }
        s.engine = engine; session = s; sessions.set(user.id, s);
        try { Promise.resolve(deps.warm?.({ userId: user.id, conversationId: s.conversationId, lang: s.lang })).catch(() => {}); } catch { /* warm-up is best effort */ }   // get DB/user/conversation ready while the mic opens
        s.touch();
        limitTimer = setTimeout(() => { sendJson({ type: 'limit', reason: 'max_duration' }); end('max_duration'); }, maxMs);
        beat = setInterval(() => { if (!alive) return end('heartbeat', 1001); alive = false; try { ws.ping(); } catch { /* closing */ } }, 25000);
        try { await engine.start(); } catch (e) { sendJson({ type: 'error', code: e.code || 'engine_unavailable', fatal: true }); return end(e.code || 'engine_unavailable', 1011); }
        if (ended) return;
        sendJson({ type: 'ready', sessionId: s.id, engine: engine.name });
        log.info?.(`[voice] session ${s.id} open (engine ${engine.name})`);
        return;
      }

      switch (m.type) {
        case 'barge_in': engine.bargeIn({ spokenSeq: Number(m.spokenSeq) || 0, playedMs: Number.isFinite(Number(m.playedMs)) ? Number(m.playedMs) : undefined }); break;
        case 'playback': if (m.state === 'idle') engine.playbackIdle(); break;
        case 'mute': engine.setMuted(!!m.on); break;
        case 'screen': engine.screen?.(null, m.why === 'private'); break;                 // no picture: none chosen, or the window in front is private
        case 'control': if (session.control) engine.control?.(['ask', 'run'].includes(m.state) ? m.state : 'off', String(m.say || '').slice(0, 400)); break;      // SHERZ works on the computer: listen for "ha, davom et" / "to‘xta"
        case 'metric':
          if (Number.isFinite(m.perceivedMs) && m.perceivedMs >= 0 && m.perceivedMs < 60000) { stats.add({ perceivedMs: m.perceivedMs }); if (++metricCount % 10 === 0) { const q = stats.snapshot().perceivedMs; log.info?.(`[voice] felt latency over the last ${q.n} turns: median ${q.p50} ms, slowest-10% ${q.p90} ms`); } log.info?.(`[voice] perceived ${Math.round(m.perceivedMs)} ms (end of speech → first sound, measured in the browser)`); }
          break;
        case 'ping': sendJson({ type: 'pong' }); break;
        case 'end': end('client_end'); break;
        default: break;
      }
    });
  });

  return {
    stats: () => stats.snapshot(),
    sessionCount: () => sessions.size,
    /** the picture a live session is waiting for → true when it was used */
    screen: (userId, image) => !!sessions.get(userId)?.engine?.screen?.(image),
    close() { for (const s of sessions.values()) s.close('shutdown'); wss.close(); },
  };
}
