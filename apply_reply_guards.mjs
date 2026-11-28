// node apply_reply_guards.mjs
// Adds the language / honesty / care guards (brain/replyGuards.js) to the two places SHERZ's system prompt is built:
//   brain/brain.js       (normal chat and spoken turns)
//   brain/expertTurn.js  (expert mode)
// Each is a one-line change plus an import line. Safe to run twice (backups: *.bak-guards).
import fs from 'node:fs';
let bad = 0;
function patch(file, steps) {
  if (!fs.existsSync(file)) { console.error('✗ ' + file + ' not found — run this in the project folder'); bad++; return; }
  let src = fs.readFileSync(file, 'utf8'); const orig = src;
  for (const st of steps) {
    if (st.done(src)) { console.log('· ' + file + ': ' + st.label + ' — already done'); continue; }
    if (!st.from.test(src)) { console.error('✗ ' + file + ': ' + st.label + ' — the line to change was not found (send me that part of the file)'); bad++; continue; }
    src = src.replace(st.from, st.to); console.log('✓ ' + file + ': ' + st.label);
  }
  if (src !== orig) { fs.writeFileSync(file + '.bak-guards', orig); fs.writeFileSync(file, src); }
}
patch('brain/brain.js', [
  { label: 'import', done: (s) => s.includes("from './replyGuards.js'"), from: /(import \{ withVoiceStyle \} from '\.\/voiceStyle\.js';[^\r\n]*)(\r?\n)/, to: "$1$2import { withReplyGuards } from './replyGuards.js';   // language fact + honesty + care hint$2" },
  { label: 'system prompt guards', done: (s) => s.includes('withReplyGuards(withVoiceStyle('), from: /content: withVoiceStyle\(withLanguage\(systemPrompt, lang\), voice(?:, lang)?\) \}/, to: 'content: withReplyGuards(withVoiceStyle(withLanguage(systemPrompt, lang), voice, lang), { lang, voice, messages }) }' },
]);
patch('brain/expertTurn.js', [
  { label: 'import', done: (s) => s.includes("from './replyGuards.js'"), from: /(import \{ withLanguage, LANGUAGE_REMINDER \} from '\.\.\/lib\/locale\.js';[^\r\n]*)(\r?\n)/, to: "$1$2import { withReplyGuards } from './replyGuards.js';   // language fact + honesty + care hint$2" },
  { label: 'system prompt guards', done: (s) => s.includes('withReplyGuards(withLanguage('), from: /withLanguage\(systemPrompt, lang\) \+(\s*\r?\n\s*'\\n\\n' \+)/, to: 'withReplyGuards(withLanguage(systemPrompt, lang), { lang, tools: true, messages }) +$1' },
]);
console.log(bad ? '\n' + bad + ' problem(s) above.' : '\nDone. Restart the server.');
process.exit(bad ? 1 : 0);
