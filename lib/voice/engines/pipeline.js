// lib/voice/engines/pipeline.js — the streaming pipeline engine:
//   microphone audio → streaming STT (partials + turn end) → SHERZ's own brain (deps.runTurn) → sentence splitter → TTS → audio frames.
// One spoken turn at a time. A new commit while SHERZ is still thinking replaces the turn (words are merged); a barge-in while it speaks stops it
// and rewrites the saved reply to what the person actually heard.
import { connectScribe, listenLanguages } from '../scribeRealtime.js';
import { createSpeaker } from '../speaker.js';
import { createSpeechSplitter, cleanForSpeech, stripWakeWord, isWakeOnly, ackPhrase, similarSpeech } from '../text.js';
import { createTurnTimer } from '../metrics.js';
import { endpointHold, HOLD_DEFAULTS } from '../endpoint.js';
import { buildLexicon, correctTranscript, createReplyGuard, askedToSwitch } from '../text.js';
import { fillerFor, needsFiller } from '../filler.js';   // batch: instant filler
import { healSentence } from '../heal.js';   // batch: self-healing layer
import { normalizeTranscript } from '../../uzbekText.js';
import { clearlyScreen } from '../../screenAsk.js';
import { spokenAnswer, isEchoOf } from '../../controlStep.js';

const BRAIN_TIMEOUT_MS = 30000;
const ECHO_HOLD_MS = 400;          // a "transcript" this soon after SHERZ stopped talking is its own voice coming back, not the person
const BARGE_WINDOW_MS = 4000;      // after a barge-in the next transcripts are the person talking over SHERZ

export function createPipelineEngine({ session, deps }) {
  const env = deps.env || process.env;
  const now = deps.now || Date.now;
  const graceMs = Number(env.VOICE_TURN_GRACE_MS ?? 150);
  // end-of-speech: the speech engine commits after a SHORT silence; the words then decide how long to wait for the rest (lib/voice/endpoint.js). VOICE_SMART_ENDPOINT=0 → old fixed behaviour.
  const smart = String(env.VOICE_SMART_ENDPOINT ?? '1') !== '0';
  const holdOpts = () => ({ lang: session.lang, uncertainMs: Number(env.VOICE_HOLD_UNCERTAIN_MS ?? HOLD_DEFAULTS.uncertainMs), incompleteMs: Number(env.VOICE_HOLD_INCOMPLETE_MS ?? HOLD_DEFAULTS.incompleteMs), maxMs: Number(env.VOICE_HOLD_MAX_MS ?? HOLD_DEFAULTS.maxMs) });
  let holdInfo = { kind: 'complete', holdMs: 0 };
  const connect = deps.connectStt || connectScribe;
  const log = session.log;

  let state = 'idle', stt = null, closed = false, muted = false, turnSeq = 0, turn = null;
  let pendingText = '', graceTimer = null, lastPartialAt = 0, commitAt = 0;
  let bargeAt = 0, speakingEndedAt = 0, sttRetries = 0, safetyTimer = null, ackTimer = null;

  const setState = (s) => { if (state !== s) { state = s; session.send({ type: 'state', state: s }); } if (s === 'listening' && sayNext) setTimeout(announceNext, 0); };
  const clearGrace = () => { if (graceTimer) { clearTimeout(graceTimer); graceTimer = null; } };
  const barged = () => now() - bargeAt < BARGE_WINDOW_MS;

  let lexicon = buildLexicon([]);                                 // the person's own names (deps.getVocab) — filled in before the speech engine opens
  async function loadVocab() {
    try {
      if (String(env.VOICE_PERSONAL_WORDS ?? '1') === '0' || !deps.getVocab) return;
      const v = await Promise.race([Promise.resolve(deps.getVocab(session.userId)), new Promise((r) => setTimeout(() => r(null), 500))]);
      if (v) lexicon = buildLexicon(v);
    } catch { /* a missing word list never blocks the voice */ }
  }

  function openStt() {
    try {
      stt = connect({
        keyterms: lexicon.terms,
        apiKey: env.ELEVENLABS_API_KEY,
        model: env.VOICE_STT_MODEL || 'scribe_v3_live',               // refused → scribe_v2_realtime by itself
        ...listenLanguages(env, session.lang, session.langLock),
        silenceSecs: Number(env.VOICE_VAD_SILENCE_S ?? (smart ? 0.5 : 0.7)),
        onReady: (_m, used) => {
          sttRetries = 0;
          if (used) log.info?.(`[voice] listening with ${used.model}, languages: ${[used.language, ...used.secondary].filter(Boolean).join(', ') || 'any'}`);
        },
        onPartial: onPartial,
        onCommit: onCommit,
        onError: (e) => {
          log.warn?.(`[voice] stt ${e.code}: ${e.message}`);
          if (e.fatal) { session.send({ type: 'error', code: 'stt_unavailable', fatal: true }); session.close('stt_unavailable'); }
          else if (e.code !== 'insufficient_audio_activity') session.send({ type: 'error', code: e.code });
        },
        onClose: () => {
          if (closed) return;
          if (sttRetries++ < 3) setTimeout(() => { if (!closed) openStt(); }, 400 * sttRetries);   // Scribe sessions have a time limit: just reconnect
          else { session.send({ type: 'error', code: 'stt_unavailable', fatal: true }); session.close('stt_unavailable'); }
        },
      });
    } catch (e) {
      log.warn?.(`[voice] stt start failed: ${e.message}`);
      session.send({ type: 'error', code: e.code || 'stt_unavailable', fatal: true });
      session.close(e.code || 'stt_unavailable');
    }
  }

  let working = 'off', sayNext = '', asked = '';                      // SHERZ uses the mouse: 'ask' = it waits for a yes, 'run' = it works
  let lookFor = null, lookTimer = null;                            // a question that waits for a picture of the screen; talk in the room does not disturb it
  function onPartial(text) {
    if (closed || lookFor || !text.trim()) return;
    if (state === 'speaking' && !barged()) return;               // SHERZ's own voice leaking into the mic
    session.touch();
    lastPartialAt = now();
    if (graceTimer && pendingText) {                              // they started talking again during the wait: it is one thought — hold until the engine commits the rest
      clearGrace();
      graceTimer = setTimeout(() => { graceTimer = null; const t = pendingText; pendingText = ''; if (t && !closed) startTurn(t); }, 3000);
    }
    session.send({ type: 'partial', text });
    if (state === 'idle') setState('listening');
  }

  function onCommit(raw) {
    if (closed || lookFor) return;
    let text = correctTranscript(normalizeTranscript(String(raw || '').trim()).trim(), lexicon);
    if (!text) return;
    if (session.wake && !session.turns && (!turn || turn.isAck) && !pendingText) {        // hands-free: the wake word that opened the session is not part of the question
      if (isWakeOnly(text)) { acknowledge(); if (state !== 'speaking') setState('listening'); return; }   // just "SHERZ" (however it was written): greet, then wait for the real request
      text = stripWakeWord(text);
      if (!text) { acknowledge(); if (state !== 'speaking') setState('listening'); return; }
      clearTimeout(ackTimer);                                           // the request came in the same breath: answer it, no greeting
    }
    if (working !== 'off') {                                              // a yes, a no or a stop goes to the app, not to the brain
      const a = spokenAnswer(text), mine = turn && turn.isAck && turn.said ? turn.said : asked;
      if (a && a !== 'stop' && isEchoOf(text, mine)) return;               // its own question, heard back through the speakers
      if (a) { session.touch(); if (state === 'speaking') cancelTurn(); sayNext = ''; session.send({ type: 'answer', text }); speakingEndedAt = 0; setState('listening'); return; }
    }
    if (state === 'speaking' && !barged()) {
      if (turn && turn.isAck && !turn.cancelled && !similarSpeech(text, turn.said)) { /* the person spoke over the short greeting: that is their request */ }
      else { log.info?.('[voice] dropped a transcript heard while SHERZ was speaking'); return; }
    }
    if (!barged() && speakingEndedAt && now() - speakingEndedAt < ECHO_HOLD_MS) return;
    session.touch();
    commitAt = now();
    if (turn && !turn.cancelled && state === 'thinking') {        // the person kept talking before SHERZ answered: one turn, both parts
      pendingText = `${turn.text} ${text}`.trim();
      cancelTurn();
    } else {
      pendingText = `${pendingText} ${text}`.trim();
    }
    clearGrace();
    holdInfo = smart ? endpointHold(pendingText, holdOpts()) : { kind: 'fixed', holdMs: 0 };
    graceTimer = setTimeout(() => { graceTimer = null; const t = pendingText; pendingText = ''; if (t && !closed) startTurn(t); }, graceMs + holdInfo.holdMs);
  }

  // the saved reply must say what was actually HEARD, once, as soon as both the full reply and the cut point are known
  function reportInterrupted(t) {
    if (t.reported || t.heard === undefined || !t.said) return;
    t.reported = true;
    deps.onInterrupted?.({ userId: session.userId, conversationId: session.conversationId, fullText: t.said, spokenText: t.heard });
  }

  // the greeting stage of a hands-free session: a short spoken acknowledgement (no brain, nothing saved to the thread), then SHERZ listens
  function acknowledge() {
    clearTimeout(ackTimer);
    if (session.acked || closed || turn || String(env.VOICE_WAKE_ACK ?? '1') === '0') return;
    session.acked = true;
    const phrase = ackPhrase(session.lang);
    const t = { id: ++turnSeq, text: '', ac: new AbortController(), cancelled: false, said: phrase, isAck: true, heard: undefined, reported: true, timer: createTurnTimer(now), speaker: null };
    turn = t;
    let first = false;
    t.speaker = createSpeaker({
      synth: deps.makeSynth(session), concurrency: 1,
      onSegment: (seq, str) => session.send({ type: 'segment', seq, text: str }),
      onAudio: (seq, c) => { if (t.cancelled) return; if (!first) { first = true; setState('speaking'); } session.sendAudio(c.kind, seq, c.buf); },
      onError: (e) => log.warn?.(`[voice] greeting tts failed: ${e.message}`),
    });
    session.send({ type: 'ack', text: phrase });
    t.speaker.say(phrase);
    t.speaker.end().then(() => {
      if (t.cancelled || closed) return;
      session.send({ type: 'reply_done', conversationId: session.conversationId || null });
      if (!first) { if (state === 'speaking') setState('listening'); return; }          // nothing audible (the voice failed): carry on listening
      clearTimeout(safetyTimer);
      safetyTimer = setTimeout(() => { if (state === 'speaking' && turn === t) { speakingEndedAt = now(); setState('listening'); } }, 8000);
    });
  }

  // something SHERZ says by itself while it works on the computer ("Shall I do this to the end?", "Done"): no brain, never over another sentence
  function announceNext() {
    if (!sayNext || closed || lookFor || state === 'speaking' || state === 'thinking' || pendingText) return;
    const phrase = sayNext; sayNext = ''; if (working === 'ask') asked = phrase;
    const t = { id: ++turnSeq, text: '', ac: new AbortController(), cancelled: false, said: phrase, isAck: true, heard: undefined, reported: true, timer: createTurnTimer(now), speaker: null };
    turn = t; let first = false;
    t.speaker = createSpeaker({
      synth: deps.makeSynth(session), concurrency: 1,
      onSegment: (seq, str) => session.send({ type: 'segment', seq, text: str }),
      onAudio: (seq, c) => { if (t.cancelled) return; if (!first) { first = true; setState('speaking'); } session.sendAudio(c.kind, seq, c.buf); },
      onError: (e) => log.warn?.(`[voice] announcement tts failed: ${e.message}`),
    });
    session.send({ type: 'say', text: phrase }); t.speaker.say(phrase);
    t.speaker.end().then(() => {
      if (t.cancelled || closed) return;
      session.send({ type: 'reply_done', conversationId: session.conversationId || null });
      clearTimeout(safetyTimer); if (first) safetyTimer = setTimeout(() => { if (state === 'speaking' && turn === t) { speakingEndedAt = now(); setState('listening'); } }, 12000);
    });
  }

  function cancelTurn() {
    if (!turn) return;
    turn.cancelled = true;
    try { turn.ac.abort(); } catch { /* already aborted */ }
    try { turn.speaker.cancel(); } catch { /* nothing queued */ }
  }

  // SHERZ needs to see something: say so, let the app show the window picker, and keep the question until the picture (or a "no") arrives
  function waitForScreen(t) {
    lookFor = t.text; t.isAck = true; t.reported = true;                                  // like the greeting: a short spoken line that the real answer replaces
    clearTimeout(lookTimer); lookTimer = setTimeout(() => { lookFor = null; }, 120000);
    session.send({ type: 'look', text: t.text });
    t.speaker.end().then(() => {
      if (t.cancelled || closed) return;
      session.send({ type: 'reply_done', conversationId: session.conversationId || null });
      if (state === 'thinking') setState('listening');
      else { clearTimeout(safetyTimer); safetyTimer = setTimeout(() => { if (state === 'speaking' && turn === t) { speakingEndedAt = now(); setState('listening'); } }, 8000); }
    });
  }
  async function startTurn(text, again = null) {
    const want = session.langLock && !again ? askedToSwitch(text) : null;                  // "ruscha gapir": the only thing that changes a chosen language, for this conversation
    if (want && want !== String(session.lang).slice(0, 2)) { session.lang = want; log.info?.(`[voice] language → ${want} (asked for)`); try { stt?.close(); } catch { /* closed */ } openStt(); }
    if (turn && turn.isAck && !turn.cancelled) { turn.cancelled = true; try { turn.ac.abort(); } catch { /* ok */ } try { turn.speaker.cancel(); } catch { /* ok */ } }   // the request replaces the greeting
    const t = {
      id: ++turnSeq, text, ac: new AbortController(), cancelled: false, said: null, heard: undefined, reported: false,
      timer: createTurnTimer(now), speaker: null, hold: { ...holdInfo },
    };
    turn = t;
    if (lastPartialAt) t.timer.set('lastPartial', lastPartialAt);
    t.timer.set('commit', commitAt || now());
    t.timer.mark('turnStart');
    if (again) { commitAt = now(); t.timer.set('commit', commitAt); session.send({ type: 'again' }); } else session.send({ type: 'transcript', text });
    setState('thinking');

    const splitter = createSpeechSplitter();
    t.speaker = createSpeaker({
      synth: deps.makeSynth(session),
      concurrency: Number(env.VOICE_TTS_CONCURRENCY || 2),
      onSegment: (seq, s) => session.send({ type: 'segment', seq, text: s }),
      onFirstByte: () => t.timer.mark('ttsFirstByte'),
      onAudio: (seq, c) => {
        if (t.cancelled) return;
        if (!t.timer.has('firstAudio')) { t.timer.mark('firstAudio'); setState('speaking'); }
        session.sendAudio(c.kind, seq, c.buf);
      },
      onError: (e, seq) => log.warn?.(`[voice] tts failed for sentence ${seq}: ${e.message}`),
    });
    // batch: instant filler — if no real sentence is ready after VOICE_FILLER_AFTER_MS, speak a short "Mm." (its speech runs in parallel with the brain). VOICE_FILLER=0 turns it off.
    let fillerTimer = null;
    if (String(env.VOICE_FILLER ?? '1') !== '0' && !t.isAck && needsFiller(text, session.lang)) {
      fillerTimer = setTimeout(() => { fillerTimer = null; if (!t.cancelled && !closed && !t.speaker.count) { t.filler = true; t.speaker.say(fillerFor(session.lang, t.id)); } }, Number(env.VOICE_FILLER_AFTER_MS ?? 500));
    }
    const guard = String(env.VOICE_REPLY_GUARD ?? '1') === '0' ? null : createReplyGuard({ userText: text, lang: session.lang, lock: !!session.langLock });   // wrong-language / robotic-disclaimer sentences are never spoken
    const say = (list) => {
      for (const s of list) {
        const g = guard ? guard.check(s) : { ok: true };
        if (!g.ok) { t.dropped = (t.dropped || 0) + 1; log.warn?.(`[voice] guard dropped a sentence (${g.reason}): ${s.slice(0, 60)}`); continue; }
        // batch: repair robotic disclaimers / wrong self-names before the voice speaks (language stays with the guard above; VOICE_HEAL=0 turns this off)
        const h = String(env.VOICE_HEAL ?? '1') === '0' ? { action: 'pass', text: s } : healSentence(s, { lang: null, hasMemory: false });
        if (h.action === 'drop') { t.dropped = (t.dropped || 0) + 1; log.warn?.(`[voice] healer dropped a sentence (${h.reasons.join(',')}): ${s.slice(0, 60)}`); continue; }
        if (h.action === 'fixed') log.info?.(`[voice] healer fixed a sentence (${h.reasons.join(',')}): ${s.slice(0, 60)}`);
        if (fillerTimer) { clearTimeout(fillerTimer); fillerTimer = null; }
        t.timer.mark('firstSentence'); t.speaker.say(h.text);
      }
    };

    if (!again && session.screen && clearlyScreen(text)) { if (fillerTimer) clearTimeout(fillerTimer); waitForScreen(t); return; }      // "look at my screen": no need to ask the model first

    let fed = '';
    const onToken = (d) => {
      if (t.cancelled || !d) return;
      t.timer.mark('firstToken');
      fed += d;
      say(splitter.push(d));
    };

    let result = null, failed = null;
    try {
      let timer;
      const limit = new Promise((_, rej) => { timer = setTimeout(() => rej(Object.assign(new Error('brain timeout'), { code: 'brain_timeout' })), BRAIN_TIMEOUT_MS); });
      try {
        result = await Promise.race([
          deps.runTurn({ userId: session.userId, text, conversationId: session.conversationId, lang: session.lang, langLock: !!session.langLock, onToken, signal: t.ac.signal, screen: again ? (again.image ? null : again.isPrivate ? 'private' : 'declined') : session.screen ? 'can' : null, image: again?.image || null, control: !!session.control }),
          limit,
        ]);
      } finally { clearTimeout(timer); }
    } catch (e) { failed = e; }

    t.said = String(result?.said || '');
    if (fillerTimer) { clearTimeout(fillerTimer); fillerTimer = null; }
    t.brainDone = true;
    if (result?.conversationId) session.conversationId = result.conversationId;

    if (t.cancelled) {                                             // interrupted (or replaced) while the brain was still working
      reportInterrupted(t);
      return;
    }
    if (result?.look && !again) { waitForScreen(t); return; }
    if (!failed && result?.control && !t.said) {                   // straight to work: no sentence, the result is told when it is there
      t.speaker.cancel(); session.send({ type: 'reply_done', conversationId: session.conversationId || null }); session.send({ type: 'control', goal: result.control, words: text });
      if (state !== 'listening') setState('listening'); return;
    }
    if (failed || !t.said) {
      log.warn?.(`[voice] turn failed: ${failed?.message || 'empty reply'}`);
      t.speaker.cancel();
      session.send({ type: 'error', code: failed?.code || 'brain_failed' });
      setState('listening');
      return;
    }

    if (t.said.startsWith(fed)) say(splitter.push(t.said.slice(fed.length)));   // the tone engine may add text after generation: speak that too
    say(splitter.flush());
    if (!t.speaker.count || (t.filler && t.speaker.count === 1)) { const s = cleanForSpeech(t.said); if (s) { t.timer.mark('firstSentence'); t.speaker.say(s); } }   // never leave the person in silence, even if the guard dropped everything
    await t.speaker.end();
    if (t.cancelled) {
      reportInterrupted(t);
      return;
    }
    t.timer.mark('replyDone');
    session.send({ type: 'reply_done', text: t.said, conversationId: session.conversationId });
    if (result.control) session.send({ type: 'control', goal: result.control, words: text });
    const summary = t.timer.summary({ endpointKind: t.hold.kind, holdMs: t.hold.holdMs });
    session.send({ type: 'turn_metrics', ...summary });
    session.noteTurn(summary);
    if (state === 'thinking') setState('listening');              // nothing was audible (e.g. a text-only turn)
    else if (state === 'speaking') {                              // the browser reports when it is done; this only guards against a lost report
      clearTimeout(safetyTimer);
      safetyTimer = setTimeout(() => { if (state === 'speaking' && turn === t) { speakingEndedAt = now(); setState('listening'); } }, 30000);
    }
  }

  return {
    name: 'pipeline',
    async start() {
      await loadVocab();
      openStt();
      if (session.wake) {                                            // hands-free and nothing is said for a moment (e.g. "SHERZ" was not even transcribed): greet anyway
        const after = Number(env.VOICE_ACK_AFTER_MS ?? 2500);
        ackTimer = setTimeout(() => { if (!closed && !session.turns && !turn && !pendingText && !lastPartialAt) acknowledge(); }, after);
      }
    },
    pushAudio(buf) { if (!muted && stt) stt.send(buf); },
    bargeIn({ spokenSeq = 0 } = {}) {
      bargeAt = now();
      const t = turn;
      if (!t || t.cancelled) { if (state === 'speaking') setState('listening'); return; }
      t.cancelled = true;
      try { t.ac.abort(); } catch { /* ok */ }
      t.speaker.cancel();
      const upTo = Math.max(0, Math.min(Number(spokenSeq) || 0, t.speaker.count - 1));
      const parts = []; for (let i = 0; i <= upTo; i++) { const s = t.speaker.textOf(i); if (s && !(t.filler && i === 0)) parts.push(s); }
      t.heard = parts.length ? `${parts.join(' ')} …` : '…';
      session.send({ type: 'interrupted', heard: t.heard });
      reportInterrupted(t);
      setState('listening');
    },
    playbackIdle() {
      clearTimeout(safetyTimer);
      if (state === 'speaking' && !(turn && turn.filler && !turn.brainDone)) { speakingEndedAt = now(); setState('listening'); }   // batch: the filler ending is not the end of SHERZ's turn
    },
    /** the app: 'ask' (with what SHERZ says) | 'run' | 'off' (with the result) */
    control(next, say) { working = next; session.touch(); if (next !== 'ask') asked = ''; if (say) { sayNext = cleanForSpeech(say); announceNext(); } else if (next === 'run') sayNext = ''; },
    screen(image, isPrivate = false) {
      if (!lookFor || closed) return false;
      const text = lookFor; lookFor = null; clearTimeout(lookTimer);
      startTurn(text, { image, isPrivate }); return true;
    },
    setMuted(on) { muted = !!on; if (muted && state === 'listening') setState('idle'); },
    close() {
      closed = true; lookFor = null; clearTimeout(lookTimer); clearGrace(); clearTimeout(safetyTimer); clearTimeout(ackTimer);
      cancelTurn();
      try { stt?.close(); } catch { /* already closed */ }
    },
  };
}
