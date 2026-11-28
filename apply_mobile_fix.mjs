#!/usr/bin/env node
// apply_mobile_fix.mjs — run from the project root:  node apply_mobile_fix.mjs     (idempotent; writes <file>.bak-mobilefix)
// Fixes in the Android/iOS app (the web page itself is unchanged for normal browsers):
//   1. the voice button / mic were hidden although nothing could replace them (the on-phone wake word is not installed yet) → they stay visible until it is;
//   2. the "microphone on/off" sound looping: the browser speech recognizer used as a wake-word stand-in restarts every second inside the app, and Android beeps on every start
//      → it is not used inside the app, and anywhere else it stops itself after 6 restarts in 30 s.
import fs from 'node:fs';

const edits = [];
let bad = 0;
function edit(file, label, find, repl) {
  if (!fs.existsSync(file)) { console.error(`✗ ${file} not found (run from the project root)`); bad++; return; }
  let s = fs.readFileSync(file, 'utf8'); const crlf = s.includes('\r\n'); if (crlf) s = s.replace(/\r\n/g, '\n');
  if (s.includes(repl.marker)) { console.log(`· ${file}: ${label} — already applied`); return; }
  const m = find.exec(s);
  if (!m) { console.error(`! ${file}: ${label} — anchor not found. Send me this line from the file: ${find.source.slice(0, 90)}`); bad++; return; }
  const out = s.replace(m[0], repl.text(m));
  if (!fs.existsSync(file + '.bak-mobilefix')) fs.writeFileSync(file + '.bak-mobilefix', crlf ? s.replace(/\n/g, '\r\n') : s);
  fs.writeFileSync(file, crlf ? out.replace(/\n/g, '\r\n') : out);
  console.log(`✓ ${file}: ${label}`);
}

const IS_NATIVE = "const isNativeApp = () => { try { return !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform()); } catch (e) { return false; } };   // mobilefix";

// 2a. no browser speech recognizer inside the app
edit('public/wake-word.js', 'no browser speech stand-in inside the app', /^( *)const webSpeech = \{$/m, {
  marker: '// mobilefix',
  text: (m) => `${m[1]}${IS_NATIVE}\n${m[0]}`,
});
edit('public/wake-word.js', 'stand-in unavailable inside the app', /available: \(\) => !!\(window\.SpeechRecognition \|\| window\.webkitSpeechRecognition\),/, {
  marker: '!isNativeApp() &&',
  text: () => 'available: () => !isNativeApp() && !!(window.SpeechRecognition || window.webkitSpeechRecognition),',
});
// 2b. restart loop guard (any browser)
edit('public/wake-word.js', 'restart loop guard', /let rec = null, running = false, retryTimer = 0, lang0 = null, fails = 0;/, {
  marker: 'starts = []',
  text: () => 'let rec = null, running = false, retryTimer = 0, lang0 = null, fails = 0, starts = [];',
});
edit('public/wake-word.js', 'restart loop guard (onend)', /rec\.onend = \(\) => \{ if \(running\) \{ fails\+\+; retryTimer = setTimeout\(spawn, Math\.min\(2000, 120 \* fails\)\); \} \};/, {
  marker: 'starts.length > 6',
  text: () => "rec.onend = () => { if (!running) return; const n = Date.now(); starts = starts.filter((x) => n - x < 30000); starts.push(n); if (starts.length > 6) { running = false; api._fail('blocked'); return; } fails++; retryTimer = setTimeout(spawn, Math.min(4000, 400 * fails)); };   // mobilefix: never beep in a loop",
});

// 1. keep the voice button and the mics until the on-phone wake word exists
edit('public/voice-mode.js', 'voice buttons stay visible in the app', /function boot\(\) \{ if \(supported\(\)\) document\.documentElement\.classList\.add\('vm-ok'\); ensureButton\(\); bindWake\(\); openTextBar\(\); \}/, {
  marker: '// mobilefix',
  text: () => "function boot() { const C = window.Capacitor, app = !!(C && C.isNativePlatform && C.isNativePlatform()), wake = !!(C && C.isPluginAvailable && C.isPluginAvailable('SherzVoice')); const hide = supported() && !(app && !wake); document.documentElement.classList.toggle('vm-ok', hide); ensureButton(); bindWake(); openTextBar(); }   // mobilefix: in the app, until the on-phone wake word exists, the voice button and the mics stay on screen",
});

console.log(bad ? `\n${bad} step(s) need a look — send me the "!" lines above.` : '\nDone. Next: cd apps && npm run sync, then cd mobile && npx cap sync android && cd android && gradlew assembleDebug, then reinstall the APK.');
process.exit(bad ? 1 : 0);
