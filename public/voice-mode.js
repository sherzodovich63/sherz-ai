/* public/voice-mode.js — SHERZ real-time voice conversation (full-screen orb, continuous talk, talk-over to interrupt).
 *
 * Wire: microphone → AudioWorklet (16 kHz frames) → WebSocket /ws/voice → server (live speech-to-text → SHERZ's brain → voice) → audio frames back.
 * Everything the person and SHERZ say is also written into the normal chat as it happens, so minimizing or ending leaves a regular conversation.
 * The page gives this file a small bridge (window.__sherzVoiceBridge, set in index.html): login token, current conversation, chat bubbles.
 * Tuning numbers for real devices are the constants just below. Add ?voicedebug (or localStorage sherz_voice_debug=1) to see the timings on screen.
 */
(function () {
  'use strict';
  if (window.SherzVoice) return;

  const BASE = (document.currentScript && document.currentScript.src) || location.href;
  const DEBUG = (() => { try { return localStorage.getItem('sherz_voice_debug') === '1' || /[?&]voicedebug/.test(location.search); } catch (e) { return false; } })();

  // ───────── tuning (loudness is 0..1 RMS of the microphone) ─────────
  const VOICE_MIN = 0.015;        // quietest level that can count as speech
  const VOICE_OVER_FLOOR = 3;     // …and it must be this many times louder than the room noise
  const PLAY_MIN = 0.045;         // while SHERZ is talking the bar is higher (speaker leakage); the browser's echo cancelling does most of the work
  const PLAY_OVER_FLOOR = 5;
  const BARGE_MS = 240;           // sustained talking over SHERZ for this long = interrupt
  const HANG_MS = 300;            // silence this long = the person finished (only used to measure how fast the reply felt)
  const FRAME_MS = 40;
  const RECONNECTS = 3;
  // hands-free auto-sleep: this long with no one speaking (and SHERZ not speaking either) → the session closes and the wake word listens again.
  // Default 15 s; the person can change it: localStorage 'sherz.wake.idle' (seconds, 8–60) or SherzVoice.idleSeconds = 20
  const IDLE_DEFAULT_S = 15, IDLE_KEY = 'sherz.wake.idle';
  const idleMs = () => { let v = IDLE_DEFAULT_S; try { const n = parseInt(localStorage.getItem(IDLE_KEY), 10); if (n >= 8 && n <= 60) v = n; } catch (e) { /* default */ } return v * 1000; };
  const PENDING_MAX = 200;        // audio kept (8 s) while the socket is still connecting

  const B = () => window.__sherzVoiceBridge;
  const t = (s, a) => { const r = (window.SherzI18n && typeof window.SherzI18n.t === 'function') ? window.SherzI18n.t(s, a) : s; return r === s && LOCAL[s] ? ((LOCAL[s][String((window.SherzI18n && window.SherzI18n.lang) || document.documentElement.lang || 'en').slice(0, 2)]) || s) : r; };
  // texts added after the main translation table (uz / ru); anything missing there falls back to English
  const LOCAL = {
    'Microphone in standby': { uz: 'Kutish paytida mikrofon', ru: 'Микрофон в режиме ожидания' },
    'Microphone lets go in about {n} min if you do nothing.': { uz: 'Hech narsa qilmasangiz, mikrofon taxminan {n} daqiqada bo‘shatiladi.', ru: 'Если ничего не делать, микрофон освободится примерно через {n} мин.' },
    'This browser cannot recognize that language for the wake word, so it is listening in English instead. Chrome supports Uzbek best.': { uz: 'Bu brauzer uyg‘otuvchi so‘z uchun tanlangan tilni taniy olmaydi, shuning uchun inglizcha tinglayapti. Chrome o‘zbekchani eng yaxshi qo‘llaydi.', ru: 'Этот браузер не распознаёт выбранный язык для слова активации и слушает по-английски. Лучше всего узбекский поддерживает Chrome.' },
    'Always on': { uz: 'Doim yoqiq', ru: 'Всегда включён' },
    'Let go after 10 min idle': { uz: '10 daqiqa tinch tursa o‘chadi', ru: 'Отпускать через 10 мин без действий' },
    'Let go after 2 min idle': { uz: '2 daqiqa tinch tursa o‘chadi', ru: 'Отпускать через 2 мин без действий' },
    'Listening is paused so your microphone is free. Touch, type or come back to this tab to listen again.': { uz: 'Mikrofon bo‘shatildi. Qayta tinglash uchun ekranga tegining, biror tugmani bosing yoki shu oynaga qayting.', ru: 'Микрофон освобождён. Чтобы снова слушать, коснитесь экрана, нажмите клавишу или вернитесь на эту вкладку.' },
    'The browser always shows a recording light while it listens for “SHERZ” — that cannot be hidden on the web (the phone app can).': { uz: 'Brauzer “SHERZ”ni kutayotganda doim yozuv belgisini ko‘rsatadi — buni veb-da yashirib bo‘lmaydi (telefon ilovasida mumkin).', ru: 'Пока браузер ждёт «SHERZ», он всегда показывает индикатор записи — в вебе это скрыть нельзя (в приложении на телефоне можно).' },
  };
  const $ = (sel, root) => (root || document).querySelector(sel);
  const reduceMotion = () => { try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) { return false; } };

  const S = {
    active: false, ending: false, ready: false, status: 'idle', muted: false, shown: false,
    ws: null, ctx: null, stream: null, node: null, src: null, player: null, wake: null, attempts: 0, pingTimer: null, clock: null,
    floor: 0.004, level: 0, userLevel: 0, bargeMs: 0, lastVoiceAt: 0, voicedMs: 0, silentMs: 0, wasVoiced: false,
    convId: null, startedAt: 0, replyDone: true, mood: 'calm', segText: {}, turn: null, userBubble: null, aiBubble: null, perceivedSent: true, lastMetrics: null,
  };
  const ui = {};

  // ───────── small UI helpers ─────────
  const el = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; };
  const ICON = {
    wave: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" aria-hidden="true"><path d="M4 10v4M8 7v10M12 4v16M16 7v10M20 10v4"/></svg>',
    mic: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>',
    micOff: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3M3 3l18 18"/></svg>',
    kbd: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="6" width="18" height="12" rx="2"/><path d="M7 10h.01M11 10h.01M15 10h.01M7 14h10"/></svg>',
    end: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
    down: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>',
  };

  function toast(msg) {
    if (!ui.toast) return;
    ui.toast.textContent = msg; ui.toast.classList.add('show');
    clearTimeout(toast._t); toast._t = setTimeout(() => ui.toast && ui.toast.classList.remove('show'), 4200);
  }

  function buildUI() {
    if (ui.screen) return;
    ui.screen = el('div', 'vm-screen');
    ui.screen.setAttribute('role', 'dialog'); ui.screen.setAttribute('aria-modal', 'true'); ui.screen.setAttribute('aria-label', t('Voice mode'));
    ui.screen.innerHTML =
      '<div class="vm-top"><span class="vm-icon vm-icon-ghost" aria-hidden="true"></span>' +
      '<div class="vm-titlebox"><div class="vm-title">SHERZ</div><div class="vm-thread"></div></div><span class="vm-icon vm-icon-ghost" aria-hidden="true"></span></div>' +
      '<button type="button" class="vm-icon vm-close" data-vm="end" aria-label="' + t('Close voice mode') + '" title="' + t('Close voice mode') + '" style="position:absolute;top:calc(14px + env(safe-area-inset-top, 0px));right:max(16px, env(safe-area-inset-right, 0px));z-index:2;border:1px solid rgba(255,255,255,.14);">' + ICON.end + '</button>' +
      '<div class="vm-stage"><canvas class="vm-canvas" width="760" height="760"></canvas>' +
      '<div class="vm-status" aria-live="polite"></div><div class="vm-caption" aria-live="off"></div><div class="vm-debug"></div></div>' +
      '<div class="vm-controls">' +
      '<button type="button" class="vm-ctl" data-vm="mute" aria-pressed="false" aria-label="' + t('Mute') + '" title="' + t('Mute') + '">' + ICON.mic + '</button>' +
      '<button type="button" class="vm-ctl" data-vm="type" aria-label="' + t('Type instead') + '" title="' + t('Type instead') + '">' + ICON.kbd + '</button>' +
      '<button type="button" class="vm-ctl vm-end" data-vm="end" aria-label="' + t('End voice mode') + '" title="' + t('End voice mode') + '">' + ICON.end + '</button></div>' +
      '<form class="vm-type" autocomplete="off"><input type="text" class="vm-type-in" maxlength="2000" placeholder="' + t('Type a message…') + '" aria-label="' + t('Type a message…') + '"></form>' +
      '<div class="vm-toast" role="status"></div>';
    document.body.appendChild(ui.screen);
    ui.canvas = $('.vm-canvas', ui.screen); ui.status = $('.vm-status', ui.screen); ui.caption = $('.vm-caption', ui.screen);
    ui.debug = $('.vm-debug', ui.screen); ui.toast = $('.vm-toast', ui.screen); ui.muteBtn = $('[data-vm="mute"]', ui.screen);
    // a typed message: the voice screen steps aside, the message goes into the same thread through the normal chat
    ui.screen.querySelector('.vm-type').addEventListener('submit', (e) => {
      e.preventDefault();
      const inp = e.target.querySelector('input'), v = inp.value.trim(); if (!v) return;
      inp.value = ''; inp.blur(); minimize();
      const ta = document.getElementById('text'), send = document.getElementById('send');
      if (ta && send) { ta.value = v; ta.dispatchEvent(new Event('input', { bubbles: true })); send.click(); }
    });
    ui.screen.addEventListener('click', (e) => {
      const b = e.target.closest('[data-vm]'); if (!b) return;
      const a = b.getAttribute('data-vm');
      if (a === 'min') minimize(); else if (a === 'end') end(); else if (a === 'mute') setMuted(!S.muted); else if (a === 'type') typeInstead();
    });

    ui.pill = el('div', 'vm-pill',
      '<button type="button" class="vm-pill-open" data-vm="open" aria-label="' + t('Open voice mode') + '"><span class="vm-dot"></span><span class="vm-pill-text"></span><span class="vm-pill-time">0:00</span></button>' +
      '<button type="button" class="vm-pill-end" data-vm="end" aria-label="' + t('End voice mode') + '" title="' + t('End voice mode') + '">' + ICON.end + '</button>');
    document.body.appendChild(ui.pill);
    ui.pillText = $('.vm-pill-text', ui.pill); ui.pillTime = $('.vm-pill-time', ui.pill);
    ui.pill.addEventListener('click', (e) => {
      const b = e.target.closest('[data-vm]'); if (!b) return;
      if (b.getAttribute('data-vm') === 'open') show(); else end();
    });

    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && S.active && S.shown) minimize(); });
    // while a session runs, the header orb opens the voice screen (instead of starting dictation)
    // the orb is the one control: tap = start / end (or bring the screen back while a session runs in the background)
    document.addEventListener('click', (e) => {
      if (e.target.closest && e.target.closest('#orbShell') && supported()) { e.preventDefault(); e.stopImmediatePropagation(); toggle(); }
    }, true);
    // inside the voice screen the orb is the same control: tap = end
    ui.canvas.setAttribute('role', 'button'); ui.canvas.setAttribute('tabindex', '0'); ui.canvas.setAttribute('aria-label', t('End voice mode')); ui.canvas.title = t('Tap to end');
    ui.canvas.addEventListener('click', () => { if (S.active) end(); });
    ui.canvas.addEventListener('keydown', (e) => { if ((e.key === 'Enter' || e.key === ' ') && S.active) { e.preventDefault(); end(); } });
  }

  function ensureButton() {
    if (ui.btn || !document.getElementById('heroMic')) return;
    const hero = document.getElementById('heroMic');
    ui.btn = el('button', 'vm-btn', ICON.wave);
    ui.btn.type = 'button'; ui.btn.id = 'voiceModeBtn';
    ui.btn.title = t('Voice mode'); ui.btn.setAttribute('aria-label', t('Voice mode'));
    ui.btn.addEventListener('click', () => { if (S.active) show(); else open(); });
    hero.parentNode.insertBefore(ui.btn, hero);
  }

  // ───────── status → words, pill, header orb ─────────
  function label(st) {
    return ({ connecting: S.attempts ? t('Reconnecting…') : t('Connecting…'), listening: t('Listening…'), thinking: t('Thinking…'), speaking: t('Speaking…'), muted: t('Muted'), error: t('Voice isn’t available right now.'), idle: '' })[st] || '';
  }
  function setStatus(st) {
    S.status = st;
    if (!ui.screen) return;
    ui.screen.setAttribute('data-state', st);
    ui.status.textContent = label(st);
    ui.pillText.textContent = label(st) || 'SHERZ';
    ui.pill.setAttribute('data-state', st);
    if (ui.btn) ui.btn.classList.toggle('live', S.active);
    if (window.__orbSetState) { try { window.__orbSetState(st === 'listening' || st === 'thinking' || st === 'speaking' ? st : 'idle'); } catch (e) { /* header orb is optional */ } }
  }

  function setCaption(text, who) {
    if (!ui.caption) return;
    ui.caption.textContent = text || '';
    ui.caption.classList.toggle('me', who === 'me');
  }

  // which thread this voice session belongs to (the one it was launched from) — shown under the title
  function viewing() { return !B() || !B().viewing || B().viewing(S.convId); }
  function paintThread() { if (ui.screen) { const e = ui.screen.querySelector('.vm-thread'); if (e) e.textContent = S.threadLabel ? t('Saving to') + ' ' + S.threadLabel : ''; } }
  // the screen grows out of the header orb (and shrinks back into it): a circular reveal centred on the orb
  function setOrigin() {
    const o = document.getElementById('orbShell'); if (!o || !ui.screen) return;
    const r = o.getBoundingClientRect(), W = window.innerWidth, H = window.innerHeight;
    const x = r.width ? r.left + r.width / 2 : W / 2, y = r.height ? r.top + r.height / 2 : H / 2;
    ui.screen.style.setProperty('--ox', x + 'px'); ui.screen.style.setProperty('--oy', y + 'px');
    ui.screen.style.setProperty('--r', Math.ceil(Math.hypot(Math.max(x, W - x), Math.max(y, H - y))) + 'px');
  }
  function show(grow) {
    buildUI();
    if (grow === true && !reduceMotion()) { setOrigin(); ui.screen.classList.remove('vm-shrink'); ui.screen.classList.add('vm-grow'); clearTimeout(show._t); show._t = setTimeout(() => ui.screen && ui.screen.classList.remove('vm-grow'), 800); }
    S.shown = true; ui.screen.classList.add('open'); ui.pill.classList.remove('show'); document.documentElement.classList.add('vm-open'); startDraw(); }
  function minimize() { if (!ui.screen) return; S.shown = false; ui.screen.classList.remove('open'); document.documentElement.classList.remove('vm-open'); if (S.active) ui.pill.classList.add('show'); }
  function typeInstead() {
    minimize();
    const kb = document.getElementById('kbdToggle'), ta = document.getElementById('text');
    if (kb && !(ta && ta.offsetParent)) kb.click();
    setTimeout(() => { const a = document.getElementById('text'); if (a) a.focus(); }, 60);
  }

  // ───────── audio output ─────────
  function createPlayer(ctx) {
    const out = ctx.createGain(), an = ctx.createAnalyser();
    an.fftSize = 512; out.connect(an); an.connect(ctx.destination);
    const data = new Uint8Array(an.fftSize);
    let next = 0, gen = 0, pending = 0, chain = Promise.resolve();
    const sources = new Set(), segs = {};
    const P = { onSegmentStart: null, onIdle: null };

    const decode = (bytes) => new Promise((res, rej) => { const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength); ctx.decodeAudioData(ab, res, rej); });
    const pcm24 = (bytes) => {
      const n = bytes.byteLength >> 1, view = new DataView(bytes.buffer, bytes.byteOffset, n * 2), buf = ctx.createBuffer(1, n, 24000), ch = buf.getChannelData(0);
      for (let i = 0; i < n; i++) ch[i] = view.getInt16(i * 2, true) / 32768;
      return buf;
    };
    function schedule(buffer, seq) {
      const startAt = Math.max(ctx.currentTime + 0.03, next);
      const src = ctx.createBufferSource(); src.buffer = buffer; src.connect(out); src.start(startAt);
      next = startAt + buffer.duration;
      const first = !segs[seq]; if (first) segs[seq] = { start: startAt, end: next }; else segs[seq].end = next;
      sources.add(src);
      src.onended = () => { sources.delete(src); P.check(); };
      if (first && P.onSegmentStart) P.onSegmentStart(seq, startAt);
    }
    P.add = (kind, seq, bytes) => {
      pending++; const g = gen;
      chain = chain.then(async () => {
        try { const ab = kind === 2 ? pcm24(bytes) : await decode(bytes); if (g === gen) schedule(ab, seq); }
        catch (e) { console.warn('[voice] could not play a piece of audio:', e && e.message); }
        finally { pending--; P.check(); }
      });
    };
    P.forget = () => { if (!P.busy()) { for (const k of Object.keys(segs)) delete segs[k]; next = 0; } };   // a new turn counts its sentences from 0 again: forget the old ones (only when nothing is playing)
    P.busy = () => sources.size > 0 || pending > 0;
    P.check = () => { if (!P.busy() && P.onIdle) P.onIdle(); };
    P.currentSeq = () => { let cur = 0; const now = ctx.currentTime + 0.01; for (const k of Object.keys(segs)) if (segs[k].start <= now) cur = Math.max(cur, Number(k)); return cur; };
    P.level = () => { an.getByteTimeDomainData(data); let s = 0; for (let i = 0; i < data.length; i++) { const v = (data[i] - 128) / 128; s += v * v; } return Math.min(1, Math.sqrt(s / data.length) * 3.2); };
    P.stop = () => { gen++; for (const s of sources) { try { s.onended = null; s.stop(); } catch (e) { /* already ended */ } } sources.clear(); next = 0; for (const k of Object.keys(segs)) delete segs[k]; chain = Promise.resolve(); pending = 0; };
    P.playedMs = () => { let first = Infinity; for (const k of Object.keys(segs)) first = Math.min(first, segs[k].start); return Number.isFinite(first) ? Math.max(0, (Math.min(ctx.currentTime, next) - first) * 1000) : 0; };   // how much of this reply was actually heard
    P.startOf = (seq) => (segs[seq] ? segs[seq].start : null);
    return P;
  }

  // ───────── microphone frames: loudness → orb, talk-over detection, upload ─────────
  function onFrame(ev) {
    const { pcm, rms } = ev.data;
    const playing = S.player && (S.player.busy() || S.status === 'speaking');
    if (!playing) S.floor = Math.max(0.002, Math.min(rms, S.floor + (rms - S.floor) * 0.003));   // room noise (never learned while SHERZ is talking)
    const bar = playing ? Math.max(PLAY_MIN, S.floor * PLAY_OVER_FLOOR) : Math.max(VOICE_MIN, S.floor * VOICE_OVER_FLOOR);
    const voiced = !S.muted && rms > bar;
    S.userLevel = S.muted ? 0 : Math.min(1, rms * 7);

    if (voiced) { S.lastActivity = performance.now(); S.lastVoiceAt = performance.now(); S.silentMs = 0; S.wasVoiced = true; }
    else { S.silentMs += FRAME_MS; if (S.wasVoiced && S.silentMs >= HANG_MS) { S.wasVoiced = false; S.perceivedSent = false; S.speechEndAt = S.lastVoiceAt; } }

    if (playing && voiced) { S.bargeMs += FRAME_MS; if (S.bargeMs >= BARGE_MS) { S.bargeMs = 0; bargeIn(); } }
    else S.bargeMs = Math.max(0, S.bargeMs - FRAME_MS);

    if (S.ready && !S.muted && S.ws && S.ws.readyState === 1) { try { S.ws.send(pcm); } catch (e) { /* closing */ } }
    else if (!S.ready && !S.muted) { S.pending.push(pcm); if (S.pending.length > PENDING_MAX) S.pending.shift(); }   // spoken while connecting → sent the moment the socket is ready
  }

  function flushPending() {
    const q = S.pending || []; S.pending = [];
    if (S.muted || !S.ws || S.ws.readyState !== 1) return;
    for (const b of q) { try { S.ws.send(b); } catch (e) { return; } }
  }

  function bargeIn() {
    if (!S.player) return;
    const spokenSeq = S.player.currentSeq(), playedMs = Math.round(S.player.playedMs());
    S.player.stop();
    S.replyDone = true;
    if (S.ws && S.ws.readyState === 1) S.ws.send(JSON.stringify({ type: 'barge_in', spokenSeq, playedMs }));
    if (S.turn && S.aiBubble) {                                      // the chat shows only what was heard (the server rewrites the saved copy the same way)
      const heard = S.turn.segs.slice(0, spokenSeq + 1).filter(Boolean).join(' ');
      S.aiBubble.set(heard ? heard + ' …' : '…');
    }
    setCaption('', null);
    setStatus(S.muted ? 'muted' : 'listening');
  }

  // ───────── socket ─────────
  function wsUrl() {
    const base = (B() && B().apiUrl ? B().apiUrl('') : '') || location.origin;
    return base.replace(/^http/i, 'ws').replace(/\/+$/, '') + '/ws/voice';
  }

  async function connect() {
    // what is said while connecting is kept and sent (S.pending), so with the microphone on this already IS listening; "Connecting…" shows only if it takes long
    setStatus(S.micOn && !S.attempts ? (S.muted ? 'muted' : 'listening') : 'connecting');
    const ws = new WebSocket(wsUrl());
    setTimeout(() => { if (S.active && !S.ready && S.ws === ws) setStatus('connecting'); }, 3000);
    ws.binaryType = 'arraybuffer';
    S.ws = ws; S.ready = false;
    ws.onopen = async () => {
      try { if (B().authReady) await B().authReady; } catch (e) { /* guest token may still arrive */ }
      if (ws.readyState !== 1) return;
      const conv = S.convId || (B().getConvId && B().getConvId());
      ws.send(JSON.stringify({ type: 'hello', token: B().getToken(), conversationId: conv && conv !== 'new' ? conv : undefined, lang: B().lang && B().lang(), langLock: !!(B().langLock && B().langLock()), wake: !!S.byWake, screen: !!(window.SherzScreen && window.SherzScreen.can), control: !!(window.SherzControl && window.SherzControl.can), engine: (function () { try { return new URLSearchParams(location.search).get('voiceengine') || undefined; } catch (e) { return undefined; } })() }));
    };
    ws.onmessage = (e) => { if (typeof e.data === 'string') { let m; try { m = JSON.parse(e.data); } catch (x) { return; } onJson(m); } else onAudio(e.data); };
    ws.onclose = () => {
      S.ready = false;
      if (S.ending || ws !== S.ws) return;
      if (S.attempts < RECONNECTS) { S.attempts++; setStatus('connecting'); setTimeout(() => { if (S.active && !S.ending) connect(); }, 700 * S.attempts); }
      else fail(t('Voice isn’t available right now.'));
    };
    ws.onerror = () => { /* onclose follows */ };
  }

  function onAudio(buf) {
    if (!S.player || buf.byteLength < 6) return;
    const dv = new DataView(buf);
    const kind = dv.getUint8(0), seq = dv.getUint32(1);
    S.player.add(kind, seq, new Uint8Array(buf, 5));
  }

  const FRIENDLY = {
    busy: 'Voice is busy right now. Try again in a moment.',
    unauthorized: 'Please sign in again to use voice.',
  };
  function onJson(m) {
    switch (m.type) {
      case 'ready': S.ready = true; S.attempts = 0; flushPending(); if (S.player) S.player.stop(); setStatus(S.muted ? 'muted' : S.micOn ? 'listening' : 'connecting'); if (S.muted) S.ws.send(JSON.stringify({ type: 'mute', on: true })); if (window.SherzControl && window.SherzControl.voiceReady) window.SherzControl.voiceReady(); break;
      case 'state':
        if (S.muted) break;
        if (m.state === 'speaking' && S.replyDone) break;                 // a late state after a talk-over: stay listening
        setStatus(m.state === 'idle' ? 'listening' : m.state);
        break;
      case 'partial': if (!S.muted) setCaption(m.text, 'me'); break;
      case 'ack': S.replyDone = false; S.turn = null; S.aiBubble = null; S.lastActivity = performance.now(); break;   // hands-free greeting ("Eshitayapman"): spoken, shown as a caption, never written into the chat
      case 'transcript':
        if (S.player && S.player.forget) S.player.forget();
        S.lastActivity = performance.now(); S.turns = (S.turns || 0) + 1; S.replyDone = false; S.turn = { segs: [], shown: 0 }; S.aiBubble = null; { const um = detectMood(m.text); S.mood = um === 'calm' ? 'thoughtful' : um; } setCaption(m.text, 'me');
        if (B().addUser && viewing()) S.userBubble = B().addUser(m.text); else { S.userBubble = null; S.skipped = true; }   // the thread is not on screen → it is saved there, not drawn here
        break;
      case 'control': if (window.SherzControl) window.SherzControl.run(String(m.goal || '')); break;
      case 'look': showScreen(m.text); break;                              // SHERZ needs to see something: the app takes one picture of the window in front
      case 'say': if (S.player && S.player.forget) S.player.forget(); S.replyDone = false; S.turn = null; S.aiBubble = null; S.lastActivity = performance.now(); break;      // SHERZ speaks by itself while it works on the computer
      case 'answer': S.lastActivity = performance.now(); if (S.player && S.player.busy()) S.player.stop(); S.replyDone = true; setCaption(m.text, 'me'); if (window.SherzControl && window.SherzControl.heard) window.SherzControl.heard(String(m.text || '')); break;      // "ha, davom et" / "to‘xta"
      case 'again': if (S.player && S.player.forget) S.player.forget(); S.lastActivity = performance.now(); S.replyDone = false; S.turn = { segs: [], shown: 0 }; break;      // the same question, now with the picture
      case 'segment': if (S.turn) S.turn.segs[m.seq] = m.text; S.segText[m.seq] = m.text; { const sm = detectMood(m.text); if (sm !== 'calm') S.mood = sm; } break;
      case 'reply_done':
        S.replyDone = true;
        if (m.conversationId) { const was = viewing(); S.convId = m.conversationId; if (was && B().adopt) B().adopt(m.conversationId); if (!S.threadLabel && B().threadLabel) { S.threadLabel = B().threadLabel(); paintThread(); } }
        if (S.turn && !S.aiBubble && !S.player.busy() && m.text && B().addAi && viewing()) { S.aiBubble = B().addAi(); S.aiBubble.set(m.text); }   // a reply with no audio still shows as text
        if (S.player) S.player.check();
        break;
      case 'interrupted': if (S.aiBubble && m.heard) S.aiBubble.set(m.heard); break;
      case 'turn_metrics': S.lastMetrics = m; paintDebug(); break;
      case 'error': onServerError(m); break;
      case 'limit': end(m.reason === 'idle' ? t('Voice mode ended after a long silence.') : m.reason === 'replaced' ? t('Voice mode is open on another device.') : t('Voice session ended (time limit).')); break;
      default: break;
    }
  }
  async function showScreen(text) {
    const ws = S.ws; S.looking = true; let ok = false, why = '';
    try {
      const seen = await window.SherzScreen.look(text); why = seen.error || '';
      if (seen.file && S.active && ws === S.ws) {
        const fd = new FormData(); fd.append('image', seen.file, 'screen.jpg'); fd.append('mediaInfo', JSON.stringify({ kind: 'screen' }));
        if (S.userBubble && S.userBubble.isConnected && B().showScreen) B().showScreen(S.userBubble, seen.file);
        const r = await B().fetch(B().apiUrl('/api/voice-screen'), { method: 'POST', body: fd }); ok = r.ok && (await r.json()).ok === true;
      }
    } catch (e) { console.warn('[voice] screen:', e && e.message); }
    S.looking = false; S.lastActivity = performance.now();
    if (!ok && S.active && ws === S.ws && ws.readyState === 1) ws.send(JSON.stringify({ type: 'screen', none: true, why }));
  }
  function onServerError(m) {
    if (m.fatal) { fail(FRIENDLY[m.code] ? t(FRIENDLY[m.code]) : t('Voice isn’t available right now.')); return; }
    if (m.code === 'brain_failed' || m.code === 'brain_timeout') toast(t('I didn’t catch that — could you say it again?'));
  }

  // when the browser has played everything of the reply it tells the server (turn-taking depends on it)
  function wirePlayer() {
    S.player.onIdle = () => {
      if (!S.replyDone) return;
      if (S.ws && S.ws.readyState === 1) S.ws.send(JSON.stringify({ type: 'playback', state: 'idle' }));
      setCaption('', null);
      if (S.status === 'speaking') setStatus(S.muted ? 'muted' : 'listening');
    };
    S.player.onSegmentStart = (seq, startAt) => {
      if (!S.ctx) return;   // the session already ended
      const delay = Math.max(0, (startAt - S.ctx.currentTime) * 1000);
      if (seq === 0 && !S.perceivedSent && S.speechEndAt) {                // how long the person waited: end of their speech → first sound
        S.perceivedSent = true;
        const perceived = Math.round(performance.now() + delay - S.speechEndAt);
        if (perceived > 0 && S.ws && S.ws.readyState === 1) S.ws.send(JSON.stringify({ type: 'metric', perceivedMs: perceived }));
        S.lastPerceived = perceived; paintDebug();
      }
      const turn = S.turn;
      setTimeout(() => {
        if (!turn || turn !== S.turn) return;
        const text = turn.segs[seq];
        if (!text) return;
        setCaption(text, 'sherz'); setStatus(S.muted ? 'muted' : 'speaking');
        if (!S.aiBubble && B().addAi) { if (viewing()) S.aiBubble = B().addAi(); else S.skipped = true; }
        turn.shown = Math.max(turn.shown, seq + 1);
        if (S.aiBubble) S.aiBubble.set(turn.segs.slice(0, turn.shown).filter(Boolean).join(' '));
      }, delay);
    };
  }

  function paintDebug() {
    if (!DEBUG || !ui.debug) return;
    const m = S.lastMetrics || {};
    ui.debug.textContent = 'felt ' + (S.lastPerceived != null ? S.lastPerceived + ' ms' : '–') + ' · server ' + (m.afterCommitMs != null ? m.afterCommitMs + ' ms' : '–') +
      ' · waited-for-more ' + (m.holdMs != null ? m.holdMs + ' ms (' + (m.endpointKind || '–') + ')' : '–') + ' · brain ' + (m.brainFirstTokenMs != null ? m.brainFirstTokenMs + ' ms' : '–') + ' · voice ' + (m.ttsFirstByteMs != null ? m.ttsFirstByteMs + ' ms' : '–');
  }

  // ───────── session control ─────────
  function supported() {
    const AC = window.AudioContext || window.webkitAudioContext;
    return !!(AC && window.WebSocket && navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.AudioWorkletNode);
  }

  // the instant "I heard you": a soft two-note chime, played here so it needs no network
  function sleepTone() {                                                       // two soft falling notes: "going back to sleep"
    try {
      const c = S.ctx, t0 = c.currentTime + 0.02;
      [[740, 0], [494, 0.12]].forEach(([f, d]) => {
        const o = c.createOscillator(), e = c.createGain(); o.type = 'sine'; o.frequency.value = f;
        e.gain.setValueAtTime(0, t0 + d); e.gain.linearRampToValueAtTime(0.05, t0 + d + 0.02); e.gain.exponentialRampToValueAtTime(0.0001, t0 + d + 0.26);
        o.connect(e); e.connect(c.destination); o.start(t0 + d); o.stop(t0 + d + 0.28);
      });
    } catch (e) { /* a nicety */ }
  }
  function chime() {
    try {
      const c = S.ctx, t0 = c.currentTime + 0.02;
      [[660, 0], [880, 0.11]].forEach(([f, d]) => {
        const o = c.createOscillator(), e = c.createGain(); o.type = 'sine'; o.frequency.value = f;
        e.gain.setValueAtTime(0, t0 + d); e.gain.linearRampToValueAtTime(0.07, t0 + d + 0.02); e.gain.exponentialRampToValueAtTime(0.0001, t0 + d + 0.28);
        o.connect(e); e.connect(c.destination); o.start(t0 + d); o.stop(t0 + d + 0.3);
      });
    } catch (e) { /* the chime is a nicety */ }
  }
  async function open(opts) {
    const byWake = !!(opts && opts.wake === true);
    if (S.active) { show(); return; }
    if (!B()) { console.warn('[voice] page bridge missing'); return; }
    buildUI();
    if (!supported()) { show(); setStatus('error'); toast(t('Your browser can’t do live voice.')); setTimeout(() => { minimize(); setStatus('idle'); }, 2600); return; }
    S.active = true; S.ending = false; S.attempts = 0; S.muted = false; { const c = B().getConvId && B().getConvId(); S.convId = c && c !== 'new' ? c : null; } S.threadLabel = B().threadLabel ? B().threadLabel() : ''; S.skipped = false; S.turns = 0; paintThread(); S.replyDone = true; S.turn = null; S.aiBubble = null; S.lastMetrics = null; S.lastPerceived = null;
    S.startedAt = Date.now();
    try { if (window.__ttsStop) window.__ttsStop(); if (window.stopListening) window.stopListening(); if (window.__voiceReset) window.__voiceReset(); } catch (e) { /* other audio features are optional */ }
    S.byWake = byWake; S.pending = []; S.adopted = null; S.lastActivity = performance.now(); S.mood = 'calm';
    show(true); setStatus('connecting'); paintMute();
    S.micOn = false; connect();                                                 // the server connection opens while the microphone does
    try {
      // hands-free armed: the microphone is already open — take it over (with the last 1.6 s of sound) instead of opening a new one
      const a = window.SherzWake && window.SherzWake.attachSession ? window.SherzWake.attachSession(onFrame) : null;
      if (a) {
        S.adopted = a; S.ctx = a.ctx; S.pending = a.preroll.map((b) => b); 
        await unlockAudio(S.ctx);
      } else {
        const AC = window.AudioContext || window.webkitAudioContext;
        S.ctx = new AC({ latencyHint: 'interactive' });
        await unlockAudio(S.ctx);
        const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
        if (!S.active) { stream.getTracks().forEach((tr) => tr.stop()); return; }   // closed before the microphone was ready
        S.stream = stream;
        await S.ctx.audioWorklet.addModule(new URL('voice-worklet.js', BASE).href);
        S.src = S.ctx.createMediaStreamSource(S.stream);
        S.node = new AudioWorkletNode(S.ctx, 'sherz-capture', { numberOfInputs: 1, numberOfOutputs: 0 });
        S.node.port.onmessage = onFrame;
        S.src.connect(S.node);
      }
      if (!S.active) return;
      S.player = createPlayer(S.ctx); wirePlayer();
      S.micOn = true; if (S.ready || !S.attempts) setStatus(S.muted ? 'muted' : 'listening');
      if (byWake) chime();
    } catch (e) {
      if (!S.active) return;
      console.warn('[voice] start failed:', e && e.name, e && e.message);
      const denied = e && (e.name === 'NotAllowedError' || e.name === 'SecurityError' || e.name === 'NotFoundError');
      fail(denied ? t('Microphone access was denied.') : t('Voice isn’t available right now.'));
      return;
    }
    S.pingTimer = setInterval(() => { if (S.ws && S.ws.readyState === 1) S.ws.send(JSON.stringify({ type: 'ping' })); }, 20000);
    S.clock = setInterval(tickClock, 1000); tickClock();
    S.quiet = setInterval(checkQuiet, 1000);
    try { if (navigator.wakeLock) S.wake = await navigator.wakeLock.request('screen'); } catch (e) { /* not essential */ }
    if (ui.btn) ui.btn.classList.add('live');
  }

  // A browser keeps audio asleep until the person has touched the page once. Never wait for that forever (the orb used to hang on "Connecting…"):
  // give it a moment, then carry on and wake the audio on the first tap / key, with a plain hint on screen.
  async function unlockAudio(ctx) {
    if (ctx.state !== 'suspended') return;
    await Promise.race([ctx.resume().catch(() => {}), new Promise((r) => setTimeout(r, 900))]);
    if (ctx.state !== 'suspended') return;
    note(t('Tap anywhere once so the browser lets SHERZ use sound.'));
    const go = () => { document.removeEventListener('pointerdown', go, true); document.removeEventListener('keydown', go, true); ctx.resume().catch(() => {}); };
    document.addEventListener('pointerdown', go, true); document.addEventListener('keydown', go, true);
  }

  // hands-free sessions return to standby by themselves (a false trigger, or the chat simply ended)
  function checkQuiet() {
    if (!S.active || !S.byWake || S.muted) return;
    const playing = S.player && S.player.busy();
    if (playing || S.status === 'thinking' || S.status === 'speaking' || S.status === 'connecting') { S.lastActivity = performance.now(); return; }
    if (window.SherzControl && window.SherzControl.running) { S.lastActivity = performance.now(); return; }                      // SHERZ is working for them: stay, to hear "ha" and "to‘xta"
    if (!S.looking && performance.now() - S.lastActivity > idleMs()) { sleepTone(); end('', true); }
  }
  function tickClock() { if (!ui.pillTime) return; const s = Math.floor((Date.now() - S.startedAt) / 1000); ui.pillTime.textContent = Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); }
  document.addEventListener('visibilitychange', async () => { if (S.active && document.visibilityState === 'visible' && navigator.wakeLock) { try { S.wake = await navigator.wakeLock.request('screen'); } catch (e) { /* ignore */ } } });

  function paintMute() {
    if (!ui.muteBtn) return;
    ui.muteBtn.innerHTML = S.muted ? ICON.micOff : ICON.mic;
    ui.muteBtn.setAttribute('aria-pressed', S.muted ? 'true' : 'false');
    ui.muteBtn.setAttribute('aria-label', S.muted ? t('Unmute') : t('Mute'));
    ui.muteBtn.title = ui.muteBtn.getAttribute('aria-label');
    ui.muteBtn.classList.toggle('on', S.muted);
  }
  function setMuted(on) {
    S.muted = !!on; paintMute();
    if (S.ws && S.ws.readyState === 1) S.ws.send(JSON.stringify({ type: 'mute', on: S.muted }));
    if (S.muted) { setCaption('', null); if (S.status === 'listening' || S.status === 'idle') setStatus('muted'); }
    else if (S.status === 'muted') setStatus('listening');
  }

  function cleanup() {
    clearInterval(S.pingTimer); clearInterval(S.clock); clearInterval(S.quiet);
    try { if (S.ws) { S.ws.onclose = null; if (S.ws.readyState === 1) S.ws.send(JSON.stringify({ type: 'end' })); S.ws.close(); } } catch (e) { /* closing */ }
    try { if (S.player) S.player.stop(); } catch (e) { /* ok */ }
    try { if (S.node) { S.node.port.onmessage = null; S.node.disconnect(); } if (S.src) S.src.disconnect(); } catch (e) { /* ok */ }
    try { if (S.stream) S.stream.getTracks().forEach((tr) => tr.stop()); } catch (e) { /* ok */ }
    const hadAdopted = !!S.adopted;
    if (S.adopted) { try { S.adopted.detach(); } catch (e) { /* ok */ } S.adopted = null; }
    else { try { if (S.ctx && S.ctx.state !== 'closed') S.ctx.close(); } catch (e) { /* ok */ } }          // no hands-free microphone to give back: close our own
    if (!hadAdopted && window.SherzWake && window.SherzWake.sessionEnded) { try { window.SherzWake.sessionEnded(); } catch (e) { /* ok */ } }   // app: the native detector listens again
    try { if (S.wake) S.wake.release(); } catch (e) { /* ok */ }
    S.ws = S.ctx = S.stream = S.node = S.src = S.player = S.wake = null; S.ready = false;
  }

  function end(message, quiet) {
    if (!S.active) return;
    S.ending = true; S.active = false;
    cleanup();
    if (ui.screen) {
      const scr = ui.screen;
      if (S.shown && !reduceMotion()) {                                // shrink back into the header orb, then hide
        setOrigin(); scr.classList.remove('vm-grow'); scr.classList.add('vm-shrink');
        setTimeout(() => { scr.classList.remove('open', 'vm-shrink'); }, 430);
      } else scr.classList.remove('open');
      ui.pill.classList.remove('show'); document.documentElement.classList.remove('vm-open');
    }
    S.shown = false; setCaption('', null);
    if (ui.btn) ui.btn.classList.remove('live');
    if (window.__orbSetState) { try { window.__orbSetState('idle'); } catch (e) { /* ok */ } }
    S.status = 'idle';
    const convId = S.convId, label = S.threadLabel, here = viewing();
    if (here && B() && B().adopt && convId) B().adopt(convId);
    if (B() && B().refresh && convId) setTimeout(() => B().refresh(convId), 1200);       // the saved transcript (incl. a talked-over reply's heard part) replaces the live bubbles
    if (message) note(message);
    else if (!here && label && S.turns) note(t('Transcript saved to') + ' ' + label);
    window.dispatchEvent(new CustomEvent('sherz:voice-end'));
  }

  // a short message after the screen is gone (time limit, another device took over …)
  function note(message) {
    const n = el('div', 'vm-note'); n.textContent = message; n.setAttribute('role', 'status');
    document.body.appendChild(n); requestAnimationFrame(() => n.classList.add('show'));
    setTimeout(() => { n.classList.remove('show'); setTimeout(() => n.remove(), 300); }, 4200);
  }

  function fail(message) {
    toast(message);
    if (S.shown) { setStatus('error'); setTimeout(() => end(), 2200); } else end(message);
  }

  // ───────── the orb ─────────
  const COL = {
    idle: [150, 150, 175], connecting: [150, 150, 175], muted: [120, 120, 140], error: [239, 68, 68],
    listening: [74, 222, 128], thinking: [59, 130, 246], speaking: [0, 229, 255],
  };
  // ───────── emotional aura: SHERZ's mood as light around the orb ─────────
  // The mood is read from the words being spoken (and, until the first words arrive, from the person's own words) — no extra server work, no delay.
  const MOODS = { calm: [96, 165, 250], thoughtful: [129, 140, 248], joyful: [251, 191, 36], empathetic: [244, 114, 182], energetic: [251, 113, 60] };
  const AP = "[‘'’`ʻʼ]";                                                                   // every apostrophe Uzbek is typed with
  const wordsRx = (alts) => new RegExp('(?<![\\p{L}\\p{N}])(?:' + alts.replace(/'/g, AP) + ')', 'giu');   // \b only knows Latin letters, so the start of a word is checked with Unicode letters
  const MOOD_WORDS = {
    empathetic: wordsRx("sorry|sad|hurt|hurts|lonely|alone|tired|exhausted|stress(?:ed)?|anxious|anxiety|worried|worry|miss(?:ed|ing)?|lost|cry(?:ing)?|pain|grief|difficult|tough|hard time|here for you|i'm here|understand how|afsus|qiyin|xafa|g'am|yolg'iz|charcha\\p{L}*|xavotir|dard|yig'l\\p{L}*|uzr|kechir\\p{L}*|ko'ngil|жаль|грустн\\p{L}*|тяжел\\p{L}*|тяжко|трудно|одинок\\p{L}*|устал\\p{L}*|волну\\p{L}*|тревож\\p{L}*|боль\\p{L}*|плач\\p{L}*|прост(?:и|ите)|сочувству\\p{L}*|переживаю\\p{L}*"),
    joyful: wordsRx("haha+|great|awesome|wonderful|congrat\\p{L}*|happy|glad|love|loved|yay|amazing|fantastic|celebrat\\p{L}*|delighted|so good|zo'r|ajoyib|tabrik\\p{L}*|xursand\\p{L}*|quvon\\p{L}*|baxt\\p{L}*|rahmat|ура|здорово|отлично|рад|рада|поздравля\\p{L}*|класс|прекрасн\\p{L}*|супер|замечательн\\p{L}*|[😊😄😁😃🎉🥳😍]"),
    energetic: wordsRx("let's go|let's do|come on|go for it|do it|hurry|quick(?:ly)?|ready|challenge|power|boom|kettik|tezroq|harakat\\p{L}*|olg'a|давай\\p{L}*|вперёд|вперед|быстр\\p{L}*|поехали|заряд\\p{L}*|энерги\\p{L}*"),
    thoughtful: wordsRx("hmm+|think|thinking|consider|maybe|perhaps|wonder|depends|idea|reflect\\p{L}*|let me think|o'yla\\p{L}*|balki|ehtimol|nima uchun|sabab|fikr\\p{L}*|думаю|возможно|может быть|интересно|размыш\\p{L}*|подума\\p{L}*|почему"),
  };
  function detectMood(text) {
    const x = String(text || ''); if (!x.trim()) return 'calm';
    const score = {}; let best = 'calm', top = 0;
    for (const k of ['empathetic', 'joyful', 'energetic', 'thoughtful']) { const m = x.match(MOOD_WORDS[k]); score[k] = m ? m.length : 0; if (score[k] > top) { top = score[k]; best = k; } }   // ties go to the first listed: warmth wins over energy over thought
    if (top) return best;
    const bang = (x.match(/!/g) || []).length;
    if (bang >= 2) return 'energetic'; if (bang === 1) return 'joyful';
    if (/\?|…|\.\.\./.test(x)) return 'thoughtful';
    return 'calm';
  }
  const moodNow = [96, 165, 250];

  let raf = 0, cur = [150, 150, 175], T = 0, smooth = 0;
  function startDraw() { if (!raf) raf = requestAnimationFrame(draw); }
  // the SHERZ "S" (same outline as sherz-icon.svg) sits in the middle of the orb and breathes with the sound
  let GLYPH = null; try { GLYPH = new Path2D('M1286 406Q1286 199 1132.5 89.5Q979 -20 682 -20Q411 -20 257.0 76.0Q103 172 59 367L344 414Q373 302 457.0 251.5Q541 201 690 201Q999 201 999 389Q999 449 963.5 488.0Q928 527 863.5 553.0Q799 579 616 616Q458 653 396.0 675.5Q334 698 284.0 728.5Q234 759 199.0 802.0Q164 845 144.5 903.0Q125 961 125 1036Q125 1227 268.5 1328.5Q412 1430 686 1430Q948 1430 1079.5 1348.0Q1211 1266 1249 1077L963 1038Q941 1129 873.5 1175.0Q806 1221 680 1221Q412 1221 412 1053Q412 998 440.5 963.0Q469 928 525.0 903.5Q581 879 752 842Q955 799 1042.5 762.5Q1130 726 1181.0 677.5Q1232 629 1259.0 561.5Q1286 494 1286 406Z'); } catch { GLYPH = null; }
  // the real SHERZ mark (the same file the header orb uses); the letter outline below is only the fallback while it loads / if it is missing
  const LOGO = new Image(); let logoOk = false;
  LOGO.onload = () => { logoOk = LOGO.naturalWidth > 0; }; LOGO.onerror = () => { logoOk = false; };
  try { LOGO.src = new URL('sherz-glyph.png', BASE).href; } catch (e) { /* fallback glyph */ }     // the metallic SHERZ mark (same artwork as the app icon and the splash screen)
  function drawGlyph(g, cx, cy, R, L) {
    if (logoOk) {
      const size = R * (1.25 + L * 0.22);                               // the metallic mark itself (transparent artwork — no square, no crop), swelling a little with the sound
      const bg = g.createRadialGradient(cx, cy, 0, cx, cy, size * 0.78);   // a soft dark glow behind it so the silver reads on any orb colour; it fades to nothing, so there is no edge
      bg.addColorStop(0, 'rgba(6,6,10,0.92)'); bg.addColorStop(0.62, 'rgba(6,6,10,0.78)'); bg.addColorStop(1, 'rgba(6,6,10,0)');
      g.save(); g.fillStyle = bg; g.beginPath(); g.arc(cx, cy, size * 0.78, 0, 6.2832); g.fill();
      g.drawImage(LOGO, cx - size / 2, cy - size / 2, size, size);
      g.restore();
      return;
    }
    if (!GLYPH) return;
    const k = (R * (1.02 + L * 0.34)) / 1450;                        // ~ the orb's radius tall, swelling with the level
    g.save();
    g.translate(cx, cy); g.scale(k, -k); g.translate(-672, -705);    // font outlines are y-up; centre the glyph box
    g.shadowColor = 'rgba(255,255,255,' + (0.35 + L * 0.5) + ')'; g.shadowBlur = (10 + L * 26) / k * 0.35;
    g.fillStyle = 'rgba(255,255,255,' + (0.88 + L * 0.12) + ')';
    g.fill(GLYPH);
    g.restore();
  }

  function draw() {
    raf = 0;
    if (!ui.canvas || !S.shown) return;                              // nothing is drawn (or scheduled) while the screen is minimized
    {
      const c = ui.canvas, g = c.getContext('2d');
      { const css = c.offsetWidth || 360, n = Math.max(240, Math.min(1400, Math.round(css * Math.min(window.devicePixelRatio || 1, 3))));
        if (c.width !== n) { c.width = n; c.height = n; } }                            // one canvas pixel per screen pixel → no blur from scaling
      const W = 760, H = 760, cx = W / 2, cy = H / 2;
      g.setTransform(c.width / W, 0, 0, c.height / H, 0, 0); g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high';
      const st = S.status;
      const target = COL[st] || COL.idle;
      for (let i = 0; i < 3; i++) cur[i] += (target[i] - cur[i]) * 0.07;
      const mt = MOODS[S.mood] || MOODS.calm;
      for (let i = 0; i < 3; i++) moodNow[i] += (mt[i] - moodNow[i]) * 0.04;            // moods melt into each other, they never jump
      let raw = 0;
      if (st === 'listening') raw = S.userLevel;
      else if (st === 'speaking' && S.player) raw = S.player.level();
      else if (st === 'thinking') raw = 0.18 + 0.1 * Math.sin(T * 3);
      else if (st === 'connecting') raw = 0.12 + 0.06 * Math.sin(T * 2);
      else raw = 0.05;
      smooth += (raw - smooth) * (raw > smooth ? 0.35 : 0.08);                       // quick attack, slow release
      const calm = reduceMotion() ? 0.35 : 1;
      T += 0.016;
      g.clearRect(0, 0, W, H);
      const R = W * 0.26, L = smooth * calm;
      const tint = st === 'speaking' || st === 'thinking' ? 0.65 : 0.25;                  // the orb takes on the mood most while SHERZ is the one expressing it
      const oc = [cur[0] + (moodNow[0] - cur[0]) * tint, cur[1] + (moodNow[1] - cur[1]) * tint, cur[2] + (moodNow[2] - cur[2]) * tint];
      const rgb = (a) => 'rgba(' + (oc[0] | 0) + ',' + (oc[1] | 0) + ',' + (oc[2] | 0) + ',' + a + ')';
      if (ui.screen) {                                                                    // ambient light across the whole screen, breathing with the voice
        const av = (moodNow[0] | 0) + ',' + (moodNow[1] | 0) + ',' + (moodNow[2] | 0), aa = (0.16 + L * 0.3).toFixed(2);
        if (ui._aura !== av) { ui._aura = av; ui.screen.style.setProperty('--vm-aura', av); }
        if (ui._auraA !== aa) { ui._auraA = aa; ui.screen.style.setProperty('--vm-aura-a', aa); }
      }
      const GR = Math.min(W * 0.5, R * (1.9 + L * 0.8));                              // the glow must fade out before the canvas edge (no square)
      const glow = g.createRadialGradient(cx, cy, R * 0.5, cx, cy, GR);
      glow.addColorStop(0, rgb(0.34)); glow.addColorStop(1, rgb(0));
      g.fillStyle = glow; g.beginPath(); g.arc(cx, cy, GR, 0, 6.2832); g.fill();
      const rings = st === 'thinking' ? 2 : 3;
      for (let k = rings; k >= 0; k--) {
        const amp = (4 + 46 * L) * (1 - k * 0.18), base = R * (1 + k * 0.075 + L * 0.12), sp = (st === 'thinking' ? 0.9 : 1.6) + k * 0.35, lobes = 3 + k;
        g.beginPath();
        for (let i = 0; i <= 96; i++) {
          const a = (i / 96) * 6.2832, r = base + amp * Math.sin(a * lobes + T * sp + k * 1.7) * 0.5 + amp * 0.35 * Math.sin(a * (lobes + 2) - T * sp * 0.7);
          const x = cx + Math.cos(a) * r, y = cy + Math.sin(a) * r;
          if (i) g.lineTo(x, y); else g.moveTo(x, y);
        }
        g.closePath();
        if (k === 0) {
          const core = g.createRadialGradient(cx - R * 0.25, cy - R * 0.3, R * 0.1, cx, cy, base * 1.05);
          core.addColorStop(0, 'rgba(255,255,255,' + (0.55 + L * 0.3) + ')');
          core.addColorStop(0.35, rgb(0.95));
          core.addColorStop(1, st === 'speaking' ? 'rgba(' + ((moodNow[0] * 0.5) | 0) + ',' + ((moodNow[1] * 0.4) | 0) + ',' + ((moodNow[2] * 0.85) | 0) + ',0.9)' : rgb(0.55));
          g.fillStyle = core; g.fill();
        } else { g.strokeStyle = rgb(0.5 - k * 0.1); g.lineWidth = 3; g.stroke(); }
      }
      drawGlyph(g, cx, cy, R, L);
    }
    raf = requestAnimationFrame(draw);
  }

  // ───────── boot ─────────
  // hands-free switches in the menu
  function bindWake() {
    const on = document.getElementById('wakeOn'), hey = document.getElementById('wakeHey'), note = document.getElementById('wakeNote'), sec = document.getElementById('hubWakeSec');
    const W = window.SherzWake; if (!on || !W || on._bound) return; on._bound = true;
    sec.hidden = false;
    // what the browser's recognizer last heard (so a mis-hearing is visible, not a mystery) + which language it listens in for the wake word
    let heardEl = document.getElementById('wakeHeard'), langEl = document.getElementById('wakeLang');
    if (!heardEl) { heardEl = document.createElement('div'); heardEl.id = 'wakeHeard'; heardEl.className = 'hub-note'; heardEl.setAttribute('data-no-i18n', ''); note.parentNode.insertBefore(heardEl, note); }
    if (!langEl) {
      const row = document.createElement('label'); row.className = 'hub-note'; row.textContent = t('Wake word listens in') + ' ';
      langEl = document.createElement('select'); langEl.id = 'wakeLang'; langEl.className = 'hub-input';
      [['en', 'English (best for “SHERZ”)'], ['ru', 'Русский'], ['uz', 'O‘zbek']].forEach(([v, n]) => { const o = document.createElement('option'); o.value = v; o.textContent = n; langEl.appendChild(o); });
      row.appendChild(langEl); note.parentNode.insertBefore(row, note);
      langEl.addEventListener('change', () => W.setLang(langEl.value));
    }
    let sbEl = document.getElementById('wakeStandby');
    if (!sbEl) {
      const row = document.createElement('label'); row.className = 'hub-note'; row.textContent = t('Microphone in standby') + ' ';
      sbEl = document.createElement('select'); sbEl.id = 'wakeStandby'; sbEl.className = 'hub-input';
      [['always', 'Always on'], ['10', 'Let go after 10 min idle'], ['2', 'Let go after 2 min idle']].forEach(([v, n]) => { const o = document.createElement('option'); o.value = v; o.textContent = t(n); sbEl.appendChild(o); });
      row.appendChild(sbEl); note.parentNode.insertBefore(row, note);
      sbEl.addEventListener('change', () => W.setStandby(sbEl.value));
    }
    const paint = () => {
      const st = W.status(); on.checked = st.on; hey.checked = st.hey; hey.disabled = !st.on; hey.parentNode.hidden = st.engine === 'sherz-local';
      let msg = '';
      if (st.state === 'unsupported') msg = window.SherzWakeTeach && window.SherzWakeTeach.needed ? t('Teach SHERZ your voice first. Until then it can’t hear “SHERZ” in this app.') : t('Your browser can’t listen for a wake word.');
      else if (st.on && st.state === 'blocked') msg = t('Allow the microphone to use the wake word.');
      else if (st.on) msg = st.cloud ? t('Testing mode: your browser’s speech service listens for the wake word. A private on-device model replaces this before launch.') : t('The wake word is detected on this device; audio is sent only after “SHERZ”.');
      if (st.on && st.state === 'paused') msg = t('Listening is paused so your microphone is free. Touch, type or come back to this tab to listen again.');
      else if (st.on && st.state === 'armed' && st.cloud) msg = (msg ? msg + ' ' : '') + t('The browser always shows a recording light while it listens for “SHERZ” — that cannot be hidden on the web (the phone app can).');
      if (st.on && st.suspended && st.state !== 'session') msg = t('Tap anywhere once so the browser lets SHERZ use sound.');
      if (st.on && st.state === 'armed' && st.idleLeft != null) { const m = Math.max(1, Math.ceil(st.idleLeft / 60)); msg = (msg ? msg + ' ' : '') + t('Microphone lets go in about {n} min if you do nothing.').replace('{n}', m); }
      if (st.err === 'lang-fallback') msg = t('This browser cannot recognize that language for the wake word, so it is listening in English instead. Chrome supports Uzbek best.') + (msg ? ' ' + msg : '');
      if (st.err === 'local') msg = t('The wake word detector could not start. Restart SHERZ.');
      if (st.err === 'network') msg = t('The browser’s speech service can’t be reached — check the internet connection. (Chrome works best.)');
      else if (st.err === 'audio-capture') msg = t('No microphone found.');
      note.textContent = msg;
      if (heardEl) { const fresh = st.heard && Date.now() - st.heardAt < 15000; heardEl.hidden = !st.on || st.state === 'unsupported' || st.state === 'paused' || !!st.native; heardEl.textContent = st.state === 'session' ? t('SHERZ is listening to you now.') : fresh ? t('Heard:') + (st.recActive ? ' (' + st.recActive + ')' : '') + ' “' + st.heard + '”' : t('Waiting for “SHERZ”…'); }
      if (langEl) { langEl.parentNode.hidden = !!st.native || !st.cloud; if (langEl.value !== st.recLang) langEl.value = st.recLang; }
      if (sbEl) sbEl.parentNode.hidden = !!st.native;                                  // the phone app listens in the background by itself: neither choice applies
      if (sbEl && sbEl.value !== st.standby) sbEl.value = st.standby;
      const orb = document.getElementById('orbShell');
      if (orb) orb.title = st.on && st.state === 'armed' ? (st.hey ? t('Say “Hey SHERZ” — or tap') : t('Say “SHERZ” — or tap')) : 'SHERZ';
    };
    on.addEventListener('change', async () => { await W.enable(on.checked); paint(); });
    hey.addEventListener('change', () => { W.setHey(hey.checked); paint(); });
    W.onChange(paint); paint();
  }
  // the quiet text box is visible from the start (once per page load; if the person closes it, it stays closed)
  function openTextBar() {
    if (openTextBar.done || !supported()) return;
    const shell = document.getElementById('composerShell'), tog = document.getElementById('kbdToggle');
    if (!shell || !tog) return;
    openTextBar.done = true;
    if (shell.classList.contains('collapsed')) tog.click();
  }
  function boot() { const C = window.Capacitor, app = !!(C && C.isNativePlatform && C.isNativePlatform()), wake = !!(C && C.isPluginAvailable && C.isPluginAvailable('SherzVoice')); const hide = supported() && !(app && !wake); document.documentElement.classList.toggle('vm-ok', hide); ensureButton(); if (supported()) { buildUI(); } bindWake(); if (hide) openTextBar(); }   // in the app, until the on-phone wake word exists: the app opens on the voice row (wave · mic · keyboard) and the mic in the text bar starts live voice
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
  // the bar is built by the page; try again shortly in case it was not there yet
  setTimeout(boot, 800); setTimeout(boot, 2500);

  function toggle() { if (S.active && !S.shown) show(); else if (S.active) end(); else open(); }
  window.SherzVoice = { get idleSeconds() { return idleMs() / 1000; }, set idleSeconds(n) { try { localStorage.setItem(IDLE_KEY, String(Math.max(8, Math.min(60, parseInt(n, 10) || IDLE_DEFAULT_S)))); } catch (e) { /* private window */ } }, detectMood, open, end, toggle, supported, show, minimize, setMuted, get active() { return S.active; }, send(o) { if (!S.active || !S.ready || !S.ws || S.ws.readyState !== 1) return false; S.ws.send(JSON.stringify(o)); return true; }, _state: S };
})();
