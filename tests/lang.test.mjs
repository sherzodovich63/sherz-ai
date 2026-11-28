// tests/lang.test.mjs — the language/script detector against real-style Uzbek (Latin + Cyrillic), Russian, English and mixed messages,
// the honesty / care guards added to SHERZ's prompt, and the live-eval tool (against a fake model).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { detectLanguage, languageFact } from '../lib/langDetect.js';
import { withReplyGuards, honestyDirective, riskHint, lastUserText } from '../brain/replyGuards.js';
import { runEval } from '../tools/lang_eval.mjs';

const cases = JSON.parse(fs.readFileSync(new URL('./fixtures/lang-cases.json', import.meta.url), 'utf8'));

test('detector: every case in the regression set gets its language and script right', () => {
  const wrong = cases.map((c) => ({ c, d: detectLanguage(c.text) })).filter(({ c, d }) => d.lang !== c.lang || d.script !== c.script);
  assert.deepEqual(wrong.map(({ c, d }) => `${c.text} → ${d.lang}/${d.script}`), []);
  assert.ok(cases.length >= 55 && cases.some((c) => c.holdout) && cases.some((c) => c.mixed));
});

test('detector: no clear signal means no claim — short, empty and name-only messages are not guessed', () => {
  for (const t of ['', '   ', 'ok', 'ha', '👍', '12345', 'Sherz']) { const d = detectLanguage(t); assert.ok(!d.lang || d.confidence < 0.55, `${t} → ${JSON.stringify(d)}`); assert.equal(languageFact(t), ''); }
});

test('detector: the same Uzbek in two scripts is told apart, and mixing is noticed without changing the main language', () => {
  assert.deepEqual(['latin', 'cyrillic'], [detectLanguage('Bugun juda charchadim, hech narsa qilgim kelmayapti').script, detectLanguage('Бугун жуда чарчадим, ҳеч нарса қилгим келмаяпти').script]);
  const mixed = detectLanguage('Ertaga presentation bor, nima desam bilmayman');
  assert.equal(mixed.lang, 'uz');
});

test('language fact: Uzbek names its script; Russian/English are named in text chat only; spoken turns get only the Uzbek script fact', () => {
  assert.match(languageFact('Мен жуда чарчадим, ҳеч нарса қилгим келмаяпти'), /CYRILLIC.*do not switch to Latin/);
  assert.match(languageFact('Bugun juda charchadim, hech narsa qilgim kelmayapti'), /LATIN.*do not switch to Cyrillic/);
  assert.match(languageFact('Привет, как дела? Что нового сегодня?'), /Russian/);
  assert.equal(languageFact('Привет, как дела? Что нового сегодня?', { voice: true }), '');
  assert.match(languageFact('Bugun juda charchadim, hech narsa qilgim kelmayapti', { voice: true }), /LATIN/);
});

test('guards: the original prompt comes first and unchanged; honesty is always there; the care hint only when it matters', () => {
  const msgs = [{ role: 'user', content: 'Dollar kursi hozir qancha?' }];
  const p = withReplyGuards('BASE PROMPT', { lang: 'uz', messages: msgs });
  assert.ok(p.startsWith('BASE PROMPT\n\n'));
  assert.match(p, /HONESTY \(applies to every answer\)/); assert.match(p, /NEVER invent specifics/); assert.match(p, /Ishonchim komil emas/);
  assert.match(p, /CARE FOR THIS QUESTION[\s\S]*money/);
  const calm = withReplyGuards('BASE', { lang: 'uz', messages: [{ role: 'user', content: 'Salom, qalaysan? Bugun hozir uyga ketyapman' }] });
  assert.ok(!/CARE FOR THIS/.test(calm));
  assert.equal(withReplyGuards(null, {}).startsWith('\n\n'), true);                      // empty prompt is safe
});

test('guards: spoken turns get the short honesty text, expert mode adds the "name the tool you used" rule', () => {
  assert.match(honestyDirective({ voice: true }), /HONESTY \(spoken\)/);
  assert.ok(honestyDirective({ voice: true }).length < honestyDirective().length / 2);
  assert.match(honestyDirective({ tools: true }), /Never cite a source you did not actually fetch/);
  assert.ok(!/Never cite a source/.test(honestyDirective()));
});

test('care hints: money, health, law, live facts and contact details are noticed in Uzbek, Russian and English — everyday chat is not', () => {
  const yes = { money: ['Bu telefon narxi qancha?', 'Сколько стоит доллар?', 'What is the exchange rate?'], health: ['Bu dori dozasini qanday ichaman?', 'Какая доза этого лекарства?', 'What dose of this medicine?'],
    law: ['Bu jarima qancha, qonun bo‘yicha?', 'Нужна ли виза?', 'Do I need a visa?'], live: ['Bugungi yangiliklar nima?', 'Какие последние новости?', 'What is the latest news?'], contact: ['Klinikaning telefon raqami qanday?', 'Какой адрес?', 'What are the opening hours?'] };
  for (const [id, list] of Object.entries(yes)) for (const t of list) assert.match(riskHint(t), new RegExp(id === 'live' ? 'right now' : id === 'contact' ? 'contact details' : id === 'law' ? 'law' : id), t);
  for (const t of ['Salom, qalaysan?', 'Hozir uyga ketyapman', 'Мне грустно сегодня', 'I feel tired', 'Menga hikoya aytib ber', '']) assert.equal(riskHint(t), '', t);
});

test('guards: the latest user text is read from plain and image-style messages; a guard failure never breaks the prompt', () => {
  assert.equal(lastUserText([{ role: 'user', content: 'a' }, { role: 'assistant', content: 'b' }, { role: 'user', content: [{ type: 'text', text: 'rasm' }, { type: 'image_url', image_url: { url: 'x' } }] }]), 'rasm');
  assert.equal(lastUserText(null), '');
  assert.equal(withReplyGuards('BASE', { messages: [{ role: 'user', content: { weird: true } }] }).startsWith('BASE'), true);
});

test('wiring: brain.js and expert mode build their prompt through the guards, and the spoken-engine instructions do too', () => {
  const read = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8');
  assert.match(read('../brain/brain.js'), /withReplyGuards\(withVoiceStyle\(withLanguage\(systemPrompt, lang\), voice, lang\), \{ lang, voice, messages \}\)/);
  assert.match(read('../brain/expertTurn.js'), /withReplyGuards\(withLanguage\(systemPrompt, lang\), \{ lang, tools: true, messages \}\)/);
  assert.match(read('../brain/voiceInstructions.js'), /withReplyGuards\(/);
});

test('eval tool: sends each case through the guards, checks language and script of the reply, and reports honestly', async () => {
  const seen = [];
  const replies = ['Salom! Bugun yaxshi, rahmat. O‘zing qalaysan?', 'Привет! Всё хорошо, спасибо.', '👍', 'Мен яхши, раҳмат, ўзингиз қалайсиз?'];
  let i = 0;
  const fetchImpl = async (url, init) => { const body = JSON.parse(init.body); seen.push(body); return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: replies[i++ % replies.length] } }] }) }; };
  const four = [{ text: 'Salom, qalaysan?', lang: 'uz', script: 'latin' }, { text: 'Salom, qalaysan?', lang: 'uz', script: 'latin' }, { text: 'Hello how are you today', lang: 'en', script: 'latin' }, { text: 'Салом, қалайсан?', lang: 'uz', script: 'cyrillic' }];
  const res = await runEval({ cases: four, apiKey: 'k', fetchImpl });
  assert.deepEqual(res.rows.map((r) => r.verdict), ['ok', 'wrong', 'unclear', 'ok']);               // a Russian answer to an Uzbek message is caught, an emoji-only answer is too short to judge
  assert.equal(res.counts.unclear, 1); assert.ok(Math.abs(res.rate - 2 / 3) < 0.01);
  assert.equal(seen[0].messages[0].role, 'system'); assert.match(seen[0].messages[0].content, /HONESTY/); assert.match(seen[0].messages[0].content, /LANGUAGE FACT/);
  assert.equal(seen[0].messages[1].content, 'Salom, qalaysan?');
  const failing = await runEval({ cases: four.slice(0, 1), apiKey: 'k', fetchImpl: async () => ({ ok: false, status: 401, json: async () => ({ error: { message: 'bad key' } }) }) });
  assert.equal(failing.rows[0].verdict, 'error'); assert.match(failing.rows[0].got, /bad key/);
});
