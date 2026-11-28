// tests/voiceAura.test.mjs — the mood the orb's colour aura follows is read from the words (Latin, Uzbek and Russian)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const src = fs.readFileSync(new URL('../public/voice-mode.js', import.meta.url), 'utf8');
const code = src.slice(src.indexOf('const AP ='), src.indexOf('const moodNow')) + '\nreturn detectMood;';
const detectMood = new Function(code)();

test('aura: warm words → empathetic, glad words → joyful, pushing words → energetic, pondering words → thoughtful', () => {
  const cases = [
    ['I am so sorry, that sounds really hard', 'empathetic'], ['Bugun yolg‘izman, charchadim', 'empathetic'], ['Это очень тяжело, я с тобой. Прости', 'empathetic'],
    ['Ajoyib! Tabriklayman!', 'joyful'], ['Отлично, поздравляю!', 'joyful'], ['Okay, sure!', 'joyful'],
    ["Let's go, come on!", 'energetic'], ['Nice one!!', 'energetic'],
    ['Hmm, maybe it depends', 'thoughtful'], ['Нужно подумать… почему так?', 'thoughtful'], ['Qanday yangiliklar?', 'thoughtful'],
    ['The weather is fine.', 'calm'], ['glove', 'calm'], ['', 'calm'],
  ];
  for (const [text, want] of cases) assert.equal(detectMood(text), want, text);
});
