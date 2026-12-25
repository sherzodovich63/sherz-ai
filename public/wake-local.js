/* public/wake-local.js — "SHERZ" heard on this device, after the person has taught SHERZ their voice once.
 *   detector: /wake-engine.js in a Web Worker + /wake-model.bin (0.8 MB). Teaching also loads /wake-bank.bin (2.5 MB, other voices as numbers) once.
 *   kept on this device: a few numbers in localStorage. The recordings made while teaching are never saved or sent; they are gone when the window closes.
 * It plugs into wake-word.js as its first engine. Not taught yet → in a browser the browser's own recognizer goes on as before; the desktop app has none, so it asks to be taught.
 */
(function () {
  'use strict';
  const W = window.SherzWake; if (!W || !window.Worker || !window.AudioWorkletNode) return;
  const KEY = 'sherz.wake.voice', ASKED = 'sherz.wake.voice.asked', BASE = (document.currentScript && document.currentScript.src) || location.href;
  const TAKES = 12, READ_SECS = 14, url = (f) => new URL(f, BASE).href;
  const t = (k, v) => { try { return window.SherzI18n ? window.SherzI18n.t(k, v) : String(k).replace(/\{(\d)\}/g, (_, i) => (v && v[+i]) ?? ''); } catch (e) { return k; } };

  // ───────── what was learned ─────────
  let personal = null;
  const pack = (f) => { const b = new Uint8Array(f.buffer, f.byteOffset, f.byteLength); let s = ''; for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]); return btoa(s); };
  const unpack = (s) => { const x = atob(s), b = new Uint8Array(x.length); for (let i = 0; i < b.length; i++) b[i] = x.charCodeAt(i); return new Float32Array(b.buffer); };
  try { const o = JSON.parse(localStorage.getItem(KEY) || 'null'); if (o && o.v === 1) { const w = unpack(o.w); if (w.length === 768) personal = { w, b: o.b, th: o.th }; } } catch (e) { personal = null; }
  function keep(p) { personal = p; try { localStorage.setItem(KEY, JSON.stringify({ v: 1, w: pack(p.w), b: p.b, th: p.th, at: Date.now() })); } catch (e) { /* works until the window closes */ } }

  let modelBuf = null;
  const get = async (f) => { const r = await fetch(url(f)); if (!r.ok) throw new Error(f + ' ' + r.status); return r.arrayBuffer(); };
  const model = () => modelBuf || (modelBuf = get('wake-model.bin').catch((e) => { modelBuf = null; throw e; }));
  async function makeWorker(onMessage) {
    const m = await model(), w = new Worker(url('wake-engine.js'));
    w.onmessage = (e) => onMessage(e.data); w.onerror = (e) => onMessage({ error: e.message || 'worker' });
    w.postMessage({ model: m }); return w;
  }

  // ───────── the detector ─────────
  const engine = {
    name: 'sherz-local', cloud: false, available: () => !!personal,
    create({ onWake }) {
      let worker = null, running = false;
      return {
        async start() {
          running = true;
          try {
            const w = await makeWorker((m) => { if (!running) return; if (m.wake != null) onWake({ heard: 'SHERZ' }); if (m.error) { console.warn('[wake] detector:', m.error); W._error('local'); } });
            if (!running) { w.terminate(); return; }
            w.postMessage({ personal }); worker = w;
          } catch (e) { console.warn('[wake] detector did not start:', e && e.message); W._error('local'); }
        },
        stop() { running = false; if (worker) worker.terminate(); worker = null; },
        feed(pcm) { if (worker) { const c = pcm.slice(); worker.postMessage({ pcm: c.buffer }, [c.buffer]); } },
      };
    },
  };
  W.registerEngine(engine);
  const relisten = async () => { if (W.status().on) await W.enable(true); };
  if (personal && W.status().state === 'unsupported') relisten();

  // ───────── teaching ─────────
  const READ = {
    en: 'This morning I made some tea and opened the window. The street was quiet, only a few cars passed by. I should check my messages, share a photo with a friend and finish my work before lunch. In the evening we will cook something simple and talk about our plans for the week.',
    uz: 'Bugun ertalab choy damlab, derazani ochdim. Ko‘cha jimjit edi, faqat bir nechta mashina o‘tib ketdi. Shoshmasdan xabarlarni ko‘rib chiqaman, do‘stimga rasm yuboraman va ishimni tushgacha tugataman. Kechqurun shirin ovqat pishirib, shu haftalik rejalarimiz haqida gaplashamiz.',
    ru: 'Сегодня утром я заварил чай и открыл окно. На улице было тихо, проехало лишь несколько машин. Нужно проверить сообщения, отправить другу фотографию и закончить работу до обеда. Вечером приготовим что-нибудь простое и поговорим о планах на неделю.',
  };
  let T = null;                                                                  // the teaching in progress
  const make = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text) n.textContent = text; return n; };
  function open() {
    if (T || (window.SherzVoice && window.SherzVoice.active)) return;
    const back = make('div', 'wt-back'), box = make('div', 'wt-box'), title = make('h3', 'wt-title'), text = make('p', 'wt-text'), read = make('p', 'wt-read'), dots = make('div', 'wt-dots'), bar = make('div', 'wt-bar'), fill = make('i'), note = make('p', 'wt-note'), row = make('div', 'wt-row'), no = make('button', 'btn'), yes = make('button', 'btn wt-yes');
    box.setAttribute('role', 'dialog'); box.setAttribute('aria-modal', 'true'); box.setAttribute('aria-label', t('Teach SHERZ your voice')); note.setAttribute('role', 'status'); note.setAttribute('aria-live', 'polite'); no.type = yes.type = 'button';
    bar.appendChild(fill); row.append(no, yes); box.append(title, text, read, dots, bar, note, row); back.appendChild(box); document.body.appendChild(back);
    const last = document.activeElement;
    T = { back, title, text, read, dots, bar, fill, note, no, yes, last, takes: [], speech: [], mode: 'intro', buf: [], alive: true };
    if (W.hold) W.hold(true);
    no.addEventListener('click', close);
    T.key = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } else if (e.key === 'Tab') { const f = [no, yes].filter((b) => !b.hidden && !b.disabled); e.preventDefault(); f[(f.indexOf(document.activeElement) + 1) % f.length].focus(); } };
    document.addEventListener('keydown', T.key, true);
    intro();
  }
  function close() {
    const x = T; if (!x) return; T = null; x.alive = false; clearInterval(x.fake);
    document.removeEventListener('keydown', x.key, true); micOff(x); if (x.worker) x.worker.terminate(); x.back.remove(); x.takes = x.speech = x.buf = null;
    if (x.last && x.last.focus) x.last.focus();
    if (W.hold) W.hold(false); relisten();
  }
  function screen(o) { T.title.textContent = o.title; T.text.textContent = o.text || ''; T.read.textContent = o.read || ''; T.read.hidden = !o.read; T.dots.hidden = !o.dots; T.bar.hidden = o.bar == null; T.fill.style.width = (o.bar || 0) * 100 + '%'; T.note.textContent = o.note || ''; T.yes.hidden = !o.yes; T.yes.disabled = false; T.yes.textContent = o.yes || ''; T.yes.onclick = o.go || null; T.no.textContent = o.no || t('Cancel'); }
  const say = (s) => { if (T) T.note.textContent = s; };

  function intro() {
    T.mode = 'intro';
    screen({ title: t('Teach SHERZ your voice'), text: t('SHERZ will learn how you say its name, so it can wake up when you call it. You say “SHERZ” 12 times, then read a few lines aloud. It takes about 2 minutes. Your recordings stay on this device and are deleted right after.'), yes: t('Start'), no: t('Not now'), go: begin });
    T.yes.focus();
  }
  async function begin() {
    const x = T; x.yes.disabled = true; say(t('Opening the microphone…'));
    try { await micOn(x); if (!x.worker) x.worker = await makeWorker((m) => { if (T === x) fromWorker(m); }); }
    catch (e) { if (T !== x) return; micOff(x); x.yes.disabled = false; console.warn('[wake] teaching:', e && e.name, e && e.message); say(t(e && (e.name === 'NotAllowedError' || e.name === 'SecurityError') ? 'Allow the microphone to use the wake word.' : e && e.name === 'NotFoundError' ? 'No microphone was found.' : 'Something went wrong. Please try again.')); return; }
    if (T !== x) { micOff(x); if (x.worker) x.worker.terminate(); return; }
    x.takes = []; x.speech = []; x.voiced = 0; x.tested = 0; words();
  }
  async function micOn(x) {
    if (x.stream) return;
    x.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });   // the same settings the wake word listens with
    if (!x.alive) { micOff(x); return; }
    x.ctx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: 'interactive' }); if (x.ctx.state === 'suspended') await x.ctx.resume();
    await x.ctx.audioWorklet.addModule(url('voice-worklet.js'));
    x.src = x.ctx.createMediaStreamSource(x.stream); x.node = new AudioWorkletNode(x.ctx, 'sherz-capture', { numberOfInputs: 1, numberOfOutputs: 0 });
    x.node.port.onmessage = (e) => { if (T === x) frame(new Int16Array(e.data.pcm), e.data.rms * 32768); }; x.src.connect(x.node);
  }
  function micOff(x) { try { if (x.node) x.node.port.onmessage = null; if (x.stream) x.stream.getTracks().forEach((k) => k.stop()); if (x.ctx) x.ctx.close(); } catch (e) { /* already closed */ } x.stream = x.ctx = x.node = x.src = null; }

  // one 40 ms frame. A word = sound clearly above the room, followed by 0.4 s of quiet
  function frame(pcm, rms) {
    const x = T; x.floor = x.floor == null ? Math.max(20, Math.min(rms, 300)) : x.floor + (rms < x.floor ? 0.2 : 0.004) * (rms - x.floor);
    const loud = rms > Math.max(120, x.floor * 3);
    if (x.mode === 'words') {
      x.buf.push(pcm); if (!x.on && x.buf.length > 15) x.buf.shift();                    // 0.6 s before the word
      if (loud) { x.on = (x.on || 0) + 1; x.quiet = 0; } else if (x.on && ++x.quiet >= 10) {
        const frames = x.buf, len = frames.length - 25; x.buf = []; const said = x.on; x.on = 0; x.quiet = 0;
        if (said < 3) return;
        if (len > 40) { say(t('Only “SHERZ”, please: one short word.')); return; }
        x.mode = 'check'; x.last1 = join(frames); x.worker.postMessage({ find: x.last1 });
      }
    } else if (x.mode === 'read') {
      x.speech.push(pcm); if (loud) x.voiced += 0.04; x.fill.style.width = Math.min(100, x.voiced / READ_SECS * 100) + '%';
      if (x.voiced >= READ_SECS || x.speech.length > 1500) learn();
    } else if (x.mode === 'test') { const c = pcm.slice(); x.worker.postMessage({ pcm: c.buffer }, [c.buffer]); }
  }
  const join = (list) => { let n = 0; for (const f of list) n += f.length; const o = new Int16Array(n); n = 0; for (const f of list) { o.set(f, n); n += f.length; } return o; };
  function paintDots() { T.dots.textContent = ''; for (let i = 0; i < TAKES; i++) T.dots.appendChild(make('i', i < T.takes.length ? 'on' : '')); }

  function words() { T.mode = 'words'; T.buf = []; T.on = 0; screen({ title: t('Say “SHERZ”'), text: t('Say it 12 times with a short pause after each. Change it a little: louder, quieter, faster, from farther away.'), dots: true, note: t('Listening…') }); paintDots(); T.no.focus(); }
  function reading() { const l = (window.SherzI18n && window.SherzI18n.lang) || 'en'; T.mode = 'read'; screen({ title: t('Now read this aloud'), text: t('This teaches SHERZ what is not its name. Read in your normal voice until the bar is full.'), read: READ[l] || READ.en, bar: 0 }); }
  async function learn() {
    const x = T; x.mode = 'learn'; screen({ title: t('Learning your voice…'), text: t('This takes up to a minute. Keep this window open.'), bar: 0 });
    try { const bank = await get('wake-bank.bin'); if (T === x) x.worker.postMessage({ train: { bank, takes: x.takes, speech: join(x.speech) } }); }
    catch (e) { if (T === x) failed(); }
  }
  function failed() { T.mode = 'failed'; screen({ title: t('That didn’t work well enough'), text: t('Please record again in a quiet place, a little closer to the microphone.'), yes: t('Record again'), go: begin }); T.yes.focus(); }
  function fromWorker(m) {
    const x = T;
    if (m.found !== undefined && x.mode === 'check') {
      x.mode = 'words'; if (!m.found) { say(t('I didn’t catch that. Say “SHERZ” once more.')); return; }
      x.takes.push(x.last1); paintDots(); say(t('Good. {0} left.', [TAKES - x.takes.length])); if (x.takes.length >= TAKES) reading();
    } else if (m.progress != null && x.mode === 'learn') x.fill.style.width = m.progress * 100 + '%';
    else if (m.trained) {
      x.takes = []; x.speech = []; const r = m.trained; console.log(`[wake] learned from ${r.takes} takes, recognised ${Math.round(r.heard * 100)}% of takes it had not seen, limit ${r.th.toFixed(2)}`);
      if (r.heard < 0.5) { failed(); return; }
      x.result = { w: r.w, b: r.b, th: r.th }; keep(x.result); x.worker.postMessage({ personal: x.result }); x.mode = 'test';
      screen({ title: t('Try it: say “SHERZ”'), text: t('Every time SHERZ hears its name, the counter goes up. If it misses often, record again.'), note: t('Heard: {0}', [0]), yes: t('Finish'), no: t('Record again'), go: finish });
      x.no.removeEventListener('click', close); x.no.onclick = () => { x.no.onclick = null; x.no.addEventListener('click', close); begin(); }; x.yes.focus();
    } else if (m.wake != null && x.mode === 'test') { x.tested++; say(t('Heard: {0}', [x.tested])); x.back.classList.remove('wt-hit'); void x.back.offsetWidth; x.back.classList.add('wt-hit'); }
    else if (m.error) { console.warn('[wake] teaching:', m.error); failed(); }
  }
  async function finish() { close(); if (!W.status().on) await W.enable(true); }
  function forget() { personal = null; try { localStorage.removeItem(KEY); } catch (e) { /* ok */ } relisten(); }

  // ───────── the button in the menu, and one invitation in the desktop app ─────────
  const app = () => !!window.SherzNativeHost;
  function boot() {
    const note = document.getElementById('wakeNote');
    if (note) {
      const teach = make('button', 'btn', t('Teach SHERZ your voice')), del = make('button', 'btn', t('Forget how I say it')); teach.type = del.type = 'button'; teach.id = 'wakeTeach'; del.id = 'wakeForget';
      teach.addEventListener('click', open); del.addEventListener('click', forget); note.after(teach, del);
      const paint = () => { del.hidden = !personal; }; W.onChange(paint); paint();
    }
    let asked = false; try { asked = localStorage.getItem(ASKED) === '1'; } catch (e) { /* ok */ }
    if (!app() || personal || asked || !W.status().on) return;
    const wait = setInterval(() => {
      const ob = document.getElementById('obOverlay'); if (!ob ? false : !ob.hidden) return; if (document.hidden || (window.SherzVoiceMessage && window.SherzVoiceMessage.recording)) return;
      clearInterval(wait); try { localStorage.setItem(ASKED, '1'); } catch (e) { /* ok */ } if (!personal) open();
    }, 3000);
  }
  window.SherzWakeTeach = { open, forget, get taught() { return !!personal; }, get needed() { return app() && !personal; } };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
