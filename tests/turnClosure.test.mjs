import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { splitClosing, signals, decide, closeTurn, holdClosing, closureMode, endsWithQuestion } from '../brain/turnClosure.js';
import { decideResponsePolicy, buildPhasePlan, buildPolicyDirectives } from '../brain/policy/responsePolicy.js';
import { buildResponseInstruction } from '../brain/responseComposer.js';

const { cases } = JSON.parse(fs.readFileSync(new URL('./fixtures/turn_closure.cases.json', import.meta.url), 'utf8'));
const run = (c) => { const s = signals({ userText: c.user, messages: c.prev.map((content) => ({ role: 'assistant', content })), text: c.reply }); return { ...s, ...decide(s) }; };

test('split: only the trailing questions are the closing', () => {
  assert.deepEqual(splitClosing('Yaxshi. Nega? Chunki shunday.'), { body: 'Yaxshi. Nega? Chunki shunday.', closing: '' });
  assert.deepEqual(splitClosing('Good. Why? How so? 😊'), { body: 'Good.', closing: 'Why? How so? 😊' });
  assert.deepEqual(splitClosing('Line one\nReally?'), { body: 'Line one', closing: 'Really?' });
  assert.deepEqual(splitClosing('Costs 3.50 now. Ok?'), { body: 'Costs 3.50 now.', closing: 'Ok?' });
});
test('eval cases: no needed question is ever dropped, and every habit question is', () => {
  for (const c of cases) assert.equal(run(c).act, c.label === 'habit' ? 'drop' : 'keep', c.reply + ' ' + JSON.stringify(run(c)));
});
test('shadow (default) changes nothing, "on" applies, logs never contain text', () => {
  const c = cases[2]; const logs = []; const go = (mode) => closeTurn({ userText: c.user, messages: [], text: c.reply, mode, log: (l) => logs.push(l) });
  assert.equal(closureMode({}), 'shadow'); assert.equal(go('shadow'), c.reply); assert.ok(!endsWithQuestion(go('on'))); assert.equal(go('off'), c.reply);
  assert.equal(logs.length, 2); for (const l of logs) assert.doesNotMatch(l, /kayfiyat|rejalashtir/i);
});
test('stream: a dropped question is never shown; kept text always arrives complete, for any chunking', () => {
  const texts = [...cases.map((c) => c.reply), 'Why not? Because it rains. Take a coat.', 'One?\n\nTwo. Three', 'No end', 'a? b? c?', 'Ha.', '1. Birinchi\n2. Ikkinchi? Yo‘q.'];
  for (const t of texts) for (const n of [1, 3, 7, 500]) for (const final of [t, splitClosing(t).body || t]) {
    let shown = ''; const h = holdClosing((d) => { shown += d; }, 'on');
    for (let i = 0; i < t.length; i += n) h.push(t.slice(i, i + n));
    assert.ok(final.startsWith(shown.trimEnd()), `shown early: ${JSON.stringify(shown)} of ${JSON.stringify(final)}`);
    h.end(final); assert.equal(shown.trimEnd(), final, JSON.stringify(t) + n);
  }
  let first = ''; const h = holdClosing((d) => { first += d; }, 'on'); h.push('Bugun '); assert.equal(first, 'Bugun ', 'the first words are not delayed');
});
test('no question slots left: neutral messages get no support template, no strategy or mode mentions a question', () => {
  assert.equal(decideResponsePolicy({ text: 'Bugun kayfiyatim yaxshi, sen-chi?', emotion: { label: 'neutral' } }).strategy, 'neutral');
  for (const text of ['Bugun kayfiyatim yaxshi', 'charchadim', 'reja qilaylik', 'gapirma']) for (const mode of ['LISTEN', 'INQUIRE', 'HELP', 'COMFORT']) {
    const policy = decideResponsePolicy({ text, emotion: { label: 'neutral' } }); assert.ok(!('askQuestions' in policy));
    assert.doesNotMatch(buildResponseInstruction({ policy, text, emotion: {}, ctx: { mode }, friendBrainState: {}, userProfile: {} }), /savol|so'ra|nima deb chaqiray/i, `${mode}: ${text}`);
  }
  assert.doesNotMatch(buildPolicyDirectives(buildPhasePlan({ text: 'charchadim' })), /savol|CAUSE/i);
});
