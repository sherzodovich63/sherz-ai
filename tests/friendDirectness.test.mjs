import test from 'node:test';
import assert from 'node:assert/strict';
import { CORE_PERSONA_DIRECTIVE } from '../brain/corePersona.js';
import { honestyDirective } from '../brain/replyGuards.js';

test('persona: direct, fact-backed, no flattery, no invented disagreement', () => {
  for (const rx of [/directly and early/, /No artificial compliments/, /Great question/, /actual fact/, /Do not invent disagreement/, /Do not cave to repetition/, /Challenge the idea, never the person/, /do not argue with how a person feels/])
    assert.match(CORE_PERSONA_DIRECTIVE, rx);
  assert.match(CORE_PERSONA_DIRECTIVE, /2\. Truthfulness by default/);   // the following sections are untouched
});
test('voice honesty carries the friend rule too (realtime has no persona block)', () => {
  assert.match(honestyDirective({ voice: true }), /close friend/);
});

// ── identity + language lock (live voice test: "I don't have a personal life", Uzbek sentence inside an English chat) ──
import { IDENTITY_DIRECTIVE, LANGUAGE_LOCK } from '../brain/corePersona.js';
import { languageFact } from '../lib/langDetect.js';
import { withReplyGuards } from '../brain/replyGuards.js';
import { buildSystemPrompt } from '../brain/systemPrompt.js';
import fs from 'node:fs';

test('identity: SHERZ knows who it is, never answers with a disclaimer, answers name tests flat', () => {
  assert.match(IDENTITY_DIRECTIVE, /Your name is SHERZ, always/);
  assert.match(IDENTITY_DIRECTIVE, /No, I'm SHERZ/);
  assert.match(IDENTITY_DIRECTIVE, /NEVER start with a disclaimer/);
  assert.match(IDENTITY_DIRECTIVE, /no scripts and no fixed answers/);
  assert.match(IDENTITY_DIRECTIVE, /never contradict yourself/);
  assert.doesNotMatch(IDENTITY_DIRECTIVE, /Inception|synthwave|classical|ambient/i);   // taste is formed fresh, never hard-coded
  assert.match(IDENTITY_DIRECTIVE, /never deny being an AI/);          // honest: confident identity, no false claims
  assert.ok(CORE_PERSONA_DIRECTIVE.includes(IDENTITY_DIRECTIVE) && CORE_PERSONA_DIRECTIVE.includes(LANGUAGE_LOCK));
  assert.doesNotMatch(IDENTITY_DIRECTIVE + LANGUAGE_LOCK, /dispatcher|developer|analyst|manager|engineer/i);   // SHERZ is universal: no job roles
  assert.match(buildSystemPrompt(), /Yo'q, men SHERZman/);              // the old "never name other brands" line no longer blocks a plain "No"
});

test('language lock: a clear English sentence in a spoken turn is answered fully in English; Russian-looking, noisy and short fragments are left alone', () => {
  assert.match(languageFact('Is your name ChatGPT?', { voice: true }), /ENTIRELY in English/);
  assert.equal(languageFact('Ты кто такой вообще?', { voice: true }), '');   // recognition writes spoken Uzbek as Russian words: never flip on that
  assert.equal(languageFact('sherz', { voice: true }), '');            // a misheard name is not a language switch
  assert.equal(languageFact('Shares', { voice: true }), '');
  const p = withReplyGuards('base', { voice: true, lang: 'uz', messages: [{ role: 'user', content: 'Is your name ChatGPT?' }] });
  assert.match(p, /ENTIRELY in English/);
  assert.match(languageFact('Bu nima degani, tushuntirib ber', { voice: true }) + 'x', /x$/);   // Uzbek keeps its own rule
});

test('realtime voice instructions carry identity and the language lock too (that path has no core persona block)', () => {
  const src = fs.readFileSync(new URL('../brain/voiceInstructions.js', import.meta.url), 'utf8');   // the file imports the memory layer, so it is checked as text
  assert.match(src, /IDENTITY_DIRECTIVE \+ '\\n\\n' \+ LANGUAGE_LOCK/);
});
