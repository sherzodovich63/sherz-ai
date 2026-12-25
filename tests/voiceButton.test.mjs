import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const read = (p) => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const css = read('public/sherz-modern.css'), vm = read('public/voice-mode.js'), main = read('apps/desktop/src/main.cjs');

test('the microphone in the message bar is visible wherever live voice works', () => {
  assert.match(read('public/index.html'), /id="pillMic"/);
  for (const rule of css.match(/html\.vm-ok[^{}]*\{[^}]*display:\s*none[^}]*\}/g) || []) assert.ok(!rule.includes('#pillMic'), rule);
});
test('from page load the microphone and the logo both open live voice, not the old dictation', () => {
  const boot = vm.slice(vm.indexOf('function boot()'), vm.indexOf('function bindPillMic()'));
  assert.match(boot, /if \(supported\(\)\) \{ buildUI\(\); bindPillMic\(\); \}/);
});
test('desktop app: the logo can be clicked, and the voice screen\'s close button is not under the window buttons', () => {
  assert.match(main, /\.topbar #orbShell[^{}]*\{-webkit-app-region:no-drag\}/);
  assert.match(main, /\.vm-close\{top:56px!important\}/);
});
