/* public/voice-message.js — the microphone in the message bar records VOICE MESSAGES (like a messenger). It never opens live voice: that is what saying "SHERZ" is for.
 *   hold the button → record, let go → send · slide left → cancel · slide up → hands-free
 *   short tap       → hands-free: bin = cancel, arrow = send (keyboard: Enter sends, Esc cancels)
 * The recording is turned into text by POST /api/stt (kind=voice) and that text is sent as a normal chat message, so SHERZ answers it like any other.
 * The sound itself is kept only on this device (IndexedDB, newest 100, per account, wiped on sign-out). The server stores the text, never the sound.
 * What it needs from the page comes from window.__sherzVoiceBridge (index.html).
 */
(function () {
  'use strict';
  const TAP_MS = 350, MIN_MS = 600, MAX_MS = 5 * 60000, CANCEL_PX = 90, LOCK_PX = 70, BARS = 36, KEEP = 100, QUIET = 0.004, STT_TIMEOUT_MS = 90000;
  const B = () => window.__sherzVoiceBridge || {};
  const t = (k, v) => { try { return window.SherzI18n ? window.SherzI18n.t(k, v) : String(k).replace(/\{(\d)\}/g, (_, i) => (v && v[+i]) ?? ''); } catch (e) { return k; } };
  const clock = (s) => { s = Math.max(0, Math.floor(s)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
  const el = (tag, cls, html) => { const n = document.createElement(tag); if (cls) n.className = cls; if (html) n.innerHTML = html; return n; };
  const ICON = {
    play: '<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>',
    pause: '<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 5h4v14H7zM13 5h4v14h-4z"/></svg>',
    bin: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/></svg>',
  };

  // ───────── recordings on this device ─────────
  let dbp = null, index = [], indexReady = null;
  const db = () => dbp || (dbp = new Promise((ok, no) => {
    const r = indexedDB.open('sherz-voice-messages', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('clips', { keyPath: 'key' });
    r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
  }));
  async function store(mode, fn) {
    const d = await db();
    return new Promise((ok, no) => { const tx = d.transaction('clips', mode), q = fn(tx.objectStore('clips')); tx.oncomplete = () => ok(q && q.result); tx.onerror = tx.onabort = () => no(tx.error); });
  }
  const same = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const me = () => String((B().userId && B().userId()) || '');
  const light = (c) => ({ key: c.key, uid: c.uid, text: c.text, ts: c.ts, secs: c.secs, peaks: c.peaks });
  async function keepClip(clip) {
    index.push(light(clip));
    try {
      await store('readwrite', (s) => s.put(clip));
      const old = index.slice().sort((a, b) => b.ts - a.ts).slice(KEEP);
      for (const o of old) await removeClip(o.key);
    } catch (e) { console.warn('[voice message] could not keep the recording on this device:', e && e.message); }
  }
  async function removeClip(key) { index = index.filter((c) => c.key !== key); try { await store('readwrite', (s) => s.delete(key)); } catch (e) { /* storage is off */ } }
  async function clearClips() { index = []; try { await store('readwrite', (s) => s.clear()); } catch (e) { /* storage is off */ } }
  function loadIndex() {
    return indexReady || (indexReady = store('readonly', (s) => s.getAll()).then((all) => { const have = new Set(index.map((c) => c.key)); index = index.concat((all || []).filter((c) => !have.has(c.key)).map(light)); }).catch(() => {}));
  }
  // a message from the history gets its player back when this device still has the recording (same account, same text, saved at about the same time)
  function decorate(wrap, text, ts) {
    if (!wrap) return;
    wrap._vmText = text; wrap._vmTs = +new Date(ts || 0);
    loadIndex().then(() => {
      if (wrap._voiceKey) return;
      const want = same(text), uid = me(); if (!want || !index.length) return;
      const c = index.filter((x) => x.uid === uid && same(x.text) === want && Math.abs(x.ts - wrap._vmTs) < 10 * 60000).sort((a, b) => Math.abs(a.ts - wrap._vmTs) - Math.abs(b.ts - wrap._vmTs))[0];
      if (c) attachPlayer(wrap, c, null);
    });
  }

  // ───────── the player inside a bubble ─────────
  let playing = null;
  const stopPlaying = () => { if (playing) playing.pause(); };
  function attachPlayer(wrap, meta, blob) {
    wrap._voiceKey = meta.key; wrap.classList.add('has-voice');
    const box = el('div', 'vmsg'), btn = el('button', 'vmsg-play', ICON.play), wave = el('div', 'vmsg-wave'), time = el('span', 'vmsg-time');
    btn.type = 'button'; time.textContent = clock(meta.secs);
    const label = (on) => { btn.innerHTML = on ? ICON.pause : ICON.play; btn.setAttribute('aria-label', t(on ? 'Pause' : 'Play voice message')); };
    label(false);
    const bars = meta.peaks.map((p) => { const i = document.createElement('i'); i.style.height = Math.round(3 + p * 21) + 'px'; wave.appendChild(i); return i; });
    let audio = null, raf = 0;
    const paint = () => {
      const at = audio ? Math.min(1, audio.currentTime / Math.max(0.1, meta.secs)) : 0;
      bars.forEach((b, i) => b.classList.toggle('on', at > 0 && i / bars.length <= at));
      time.textContent = clock(audio && audio.currentTime ? audio.currentTime : meta.secs);
      if (audio && !audio.paused) raf = requestAnimationFrame(paint);
    };
    async function ready() {
      if (audio) return audio;
      if (!blob) { const c = await store('readonly', (s) => s.get(meta.key)); blob = c && c.blob; }
      if (!blob) throw new Error('recording not found');
      audio = new Audio(URL.createObjectURL(blob));
      audio.onplay = () => { label(true); paint(); };
      audio.onpause = () => { label(false); cancelAnimationFrame(raf); if (playing === audio) playing = null; };
      audio.onended = () => { audio.currentTime = 0; label(false); paint(); };
      return audio;
    }
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      try {
        const a = await ready();
        if (!a.paused) { a.pause(); return; }
        stopPlaying(); if (window.__ttsStop) window.__ttsStop();
        playing = a; await a.play();
      } catch (err) { console.warn('[voice message] cannot play:', err && err.message); hint(t('This recording can’t be played.')); }
    });
    wave.addEventListener('click', async (e) => { e.stopPropagation(); const r = wave.getBoundingClientRect(), x = (e.clientX - r.left) / r.width; try { const a = await ready(); a.currentTime = x * meta.secs; paint(); } catch (err) { /* no recording */ } });
    box.append(btn, wave, time); wrap.insertBefore(box, wrap.firstChild);
    return box;
  }

  // ───────── recording ─────────
  let R = null, ui = null, chain = Promise.resolve();          // R = the recording in progress
  const hint = (s) => { if (B().hint) { B().hint(s); clearTimeout(hint.timer); hint.timer = setTimeout(() => B().hint(''), 5000); } };
  const MIMES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4;codecs=mp4a.40.2', 'audio/mp4'];

  function setMode(mode) {                                       // hold | locked | off
    ui.pill.classList.toggle('vmsg-on', mode !== 'off');
    ui.pill.classList.toggle('vmsg-hold', mode === 'hold');
    ui.pill.classList.toggle('vmsg-locked', mode === 'locked');
    ui.slide.textContent = mode === 'hold' ? '‹ ' + t('Slide to cancel') : '';
    ui.pill.style.removeProperty('--vmsg-dx');
  }
  function lock() { if (R && R.mode === 'hold') { R.mode = 'locked'; setMode('locked'); } }

  async function start() {
    if (R) return;
    if (window.SherzVoice && window.SherzVoice.active) { hint(t('Close live voice first, then record a voice message.')); return; }
    const r = R = { mode: 'hold', t0: 0, ms: 0, levels: [], chunks: [], done: null, conv: B().getConvId ? B().getConvId() : null };
    setMode('hold'); ui.time.textContent = '0:00'; ui.bars.forEach((b) => { b.style.height = '3px'; });
    stopPlaying(); if (window.__ttsStop) window.__ttsStop();
    if (B().active) B().active();
    if (window.SherzWake && window.SherzWake.hold) window.SherzWake.hold(true);       // saying "SHERZ" inside a message must not open live voice
    try {
      const want = { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 };
      let s;
      try { s = await navigator.mediaDevices.getUserMedia({ audio: want }); }
      catch (e) { if (e && e.name === 'OverconstrainedError') s = await navigator.mediaDevices.getUserMedia({ audio: true }); else throw e; }
      if (R !== r) { s.getTracks().forEach((x) => x.stop()); return; }                  // cancelled while the microphone was opening
      r.stream = s;
      const type = MIMES.find((m) => { try { return MediaRecorder.isTypeSupported(m); } catch (e) { return false; } });
      r.rec = type ? new MediaRecorder(s, { mimeType: type }) : new MediaRecorder(s);
      r.rec.ondataavailable = (e) => { if (e.data && e.data.size) r.chunks.push(e.data); };
      r.done = new Promise((ok) => { r.rec.onstop = () => ok(new Blob(r.chunks, { type: r.rec.mimeType || 'audio/mp4' })); });
      r.rec.start(); r.t0 = performance.now();
      s.getTracks().forEach((x) => { x.onended = () => { if (R === r) { finishSound(r); lock(); } }; });      // microphone unplugged: what was said is kept
      try {
        r.ctx = new (window.AudioContext || window.webkitAudioContext)(); if (r.ctx.state === 'suspended') r.ctx.resume();
        r.an = r.ctx.createAnalyser(); r.an.fftSize = 1024; r.ctx.createMediaStreamSource(s).connect(r.an);
      } catch (e) { r.an = null; }
      const buf = new Float32Array(1024);
      r.timer = setInterval(() => {
        r.ms = performance.now() - r.t0; ui.time.textContent = clock(r.ms / 1000);
        if (r.an) {
          r.an.getFloatTimeDomainData(buf); let sum = 0; for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
          r.levels.push(Math.sqrt(sum / buf.length));
          const last = r.levels.slice(-ui.bars.length); ui.bars.forEach((b, i) => { const v = last[last.length - ui.bars.length + i] || 0; b.style.height = Math.round(3 + Math.min(1, v * 7) * 21) + 'px'; });
        }
        if (r.ms >= MAX_MS) { finishSound(r); lock(); hint(t('That is the longest a voice message can be. Send it or delete it.')); }
      }, 80);
      if (B().status) B().status('listening');
    } catch (e) {
      if (R !== r) return;
      cancel();
      console.warn('[voice message] microphone:', e && e.name, e && e.message);
      hint(t(e && (e.name === 'NotAllowedError' || e.name === 'SecurityError') ? 'Allow the microphone for SHERZ to record a voice message.' : 'No microphone was found.'));
    }
  }
  // stops the microphone; the sound stays ready to be sent
  function finishSound(r) {
    if (r.over) return; r.over = true;
    if (r.t0) r.ms = Math.min(MAX_MS, performance.now() - r.t0);
    clearInterval(r.timer);
    try { if (r.rec && r.rec.state !== 'inactive') r.rec.stop(); } catch (e) { /* already stopped */ }
    if (r.stream) r.stream.getTracks().forEach((x) => { x.onended = null; x.stop(); });
    if (r.ctx) r.ctx.close().catch(() => {});
  }
  function close(r) { finishSound(r); R = null; setMode('off'); if (window.SherzWake && window.SherzWake.hold) window.SherzWake.hold(false); if (B().status) B().status('idle'); }
  function cancel() { if (R) close(R); }

  function peaksOf(levels) {
    const max = Math.max(0.02, ...levels), out = [];
    for (let i = 0; i < BARS; i++) { const a = Math.floor(i * levels.length / BARS), b = Math.max(a + 1, Math.floor((i + 1) * levels.length / BARS)); out.push(+Math.min(1, Math.max(0, ...levels.slice(a, b)) / max).toFixed(2)); }
    return out;
  }
  async function send() {
    const r = R; if (!r) return;
    if (!r.t0) { lock(); return; }                                // the microphone is still opening
    close(r);
    if (r.ms < MIN_MS) { hint(t('Hold to record, let go to send. Or tap once to record hands-free.')); return; }
    if (r.an && r.levels.length > 5 && Math.max(...r.levels) < QUIET) { hint(t('I didn’t hear anything. Check the microphone and try again.')); return; }
    const blob = await r.done; if (!blob.size) { hint(t('I didn’t hear anything. Check the microphone and try again.')); return; }
    const clip = { key: Date.now().toString(36) + Math.random().toString(36).slice(2, 8), uid: me(), text: '', ts: Date.now(), secs: Math.max(1, r.ms / 1000), peaks: peaksOf(r.levels), blob };
    const wrap = B().addUser(''); attachPlayer(wrap, clip, blob);
    const note = el('div', 'vmsg-note'); wrap.insertBefore(note, wrap.querySelector('.time'));
    if (B().scroll) B().scroll();
    deliver(clip, wrap, note, r.conv);
  }

  async function transcribe(blob) {
    const fd = new FormData(); fd.append('file', blob, 'voice.' + (blob.type.split('/')[1] || 'webm').split(';')[0]); fd.append('kind', 'voice');
    try { if (B().lang) fd.append('hint', B().lang()); } catch (e) { /* optional */ }
    const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), STT_TIMEOUT_MS);
    try {
      const res = await B().fetch(B().apiUrl('/api/stt'), { method: 'POST', body: fd, signal: ctl.signal }), d = await res.json().catch(() => ({}));
      if (res.status === 422) return '';
      if (!res.ok || !d.ok) throw new Error(d.error || 'HTTP ' + res.status);
      const text = String(d.text || '').trim();
      return window.__sherzNoiseText && window.__sherzNoiseText(text) ? '' : text;       // captions invented for silence
    } finally { clearTimeout(timer); }
  }
  // messages are understood at once but answered in the order they were recorded, so a second one never cuts off the first reply
  function deliver(clip, wrap, note, conv) {
    note.className = 'vmsg-note busy'; note.textContent = t('Listening to your message…');
    const heard = transcribe(clip.blob).then((text) => ({ text }), (error) => ({ error }));
    chain = chain.then(async () => {
      const { text, error } = await heard;
      if (!text) {
        if (error) console.warn('[voice message] speech to text failed:', error.message);
        note.className = 'vmsg-note bad'; note.textContent = t(error ? 'Couldn’t send this voice message.' : 'I couldn’t make out the words.') + ' ';
        const again = el('button', 'vmsg-again'); again.type = 'button'; again.textContent = t('Try again');
        again.addEventListener('click', (e) => { e.stopPropagation(); deliver(clip, wrap, note, conv); }); note.appendChild(again);
        return;
      }
      const now = B().getConvId ? B().getConvId() : null;
      if (!wrap.isConnected || (conv && now !== conv)) { hint(t('Your voice message was not sent, because you left that chat.')); return; }
      clip.text = text; clip.ts = Date.now(); wrap._raw = text;
      note.className = 'vmsg-text'; note.textContent = text;
      keepClip(clip);
      if (B().scroll) B().scroll();
      await B().sendText(text, wrap, note);
    }).catch((e) => console.warn('[voice message]', e && e.message));
  }

  // ───────── the button ─────────
  function bind() {
    const mic = document.getElementById('pillMic'), sendBtn = document.getElementById('send'); if (!mic || !sendBtn || mic._vmsg) return; mic._vmsg = true;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !window.MediaRecorder) { mic.style.display = 'none'; return; }
    const pill = mic.closest('.input-pill'), bar = el('div', 'vmsg-bar'), bin = el('button', 'icon-btn vmsg-bin', ICON.bin), dot = el('span', 'vmsg-dot'), time = el('span', 'vmsg-clock'), live = el('div', 'vmsg-wave vmsg-live'), slide = el('span', 'vmsg-slide');
    bin.type = 'button'; bin.title = 'Delete recording'; bin.setAttribute('aria-label', 'Delete recording');
    const bars = Array.from({ length: BARS }, () => { const i = document.createElement('i'); live.appendChild(i); return i; });
    bar.append(bin, dot, time, live, slide); pill.insertBefore(bar, pill.firstChild);
    ui = { pill, mic, time, bars, slide };

    let press = null, pointerAt = 0;
    mic.addEventListener('pointerdown', (e) => {
      if (e.button || R) return;
      e.preventDefault(); pointerAt = Date.now(); press = { id: e.pointerId, x: e.clientX, y: e.clientY, at: performance.now() };
      try { mic.setPointerCapture(e.pointerId); } catch (x) { /* ok */ }
      start();
    });
    mic.addEventListener('pointermove', (e) => {
      if (!press || e.pointerId !== press.id || !R || R.mode !== 'hold') return;
      const dx = Math.min(0, e.clientX - press.x), dy = e.clientY - press.y;
      pill.style.setProperty('--vmsg-dx', Math.max(-CANCEL_PX, dx) + 'px');
      if (dx <= -CANCEL_PX) { press = null; cancel(); } else if (dy <= -LOCK_PX) { press = null; lock(); }
    });
    const up = (e, lost) => {
      pointerAt = Date.now();
      if (!press || e.pointerId !== press.id) return; const held = performance.now() - press.at; press = null;
      if (!R || R.mode !== 'hold') return;
      if (lost || held < TAP_MS) lock(); else send();
    };
    mic.addEventListener('pointerup', (e) => up(e, false)); mic.addEventListener('pointercancel', (e) => up(e, true));
    mic.addEventListener('contextmenu', (e) => e.preventDefault());                       // long press on a phone
    mic.addEventListener('click', (e) => { e.preventDefault(); if (R || (e.detail && Date.now() - pointerAt < 700)) return; start(); lock(); });   // keyboard / screen reader
    bin.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); cancel(); });
    sendBtn.addEventListener('click', (e) => { if (!R) return; e.preventDefault(); e.stopImmediatePropagation(); send(); }, true);
    document.addEventListener('keydown', (e) => {
      if (!R || e.repeat) return;
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); press = null; cancel(); }
      else if (e.key === 'Enter' && R.mode === 'locked' && !bar.contains(document.activeElement)) { e.preventDefault(); e.stopPropagation(); send(); }
    }, true);
    // the microphone never stays on behind a hidden window: the recording stops there and waits to be sent or deleted
    document.addEventListener('visibilitychange', () => { if (document.hidden && R) { press = null; if (R.t0) { finishSound(R); lock(); } else cancel(); } });
    window.addEventListener('pagehide', cancel);
  }

  window.SherzVoiceMessage = { decorate, remove: removeClip, clear: clearClips, get recording() { return !!R; } };
  function boot() { bind(); document.querySelectorAll('.bubble.me[data-ts]').forEach((w) => { if (w._vmTs == null) decorate(w, w._raw, +w.dataset.ts); }); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
