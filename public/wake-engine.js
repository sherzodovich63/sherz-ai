/* public/wake-engine.js — hears "SHERZ" on this device. Runs in a Web Worker (off the page's thread); no sound ever leaves the computer and nothing is recorded.
 *   16 kHz sound → log-mel frames (10 ms) → small speech network (Google speech_embedding, Apache-2.0) → 96 numbers every 80 ms → our own "SHERZ" classifier over the last 1.3 s.
 * The network has no padding in time, so every layer keeps its last few columns and computes only what is new (about 9 times less work than recomputing the window).
 * Weights: /wake-model.bin (made by the training script; layout in its JSON header). Node loads the same file in tests.
 */
(function (root) {
  'use strict';
  function parseModel(buf) {
    const n = new DataView(buf).getUint32(0, true), head = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, n))), base = 4 + n, T = {};
    for (const k in head.tensors) {
      const t = head.tensors[k];
      if (t.type === 'f32') T[k] = new Float32Array(buf.slice(base + t.at, base + t.at + t.len * 4));
      else { const q = new Int16Array(buf.slice(base + t.at, base + t.at + t.len * 2)), f = new Float32Array(t.len), per = t.len / t.scale.length; for (let i = 0; i < t.len; i++) f[i] = q[i] * t.scale[(i / per) | 0]; T[k] = f; }
    }
    return { head, T };
  }

  // ───────── sound → 32 mel values per 10 ms (same numbers as the model was trained on) ─────────
  function createMel(T, onFrame) {
    const N = 512, HOP = 160, win = T.win, melW = T.mel, buf = new Float32Array(N); let have = 0;
    const re = new Float64Array(N), im = new Float64Array(N), cos = new Float64Array(N / 2), sin = new Float64Array(N / 2), rev = new Uint16Array(N);
    for (let i = 0; i < N / 2; i++) { cos[i] = Math.cos(2 * Math.PI * i / N); sin[i] = -Math.sin(2 * Math.PI * i / N); }
    for (let i = 0; i < N; i++) { let r = 0; for (let b = 0; b < 9; b++) if (i & (1 << b)) r |= 256 >> b; rev[i] = r; }
    function frame() {
      for (let i = 0; i < N; i++) { re[rev[i]] = buf[i] * win[i]; im[i] = 0; }
      for (let s = 2; s <= N; s <<= 1) { const h = s >> 1, st = N / s; for (let i = 0; i < N; i += s) for (let j = 0, k = 0; j < h; j++, k += st) { const a = i + j, b = a + h, x = re[b] * cos[k] - im[b] * sin[k], y = re[b] * sin[k] + im[b] * cos[k]; re[b] = re[a] - x; im[b] = im[a] - y; re[a] += x; im[a] += y; } }
      const out = new Float32Array(32);
      for (let f = 0; f <= 256; f++) { const p = re[f] * re[f] + im[f] * im[f]; for (let m = 0; m < 32; m++) { const w = melW[f * 32 + m]; if (w) out[m] += p * w; } }
      for (let m = 0; m < 32; m++) out[m] = Math.max(0, 10 * Math.log10(Math.max(1e-10, out[m]))) / 10 + 2;
      onFrame(out);
    }
    return { push(pcm) { for (let i = 0; i < pcm.length; i++) { buf[have++] = pcm[i]; if (have === N) { frame(); buf.copyWithin(0, HOP); have = N - HOP; } } }, reset() { have = 0; } };
  }

  // ───────── streaming network: one column (channels × mel bands) goes in at a time ─────────
  function convLayer(L, T, bandsIn, next) {
    const [co, ci, kt, kf] = L.shape, w = T[L.w], b = L.b ? T[L.b] : new Float32Array(co), pf = L.pad, bandsOut = bandsIn + 2 * pf - kf + 1, wide = bandsIn + 2 * pf;
    let cols = [];
    const spare = [];
    return {
      bands: bandsOut, channels: co, reset() { cols = []; next.reset(); },
      push(x) {                                                                   // x = ci × bandsIn
        const c = spare.pop() || new Float32Array(ci * wide); for (let i = 0; i < ci; i++) for (let f = 0; f < bandsIn; f++) c[i * wide + f + pf] = x[i * bandsIn + f];
        cols.push(c); if (cols.length < kt) return;
        const out = new Float32Array(co * bandsOut), taps = kt * kf, A = cols[0], B = cols[1], C = cols[2];
        for (let o = 0; o < co; o++) {
          const at = o * bandsOut; for (let f = 0; f < bandsOut; f++) out[at + f] = b[o];
          let i = 0;
          if (taps === 3) for (; i + 1 < ci; i += 2) {                             // every layer but the first has 3 taps (3 bands or 3 moments): two input channels at a time
            const q = (o * ci + i) * 3, v0 = w[q], v1 = w[q + 1], v2 = w[q + 2], v3 = w[q + 3], v4 = w[q + 4], v5 = w[q + 5], r = i * wide;
            if (kt === 3) for (let f = 0, s = r, u = r + wide; f < bandsOut; f++, s++, u++) out[at + f] += v0 * A[s] + v1 * B[s] + v2 * C[s] + v3 * A[u] + v4 * B[u] + v5 * C[u];
            else for (let f = 0, s = r, u = r + wide; f < bandsOut; f++, s++, u++) out[at + f] += v0 * A[s] + v1 * A[s + 1] + v2 * A[s + 2] + v3 * A[u] + v4 * A[u + 1] + v5 * A[u + 2];
          }
          for (; i < ci; i++) for (let t = 0; t < kt; t++) { const src = cols[t]; for (let k = 0; k < kf; k++) { const v = w[((o * ci + i) * kt + t) * kf + k], s = i * wide + k; for (let f = 0; f < bandsOut; f++) out[at + f] += v * src[s + f]; } }
          if (L.act) for (let f = at; f < at + bandsOut; f++) { let v = out[f]; if (v < 0) { v *= 0.2; if (v < -0.4) v = -0.4; } out[f] = v; }
        }
        spare.push(cols.shift()); next.push(out);
      },
    };
  }
  function poolLayer(L, channels, bandsIn, next) {
    const st = L.time, bandsOut = bandsIn >> 1; let held = null;
    return {
      bands: bandsOut, channels, reset() { held = null; next.reset(); },
      push(x) {
        const y = new Float32Array(channels * bandsOut); for (let c = 0; c < channels; c++) for (let f = 0; f < bandsOut; f++) y[c * bandsOut + f] = Math.max(x[c * bandsIn + 2 * f], x[c * bandsIn + 2 * f + 1]);
        if (st === 1) { next.push(y); return; }
        if (!held) { held = y; return; }
        for (let i = 0; i < y.length; i++) if (held[i] > y[i]) y[i] = held[i];
        held = null; next.push(y);
      },
    };
  }
  function createNet(model, onEmbedding) {
    const { head, T } = model, shapes = []; let bands = 32, ch = 1;
    for (const L of head.layers) { shapes.push([ch, bands]); if (L.pool) bands >>= 1; else { bands = bands + 2 * L.pad - L.shape[3] + 1; ch = L.shape[0]; } }
    let next = { push: onEmbedding, reset() {} };
    for (let i = head.layers.length - 1; i >= 0; i--) { const L = head.layers[i], [c, b] = shapes[i]; next = L.pool ? poolLayer(L, c, b, next) : convLayer(L, T, b, next); }
    return next;
  }

  // ───────── the "SHERZ" decision = our general classifier (many voices) + what was learned from this person ─────────
  const BASE_WEIGHT = 0.35, HITS = 2;
  function createScorer(model) {
    const { head, T } = model, sizes = head.base, n = head.context * 96;
    const norm = (win, out = new Float32Array(n)) => { for (let i = 0; i < n; i++) { const v = (win[i] - T.mean[i % 96]) / T.std[i % 96]; out[i] = v > 6 ? 6 : v < -6 ? -6 : v; } return out; };
    function general(z) {
      let x = z;
      for (let l = 0; l < sizes.length - 1; l++) {
        const a = sizes[l], b = sizes[l + 1], W = T[`h${l}w`], B = T[`h${l}b`], y = new Float32Array(b);
        for (let i = 0; i < a; i++) { const v = x[i]; if (v) for (let j = 0, k = i * b; j < b; j++, k++) y[j] += v * W[k]; }
        for (let j = 0; j < b; j++) { y[j] += B[j]; if (l < sizes.length - 2 && y[j] < 0) y[j] = 0; }
        x = y;
      }
      return Math.max(-16, Math.min(16, x[0]));
    }
    const own = (z, p) => { let s = p.b; const w = p.w; for (let i = 0; i < n; i++) s += w[i] * z[i]; return s; };
    return { n, norm, general, score: (z, p) => own(z, p) + BASE_WEIGHT * general(z) };
  }

  /** push(Int16Array) as sound arrives; onWake(score) once per "SHERZ". personal = { w, b, th } made by train(). */
  function createDetector(model, personal, { onWake = () => {}, onScore = null, onEmbedding = null, gate = true } = {}) {
    const ctx = model.head.context, S = createScorer(model), ring = new Float32Array(ctx * 96), z = new Float32Array(ctx * 96);
    let filled = 0, hot = 0, quietUntil = 0, clock = 0, floor = 60, awake = 0, sleeping = false, past = [];
    const net = createNet(model, (e) => {
      if (onEmbedding) onEmbedding(e);
      if (!personal) return;
      ring.copyWithin(0, 96); ring.set(e, ring.length - 96); if (++filled < ctx) return;
      const s = S.score(S.norm(ring, z), personal); if (onScore) onScore(s);
      hot = s >= personal.th ? hot + 1 : 0;
      if (hot >= HITS && clock > quietUntil) { quietUntil = clock + 1.5; hot = 0; onWake(s); }
    });
    const mel = createMel(model.T, (f) => net.push(f));
    return {
      push(pcm) {
        clock += pcm.length / 16000;
        let s = 0; for (let i = 0; i < pcm.length; i++) s += pcm[i] * pcm[i]; const rms = Math.sqrt(s / Math.max(1, pcm.length));
        floor += (rms < floor ? 0.2 : 0.002) * (rms - floor); if (rms > Math.max(25, floor * 1.8)) awake = clock + 1.6;
        if (!gate || clock < awake) { if (sleeping) { sleeping = false; for (const x of past) mel.push(x); past = []; } mel.push(pcm); return; }
        if (!sleeping) { sleeping = true; mel.reset(); net.reset(); filled = 0; hot = 0; }
        // silence costs nothing: the last 1.4 s wait here and are replayed when somebody starts to speak, so the first sound is not missed
        past.push(pcm.slice()); let n = 0; for (const x of past) n += x.length; while (n - past[0].length >= 22400) n -= past.shift().length;
      },
    };
  }

  // ───────── learning one person's "SHERZ" (everything stays in memory on this device; only the resulting numbers are kept) ─────────
  function embedAll(model, pcm) { const out = []; createDetector(model, null, { gate: false, onEmbedding: (e) => out.push(e) }).push(pcm); return out; }
  function windowsOf(model, S, pcm) {
    const E = embedAll(model, pcm), c = model.head.context, out = [];
    for (let j = 0; j + c <= E.length; j++) { const w = new Float32Array(c * 96); for (let k = 0; k < c; k++) w.set(E[j + k], k * 96); out.push(S.norm(w)); }
    return out;
  }
  /** cuts the spoken word out of a recording: { from, to } in samples, or null when nothing (or more than one word) was said */
  function findWord(pcm) {
    const H = 320, n = Math.floor(pcm.length / H), lv = new Float32Array(n); let top = 0;
    for (let i = 0; i < n; i++) { let s = 0; for (let j = 0; j < H; j++) { const v = pcm[i * H + j]; s += v * v; } lv[i] = Math.sqrt(s / H); if (lv[i] > top) top = lv[i]; }
    const sorted = Array.from(lv).sort((a, b) => a - b), noise = sorted[Math.floor(n * 0.2)] || 0, cut = Math.max(noise * 2.5, top * 0.07, 30);
    if (top < 200 || top < noise * 4) return null;
    let peak = lv.indexOf(top), a = peak, b = peak, gap = 0;
    for (let i = peak; i >= 0 && gap < 6; i--) { if (lv[i] > cut) { a = i; gap = 0; } else gap++; }
    gap = 0; for (let i = peak; i < n && gap < 6; i++) { if (lv[i] > cut) { b = i; gap = 0; } else gap++; }
    const secs = (b - a + 1) * H / 16000; if (secs < 0.16 || secs > 1.3) return null;
    return { from: Math.max(0, (a - 1) * H), to: Math.min(pcm.length, (b + 2) * H), secs };
  }
  function rng(seed) { let s = seed >>> 0; return () => { s = (s + 0x6D2B79F5) >>> 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
  function variant(pcm, word, need, R, speech) {                                          // the same word a little earlier / later, louder / quieter, with echo and noise
    const u = (a, b) => a + R() * (b - a), y = new Float32Array(need), end = need - Math.floor(u(0.02, 0.42) * 16000), len = word.to - word.from, src = pcm.subarray(word.from, word.to);
    for (let i = 0; i < len; i++) { const at = end - len + i; if (at >= 0) y[at] = src[i]; }
    if (speech && R() < 0.4) {                                                     // sometimes something is said just before it ("Hey SHERZ", "… SHERZ")
      let e = end - len - Math.floor(u(0.03, 0.4) * 16000), at = Math.floor(u(0.3, 1) * speech.length), s1 = 0, s2 = 0; const n = Math.min(e, at, Math.floor(u(0.2, 0.9) * 16000));
      if (n > 1600) { for (let i = 0; i < n; i++) s1 += speech[at - 1 - i] ** 2; for (let i = 0; i < len; i++) s2 += src[i] * src[i]; const g = Math.min(4, Math.sqrt((s2 / len) / (s1 / n + 1)) * u(0.5, 1.1)); for (let i = 0; i < n; i++) y[e - 1 - i] = speech[at - 1 - i] * g * Math.min(1, i / 200, (n - i) / 200); }
    }
    if (R() < 0.5) { const x = y.slice(), taps = 60, T60 = u(0.1, 0.4), wet = u(0.05, 0.3) / Math.sqrt(taps) * 2.5; for (let t = 0; t < taps; t++) { const d = 1 + Math.floor(R() * T60 * 16000), g = wet * Math.exp(-6.9 * d / (T60 * 16000)) * (R() < 0.5 ? -1 : 1); for (let i = d; i < need; i++) y[i] += g * x[i - d]; } }
    if (R() < 0.4) { const a = u(-0.4, 0.5); for (let i = need - 1; i > 0; i--) y[i] -= a * y[i - 1]; }
    let e = 0, top = 1; for (let i = 0; i < need; i++) e += y[i] * y[i];
    const lvl = Math.sqrt(e / len) * Math.pow(10, -u(8, 34) / 20), k = R() < 0.5 ? 0 : 0.95; let p = 0;
    for (let i = 0; i < need; i++) { p = k * p + (R() + R() + R() - 1.5) * 2; y[i] += p * lvl * (k ? 0.31 : 1); const v = Math.abs(y[i]); if (v > top) top = v; }
    const g = 32767 * Math.pow(10, u(-28, -2) / 20) / top; for (let i = 0; i < need; i++) y[i] *= g;
    return y;
  }
  /** class-balanced logistic regression, full batch, accelerated gradient */
  function fit(rows, isPos, n, start, steps = 160) {
    const lam = 0.08, m = rows.length; let np = 0; for (const p of isPos) if (p) np++;
    const wp = 0.5 / np, wn = 0.5 / (m - np), g = new Float64Array(n); let w = start ? Float64Array.from(start.w) : new Float64Array(n), b = start ? start.b : 0, v = w.slice(), vb = b, tk = 1, L = 0;
    { let q = new Float64Array(n).fill(1 / Math.sqrt(n)); for (let it = 0; it < 6; it++) { const r = new Float64Array(n); for (let i = 0; i < m; i++) { const x = rows[i]; let s = 0; for (let j = 0; j < n; j++) s += x[j] * q[j]; s *= isPos[i] ? wp : wn; for (let j = 0; j < n; j++) r[j] += s * x[j]; } L = Math.sqrt(r.reduce((a, c) => a + c * c, 0)); q = r.map((c) => c / L); } L = L * 0.25 * 1.3 + lam + 0.25; }
    for (let it = 0; it < steps; it++) {
      g.fill(0); let gb = 0;
      for (let i = 0; i < m; i++) { const x = rows[i]; let s = vb; for (let j = 0; j < n; j++) s += v[j] * x[j]; const e = (1 / (1 + Math.exp(-s)) - (isPos[i] ? 1 : 0)) * (isPos[i] ? wp : wn); gb += e; for (let j = 0; j < n; j++) g[j] += e * x[j]; }
      const t2 = (1 + Math.sqrt(1 + 4 * tk * tk)) / 2, mo = (tk - 1) / t2; tk = t2;
      for (let j = 0; j < n; j++) { const q = v[j] - (g[j] + lam * v[j]) / L; v[j] = q + mo * (q - w[j]); w[j] = q; }
      const qb = vb - gb / L; vb = qb + mo * (qb - b); b = qb;
    }
    return { w: Float32Array.from(w), b };
  }
  const best = (S, wins, p) => { let top = -99, prev = -99; for (const z of wins) { const s = S.score(z, p); top = Math.max(top, Math.min(s, prev)); prev = s; } return top; };
  /**
   * takes: Int16Array[] (about 2 s each, one "SHERZ" in each) · speech: Int16Array (ordinary talking by the same person) · bank: ArrayBuffer (other people's speech, as numbers)
   * → { w, b, th, heard } ; heard = share of the takes that were recognised by a version that had never seen them
   */
  function train(model, bank, takes, speech, progress = () => {}) {
    const S = createScorer(model), n = S.n, R = rng(7), PER = 10, need = 512 + 160 * (76 + 8 * (model.head.context - 1) - 1);
    const q = new Int8Array(bank), neg = []; for (let i = 0; i + n <= q.length; i += n) { const z = new Float32Array(n); for (let j = 0; j < n; j++) z[j] = q[i + j] / 21; neg.push(z); }
    const nBank = neg.length; for (const z of windowsOf(model, S, speech)) neg.push(z);
    const pos = [], real = []; let done = 0;
    for (const t of takes) {
      const word = findWord(t); if (!word) continue; const mine = [];
      for (let k = 0; k < PER; k++) mine.push(windowsOf(model, S, variant(t, word, need, R, speech))[0]);
      pos.push(mine); const pad = new Int16Array(24000 + (word.to - word.from) + 9600); pad.set(t.subarray(word.from, word.to), 24000); real.push(windowsOf(model, S, pad)); progress(0.5 * ++done / takes.length);
    }
    if (pos.length < 6) throw new Error('too_few');
    const run = (use, start, steps) => { const rows = [], y = []; pos.forEach((m, i) => { if (use(i)) for (const z of m) { rows.push(z); y.push(true); } }); for (const z of neg) { rows.push(z); y.push(false); } return fit(rows, y, n, start, steps); };
    const all = run(() => true, null, 160); progress(0.7);
    const held = []; for (let f = 0; f < 3; f++) { const p = run((i) => i % 3 !== f, null, 110); real.forEach((w, i) => { if (i % 3 === f) held.push(best(S, w, p)); }); progress(0.8 + 0.07 * f); }
    held.sort((a, b) => a - b);
    // as strict as this person's own takes allow, but never so loose that other people's speech gets through
    const others = []; for (let i = 0; i < neg.length; i++) others.push(S.score(neg[i], all)); others.sort((a, b) => b - a);
    const strict = others[Math.floor(neg.length * 0.01)], th = Math.min(1.5, Math.max(held[Math.floor(held.length * 0.12)] - 0.6, strict, 0.6));
    progress(1);
    return { w: all.w, b: all.b, th, heard: held.filter((x) => x >= th).length / held.length, takes: pos.length, bank: nBank };
  }

  const api = { parseModel, createDetector, createMel, createNet, createScorer, findWord, train, embedAll };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof WorkerGlobalScope !== 'undefined' && root instanceof WorkerGlobalScope) {
    let model = null, det = null;
    root.onmessage = (e) => {
      const m = e.data;
      try {
        if (m.model) model = parseModel(m.model);
        if (m.personal) { det = createDetector(model, m.personal, { onWake: (s) => root.postMessage({ wake: s }) }); root.postMessage({ ready: true }); }
        if (m.pcm && det) det.push(new Int16Array(m.pcm));
        if (m.find) root.postMessage({ found: !!findWord(m.find) });
        if (m.train) root.postMessage({ trained: train(model, m.train.bank, m.train.takes, m.train.speech, (p) => root.postMessage({ progress: p })) });
      } catch (x) { root.postMessage({ error: String((x && x.message) || x) }); }
    };
  }
})(typeof self !== 'undefined' ? self : globalThis);
