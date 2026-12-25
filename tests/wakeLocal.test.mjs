import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
const at = (p) => new URL('../' + p, import.meta.url), read = (p) => fs.readFileSync(at(p), 'utf8');
const buf = (p) => { const b = fs.readFileSync(at(p)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.length); };
const mod = { exports: {} }; new Function('module', 'self', read('public/wake-engine.js'))(mod, {}); const E = mod.exports;
void createRequire;

// a made-up "word": hiss, then a buzzing vowel, then a buzz. Not speech, but enough to prove that teaching and hearing work from end to end
function word(seed, f0 = 140) {
  const n = 16000 * 1.9, x = new Int16Array(n); let s = seed; const r = () => { s = (s * 1103515245 + 12345) & 0x7fffffff; return s / 0x7fffffff - 0.5; };
  for (let i = 0; i < n; i++) { const t = i / 16000 - 0.6; let v = r() * 30; if (t > 0 && t < 0.14) v += r() * 7000; else if (t >= 0.14 && t < 0.4) { for (const [f, a] of [[1, 1], [4, 1.4], [13, 0.8]]) v += 1800 * a * Math.sin(2 * Math.PI * f0 * f * t); } else if (t >= 0.4 && t < 0.55) v += r() * 3500 + 1500 * Math.sin(2 * Math.PI * f0 * t); x[i] = v; }
  return x;
}
const talk = () => { const x = new Int16Array(16000 * 8); for (let i = 0; i < x.length; i++) { const t = i / 16000, f = 110 + 40 * Math.sin(t * 2.1); x[i] = (Math.sin(t * 9) > -0.4 ? 1 : 0) * (3000 * Math.sin(2 * Math.PI * f * t) + 1800 * Math.sin(2 * Math.PI * f * 3 * t)) + (Math.random() - 0.5) * 40; } return x; };

test('wake model: loads, and one second of sound gives 96 finite numbers every 80 ms', () => {
  const m = E.parseModel(buf('public/wake-model.bin')), e = E.embedAll(m, talk().subarray(0, 32000));
  assert.ok(e.length >= 14); assert.equal(e[0].length, 96); assert.ok(e.every((v) => v.every(Number.isFinite)));
  assert.equal(buf('public/wake-bank.bin').byteLength % 768, 0);
});
test('teaching: finds the word in a recording and refuses silence', () => {
  const w = E.findWord(word(1)); assert.ok(w && w.secs > 0.3 && w.secs < 0.8, JSON.stringify(w)); assert.equal(E.findWord(new Int16Array(24000)), null);
});
test('taught detector: hears the taught word, stays quiet for silence and other sound', { timeout: 240000 }, () => {
  const m = E.parseModel(buf('public/wake-model.bin')), takes = Array.from({ length: 8 }, (_, i) => word(i + 1, 125 + i * 4)), p = E.train(m, buf('public/wake-bank.bin').slice(0, 768 * 900), takes, talk());
  const hear = (x) => { let n = 0; const d = E.createDetector(m, p, { onWake: () => n++ }); for (let i = 0; i + 640 <= x.length; i += 640) d.push(x.subarray(i, i + 640)); return n; };
  const pad = (x) => { const y = new Int16Array(x.length + 48000); y.set(x, 32000); return y; };
  assert.equal(hear(pad(word(77, 139))), 1); assert.equal(hear(new Int16Array(80000)), 0); assert.equal(hear(talk()), 0);
});
test('wiring: the page loads it after wake-word.js; the desktop app never relies on the browser\'s online recognizer', () => {
  const html = read('public/index.html'); assert.ok(html.indexOf('src="/wake-local.js"') > html.indexOf('src="/wake-word.js"'));
  assert.match(read('public/wake-word.js'), /available: \(\) => !isNativeApp\(\) && !window\.SherzNativeHost/);
  assert.doesNotMatch(read('public/wake-local.js') + read('public/wake-engine.js'), /\/api\/|WebSocket|sendBeacon/, 'teaching and listening must never send sound anywhere');
});
