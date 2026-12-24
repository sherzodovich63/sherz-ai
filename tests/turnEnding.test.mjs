import test from 'node:test';
import assert from 'node:assert/strict';
import { turnEnding } from '../lib/selfVoice.js';
import { decideResponsePolicy } from '../brain/policy/responsePolicy.js';
import { buildResponseInstruction } from '../brain/responseComposer.js';
import { buildSystemPrompt } from '../brain/systemPrompt.js';
import { CORE_PERSONA_DIRECTIVE } from '../brain/corePersona.js';

const instruction = (text, mode, emotion = { label: 'neutral' }) => buildResponseInstruction({ policy: decideResponsePolicy({ text, emotion }), text, emotion, ctx: { mode }, friendBrainState: {}, userProfile: { preferredName: 'A' } });
const FORCED = /KAMIDA 1 TA|bu SHART|SAVOL SHABLONLARI|gapirtiradigan|gapirtirish|\+ [^\n]*1 ta savol|deb so'ra/i;

test('no strategy or mode orders a question any more', () => {
  for (const text of ['Bugun kayfiyatim yaxshi, sen-chi?', 'charchadim', 'reja qilaylik', 'gapirma', 'rahmat, tushunarli']) for (const mode of ['LISTEN', 'INQUIRE', 'HELP', 'COMFORT'])
    assert.doesNotMatch(instruction(text, mode), FORCED, `${mode}: ${text}`);
});
test('the persona carries the ending rule and still allows real questions', () => {
  assert.match(CORE_PERSONA_DIRECTIVE, /do NOT end replies with a question out of habit/);
  assert.match(CORE_PERSONA_DIRECTIVE, /genuinely need missing information/);
  assert.match(buildSystemPrompt(), /savol bilan TUGATMA/);
});
test('after a reply that closed with a question the rule gets firmer; user questions do not count', () => {
  const a = (content) => [{ role: 'user', content: 'salom?' }, { role: 'assistant', content }, { role: 'user', content: 'yaxshi?' }];
  for (const s of ['Bugun nima qilasan?', 'Really? 😊', 'Nima deysan? ”']) assert.match(turnEnding(a(s)), /WITHOUT a question/, s);
  for (const s of ['Zo‘r.', 'Savol? Javob shu.']) assert.doesNotMatch(turnEnding(a(s)), /WITHOUT a question/, s);
  assert.match(turnEnding([]), /then stop/); assert.match(turnEnding(null), /then stop/);
});
