// Static guard (run from the project root): Expert Mode (the tool-calling path that runs todo / reminder / file tools)
// must give the model the LANGUAGE FACT about the user's latest message, last in the system prompt.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(process.env.EXPERT_JS || 'brain/expertTurn.js', 'utf8');

test('expertTurn.js imports languageFactForMessages from lib/langDetect.js', () => {
  assert.match(src, /import \{ languageFactForMessages as languageOfMessages \} from '\.\.\/lib\/langDetect\.js';/);
});

test('the expert system message ends with the language fact (and still uses withLanguage)', () => {
  assert.match(src, /role: 'system', content: \[expertSystemPrompt, languageFactForMessages\(workingMessages\)\]\.filter\(Boolean\)\.join\('\\n\\n'\)/);
  assert.match(src, /withLanguage\(systemPrompt, lang, langLock\)/);
});
