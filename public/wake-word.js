// public/wake-word.js — hands-free "SHERZ": keeps one microphone open (on by default while the app is open; the person can switch it off), listens for the wake word
// with a swappable detector, remembers the last ~1.6 s of sound (pre-roll) and hands the SAME microphone to the voice session,
// so the first words after "SHERZ" are never lost.   Global: window.SherzWake
//
// A detector is { name, cloud, available(), create({ getMode, lang, onWake }) → { start(), stop(), feed(int16Frame) } }.
// Register the real model later with SherzWake.registerEngine('model', …) — nothing else in the page changes.
(function () {
  'use strict';
  const LS_ON = 'sherz.wake.on', LS_HEY = 'sherz.wake.hey', LS_LANG = 'sherz.wake.lang', LS_STANDBY = 'sherz.wake.standby';
  const RING_FRAMES = 40;                     // 40 × 40 ms = 1.6 s of pre-roll
  const COOLDOWN_MS = 2500;
  const RESUME_HOLD_MS = 600;                 // after a voice session: do not listen at once (SHERZ's own last words)
  const BASE = (document.currentScript && document.currentScript.src) || location.href;
  const M = () => window.SherzWakeMatch;

  const W = {
    on: false, hey: false, state: 'off',      // off | starting | armed | paused | session | blocked | unsupported
    ctx: null, stream: null, src: null, node: null, det: null, engine: null,
    ring: [], sink: null, lastWakeAt: 0, resumeTimer: 0, level: 0, listeners: new Set(), heard: '', heardAt: 0, err: '',
  };
  const engines = [];                          // checked in order; the first one that is available() wins

  const get = (k) => { try { return localStorage.getItem(k); } catch (e) { return null; } };
  const set = (k, v) => { try { localStorage.setItem(k, v); } catch (e) { /* private window */ } };
  const lang = () => (window.SherzI18n && window.SherzI18n.lang) || document.documentElement.lang || 'en';
  const emit = () => { document.documentElement.setAttribute('data-wake', W.state); for (const f of W.listeners) { try { f(api.status()); } catch (e) { /* listener bug */ } } };
  function setState(s) { if (W.state === s) return; W.state = s; emit(); }

  // ───────── detectors ─────────
  // Stand-in: the browser's own speech recognizer, matched against "SHERZ". Good enough to feel the whole flow today.
  // PRIVACY: Chrome/Safari send this audio to their speech service — it is for testing only; the real on-device model replaces it.
  // "SHERZ" is a brand word, not an Uzbek or Russian one: the English recognizer is the most reliable at writing it, so that is the default; the person can pick another in the menu.
  const BCP = { en: 'en-US', ru: 'ru-RU', uz: 'uz-UZ' };
  const pickLang = (ui) => { const c = get(LS_LANG); return c && BCP[c] ? BCP[c] : 'en-US'; };
  const isNativeApp = () => { try { return !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform()); } catch (e) { return false; } };   // mobilefix
  const webSpeech = {
    name: 'standin-webspeech', cloud: true,
    available: () => !isNativeApp() && !window.SherzNativeHost && !!(      /* the desktop app has no online recognizer: wake-local.js hears the word there */
      window.SpeechRecognition || window.webkitSpeechRecognition),
    create({ getMode, lang: getLang, onWake }) {
      const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
      let rec = null, running = false, retryTimer = 0, lang0 = null, fails = 0, starts = [];
      function spawn() {
        if (!running) return;
        try {
          rec = new SR();
          rec.continuous = true; rec.interimResults = true; rec.maxAlternatives = 5;
          rec.lang = lang0 || pickLang(getLang());
          api._lang(rec.lang);
          rec.onresult = (ev) => {
            for (let i = ev.resultIndex; i < ev.results.length; i++) {
              const alts = []; for (let j = 0; j < ev.results[i].length; j++) alts.push(ev.results[i][j].transcript);
              api._heard(alts[0]);
              if (M().matchWake(alts, getMode())) { onWake({ heard: alts[0] }); return; }
            }
          };
          rec.onerror = (e) => {
            if (e.error === 'language-not-supported' && rec.lang !== 'en-US') { lang0 = 'en-US'; api._error('lang-fallback'); }          // e.g. no Uzbek model in this browser → English still hears "Sherz" — and the menu says so
            else if (e.error === 'not-allowed' || e.error === 'service-not-allowed') { running = false; api._fail('blocked'); }
            else if (e.error === 'network' || e.error === 'audio-capture') api._error(e.error);       // the browser's speech service is unreachable / no microphone: say so in the menu
            else if (e.error !== 'no-speech' && e.error !== 'aborted') api._error(e.error);
          };
          rec.onend = () => { if (!running) return; const n = Date.now(); starts = starts.filter((x) => n - x < 30000); starts.push(n); if (starts.length > 6) { running = false; api._fail('blocked'); return; } fails++; retryTimer = setTimeout(spawn, Math.min(4000, 400 * fails)); };   // mobilefix: never beep in a loop
          rec.onstart = () => { fails = 0; if (W.err !== 'lang-fallback') api._error(''); };
          rec.start();
        } catch (e) { if (running) retryTimer = setTimeout(spawn, 1000); }
      }
      return {
        start() { if (running) return; running = true; spawn(); },
        stop() { running = false; clearTimeout(retryTimer); try { if (rec) { rec.onend = null; rec.onresult = null; rec.abort(); } } catch (e) { /* ok */ } rec = null; },
        feed() { /* listens to the microphone itself */ },
      };
    },
  };
  engines.push(webSpeech);

  function pickEngine() { return engines.find((e) => { try { return e.available(); } catch (x) { return false; } }) || null; }

  // ───────── native engine (the Capacitor app) ─────────
  // Inside the phone app the wake word is detected by the on-device model in the SherzVoice plugin (Picovoice Porcupine, a foreground service): the WebView does NOT
  // open a microphone while waiting, nothing is sent anywhere before "SHERZ", and it works with the screen off. On wake the plugin lets go of the microphone and
  // the normal voice session opens its own (the WebView is allowed to, and the app's WebView is never blocked by the browser's autoplay rules).
  // In a normal browser (or an app build without the plugin) none of this is used and the browser detector above runs as before.
  let NV = (() => { try { const C = window.Capacitor; if (!C || typeof C.isNativePlatform !== 'function' || !C.isNativePlatform()) return null; return (C.Plugins && C.Plugins.SherzVoice) || (typeof C.registerPlugin === 'function' ? C.registerPlugin('SherzVoice') : null); } catch (e) { return null; } })();
  let nativeBound = false;
  const nativeEngine = { name: 'porcupine', cloud: false };
  async function startNative() {
    setState('starting');
    if (!nativeBound) {
      nativeBound = true;
      try {
        NV.addListener('wake', (info) => { if (W.state === 'armed' || W.state === 'paused') { setState('armed'); wake(info || { heard: 'native' }); } });
        NV.addListener('state', (e) => { if (e && e.error) api._error(String(e.error)); });
      } catch (e) { nativeBound = false; }
    }
    try {
      const r = await NV.start();
      W.native = true; W.engine = nativeEngine; W.err = '';
      setState(r && r.permission === 'denied' ? 'blocked' : 'armed');
      return true;
    } catch (e) {
      const code = String((e && (e.code || e.message)) || '');
      if (/UNIMPLEMENTED|not implemented|not available/i.test(code)) { NV = null; W.native = false; return false; }       // this build has no plugin → browser path
      W.native = true; setState(/denied|permission/i.test(code) ? 'blocked' : 'unsupported'); api._error(/denied|permission/i.test(code) ? '' : code.slice(0, 80));
      return true;
    }
  }

  // ───────── microphone + pre-roll ─────────
  function onFrame(ev) {
    const { pcm, rms } = ev.data;
    if (W.sink) { W.sink(ev); return; }                       // a voice session owns the frames now
    W.ring.push(pcm.slice(0)); if (W.ring.length > RING_FRAMES) W.ring.shift();
    W.level += (Math.min(1, rms * 7) - W.level) * 0.3;
    if (W.det) { try { W.det.feed(new Int16Array(pcm)); } catch (e) { /* detector bug must not stop the mic */ } }
  }

  async function openMic() {
    if (W.ctx) return true;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC || !window.AudioWorkletNode || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return false;
    W.ctx = new AC({ latencyHint: 'interactive' });
    W.ctx.onstatechange = () => emit();
    W.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
    await W.ctx.audioWorklet.addModule(new URL('voice-worklet.js', BASE).href);
    W.src = W.ctx.createMediaStreamSource(W.stream);
    W.node = new AudioWorkletNode(W.ctx, 'sherz-capture', { numberOfInputs: 1, numberOfOutputs: 0 });
    W.node.port.onmessage = onFrame;
    W.src.connect(W.node);
    W.stream.getTracks().forEach((t) => { t.onended = () => { if (W.on && W.state !== 'off') { closeMic(); setTimeout(() => { if (W.on) start(); }, 1500); } }; });
    if (W.ctx.state === 'suspended') { W.ctx.resume().catch(() => {}); }          // NOT awaited: without a tap the browser keeps this promise pending, which used to leave the app stuck in "starting" — armResume() resumes it on the first touch
    return true;
  }
  function closeMic() {
    try { if (W.node) { W.node.port.onmessage = null; W.node.disconnect(); } if (W.src) W.src.disconnect(); } catch (e) { /* ok */ }
    try { if (W.stream) W.stream.getTracks().forEach((t) => { t.onended = null; t.stop(); }); } catch (e) { /* ok */ }
    try { if (W.ctx && W.ctx.state !== 'closed') W.ctx.close(); } catch (e) { /* ok */ }
    W.ctx = W.stream = W.src = W.node = null; W.ring = [];
  }
  // browsers keep a new AudioContext suspended until the person has touched the page once
  function armResume() {
    const go = () => { document.removeEventListener('pointerdown', go, true); document.removeEventListener('keydown', go, true); if (W.ctx && W.ctx.state === 'suspended') W.ctx.resume().catch(() => {}); };
    document.addEventListener('pointerdown', go, true); document.addEventListener('keydown', go, true);
  }

  function startDetector() {
    stopDetector();
    const eng = pickEngine();
    if (!eng) { setState('unsupported'); return; }
    W.engine = eng;
    W.det = eng.create({ getMode: () => (W.hey ? 'hey' : 'plain'), lang, onWake: (info) => wake(info) });
    W.det.start();
  }
  function stopDetector() { try { if (W.det) W.det.stop(); } catch (e) { /* ok */ } W.det = null; }

  function wake(info) {
    if (W.state !== 'armed' || W.hold) return;
    const now = Date.now();
    if (now - W.lastWakeAt < COOLDOWN_MS) return;
    W.lastWakeAt = now;
    if (!window.SherzVoice || window.SherzVoice.active) return;
    const orb = document.getElementById('orbShell');
    if (orb) { orb.classList.remove('wake-hit'); void orb.offsetWidth; orb.classList.add('wake-hit'); }
    document.dispatchEvent(new CustomEvent('sherz:wake', { detail: info || {} }));
    if (W.native) setState('session');                              // the plugin has already let go of the microphone
    window.SherzVoice.open({ wake: true });
  }

  // ───────── public: start / stop ─────────
  async function start() {
    if (!W.on || W.hold) return;
    if (W.state === 'session') return;
    if (NV && await startNative()) return;
    setState('starting');
    try {
      const ok = await openMic();
      if (W.hold) { closeMic(); setState('paused'); return; }          // a voice message started meanwhile
      if (!ok || !pickEngine()) { setState('unsupported'); closeMic(); return; }
      if (W.ctx.state === 'suspended') armResume();
      startDetector();
      if (W.state !== 'blocked') setState('armed');
    } catch (e) {
      closeMic();
      setState(e && (e.name === 'NotAllowedError' || e.name === 'SecurityError' || e.name === 'NotFoundError') ? 'blocked' : 'unsupported');
    }
  }
  function stop() { if (W.native && NV) { try { NV.stop(); } catch (e) { /* ok */ } } stopDetector(); closeMic(); setState('off'); }

  // ───────── standby: when does the microphone really let go? ─────────
  // A browser can only hear "SHERZ" while the microphone is open, and it shows the recording light the whole time — that cannot be hidden on the web.
  // What we CAN do is let go of the microphone when nobody is around: after a while with no touch / key / mouse movement (the person's choice: never, 10 min, 2 min),
  // and when the tab has been in the background for a minute. Any touch, key, mouse move or coming back to the tab listens again at once.
  const STANDBY = { always: 0, '10': 10 * 60000, '2': 2 * 60000 };
  const standbyMode = () => { const v = get(LS_STANDBY); return v in STANDBY ? v : 'always'; };
  const DESK = !!(window.SherzNativeHost && window.SherzNativeHost.kind === 'desktop');      // the desktop app is meant to hear "SHERZ" while the person works in another program
  let lastTouch = Date.now(), hiddenAt = 0, lastX = -1e6, lastY = -1e6;
  function pause() { if (W.state !== 'armed' || W.native) return; stopDetector(); closeMic(); setState('paused'); }
  // only REAL activity counts: Chrome / Edge send "pointermove" again at the very same spot whenever the page changes under a resting mouse (animations, scrolling),
  // which used to keep the idle clock at zero forever — so a move must actually go somewhere, and script-made events are ignored
  function touch(ev) {
    if (ev && ev.isTrusted === false) return;
    if (ev && ev.type === 'pointermove') {
      const x = ev.screenX, y = ev.screenY;
      if (Math.hypot(x - lastX, y - lastY) < 8) return;
      lastX = x; lastY = y;
    }
    const was = Date.now() - lastTouch; lastTouch = Date.now();
    if (W.state === 'paused' && W.on && was > 1000 && document.visibilityState === 'visible') start();
  }
  ['pointerdown', 'pointermove', 'keydown', 'touchstart', 'wheel'].forEach((ev) => document.addEventListener(ev, touch, { capture: true, passive: true }));
  setInterval(() => {
    if (W.state !== 'armed' || !W.on || W.native) return;
    const ms = STANDBY[standbyMode()];
    if (ms && Date.now() - lastTouch > ms) pause();
    else if (hiddenAt && Date.now() - hiddenAt > 60000 && !DESK) pause();
    else if (ms) emit();                                            // keeps the menu's "lets go in … min" countdown fresh
  }, 5000);

  const api = {
    // the voice session closed (the X, silence, or the person muted it for good): in the app, tell the plugin to listen again
    sessionEnded() {
      if (!W.native || W.state !== 'session') return;
      clearTimeout(W.resumeTimer);
      W.resumeTimer = setTimeout(async () => {
        if (!W.on) { stop(); return; }
        try { await NV.resume(); setState('armed'); } catch (e) { start(); }
      }, RESUME_HOLD_MS);
    },
    // a voice message is being recorded: let go of the microphone and hear no wake word until it is over
    hold(on) {
      if (!!W.hold === !!on) return; W.hold = !!on;
      if (W.native) { if (W.state === 'armed' || W.state === 'paused') { try { Promise.resolve(on ? NV.pause() : NV.resume()).catch(() => {}); } catch (e) { /* ok */ } } return; }
      if (W.state === 'off' || W.state === 'session') return;
      if (on) { stopDetector(); closeMic(); setState('paused'); } else if (W.on) start();
    },
    setStandby(v) { set(LS_STANDBY, v in STANDBY ? v : 'always'); lastTouch = Date.now(); emit(); },
    // the person flipped the switch (a tap, so the browser lets the microphone open)
    async enable(on) { W.on = !!on; set(LS_ON, W.on ? '1' : '0'); if (W.on) await start(); else stop(); return api.status(); },
    setHey(on) { W.hey = !!on; set(LS_HEY, W.hey ? '1' : '0'); emit(); },
    status() { const idleMs = STANDBY[standbyMode()]; return { idleLeft: (idleMs && W.state === 'armed' && !W.native) ? Math.max(0, Math.round((idleMs - (Date.now() - lastTouch)) / 1000)) : null, recActive: W.recActive || '', native: !!W.native, standby: standbyMode(), suspended: !!(W.ctx && W.ctx.state === 'suspended'), on: W.on, hey: W.hey, state: W.state, heard: W.heard, heardAt: W.heardAt, err: W.err, recLang: (get(LS_LANG) || 'en'), engine: W.engine ? W.engine.name : (pickEngine() || {}).name || null, cloud: !!(W.engine || pickEngine() || {}).cloud, level: W.level }; },
    onChange(fn) { W.listeners.add(fn); return () => W.listeners.delete(fn); },
    registerEngine(eng, { first = true } = {}) { if (first) engines.unshift(eng); else engines.push(eng); if (W.state === 'armed') startDetector(); },
    _fail(s) { setState(s); },
    _lang(l) { if (W.recActive !== l) { W.recActive = l; emit(); } },
    _heard(t) { W.heard = String(t || '').trim().slice(0, 60); W.heardAt = Date.now(); emit(); },
    _error(code) { if (W.err !== code) { W.err = code; emit(); } },
    setLang(c) { set(LS_LANG, BCP[c] ? c : 'en'); W.err = ''; if (W.state === 'armed') startDetector(); emit(); },
    _trigger(info) { wake(info || { heard: 'test' }); },            // tests / a "test it" button

    // A voice session takes over the microphone. Returns the pre-roll and a detach() that gives the microphone back.
    attachSession(onFrameFn) {
      if (W.native) {                                                 // app: the person tapped the orb → the detector lets go of the microphone first
        if (W.state === 'armed') { try { NV.pause(); } catch (e) { /* ok */ } setState('session'); }
        return null;
      }
      if (!W.ctx || W.state === 'off') return null;
      const preroll = W.ring.slice(); W.ring = [];
      stopDetector();
      W.sink = onFrameFn; setState('session');
      let done = false;
      return {
        ctx: W.ctx, preroll,
        detach() {
          if (done) return; done = true; lastTouch = Date.now();
          W.sink = null;
          if (!W.on) { stop(); return; }
          clearTimeout(W.resumeTimer);
          W.resumeTimer = setTimeout(() => { if (W.on && W.ctx && W.state === 'session') { setState('armed'); startDetector(); } else if (W.on && !W.ctx) start(); }, RESUME_HOLD_MS);
        },
      };
    },
  };

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') { hiddenAt = Date.now(); return; }
    hiddenAt = 0; lastTouch = Date.now();
    if (W.state === 'paused' && W.on) { start(); return; }
    if (document.visibilityState !== 'visible' || !W.on) return;
    if (W.ctx && W.ctx.state === 'suspended') W.ctx.resume().catch(() => {});
    if (W.state === 'armed' && (!W.stream || W.stream.getTracks().every((t) => t.readyState === 'ended'))) { closeMic(); start(); }
  });

  function boot() {
    W.hey = get(LS_HEY) === '1';
    if (get(LS_ON) === '0') { emit(); return; }              // ON by default (the app listens for "SHERZ" from the moment it opens); only an explicit switch-off keeps it silent
    W.on = true;
    // already allowed before? then arm right away; otherwise wait for one tap (the switch in the menu, or anywhere)
    const arm = () => start();
    try {
      if (navigator.permissions && navigator.permissions.query) {
        navigator.permissions.query({ name: 'microphone' }).then((p) => { if (p.state === 'granted' || p.state === 'prompt') arm(); else setState('blocked'); }).catch(arm);   // 'prompt' → the browser asks right now ("Allow microphone?"), once
        return;
      }
    } catch (e) { /* fall through */ }
    arm();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();

  window.SherzWake = api;
})();
