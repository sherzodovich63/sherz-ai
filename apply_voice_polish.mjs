// node apply_voice_polish.mjs
// Two one-line edits in your own files (everything else of this update is whole new files that the zip already placed):
//   brain/brain.js    → the voice language rule gets the person's language  (withVoiceStyle(..., voice, lang))
//   public/i18n.js    → the new text "Close voice mode" in Uzbek / Russian
// Safe to run twice (backups: *.bak-polish).
import fs from 'node:fs';
let bad = 0;
function patch(file, label, done, from, to) {
  if (!fs.existsSync(file)) { console.error('✗ ' + file + ' not found — run this in the project folder'); bad++; return; }
  const src = fs.readFileSync(file, 'utf8');
  if (done(src)) { console.log('· ' + label + ' — already done'); return; }
  if (!from.test(src)) { console.error('✗ ' + label + ' — the line to change was not found (send me that part of ' + file + ')'); bad++; return; }
  fs.writeFileSync(file + '.bak-polish', src); fs.writeFileSync(file, src.replace(from, to)); console.log('✓ ' + label);
}
patch('brain/brain.js', 'brain.js: voice language rule', (s) => /withVoiceStyle\(withLanguage\(systemPrompt, lang\), voice, lang\)/.test(s),
  /withVoiceStyle\(withLanguage\(systemPrompt, lang\), voice\)/, 'withVoiceStyle(withLanguage(systemPrompt, lang), voice, lang)');
patch('public/i18n.js', 'i18n.js: "Close voice mode"', (s) => s.includes("'Close voice mode'"),
  /(\s*)(\[\s*'End voice mode'[^\r\n]*\],)/, "$1$2$1['Close voice mode', 'Ovozli rejimni yopish', 'Закрыть голосовой режим'],");
console.log(bad ? '\n' + bad + ' problem(s) above.' : '\nDone. Restart the server, then hard-refresh the page (Ctrl+Shift+R).');
process.exit(bad ? 1 : 0);
