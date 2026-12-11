import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanGreeting, detectLang, buildGreetingPrompt, createGreetingService } from '../lib/greeting.js';

test('detectLang: Uzbek (Latin, incl. words like do\'st), English, Russian', () => {
  assert.equal(detectLang("bugun do'stim bilan gaplashdim"), 'uz');
  assert.equal(detectLang('remind me in 5 minutes'), 'en');
  assert.equal(detectLang('напомни мне через 5 минут'), 'ru');
  assert.equal(detectLang(''), null);
  assert.equal(detectLang('Add a todo: test seven'), 'en');
  assert.equal(detectLang('12345 :)'), null);
});

test('cleanGreeting rejects "as an AI" openers in all three languages', () => {
  for (const bad of ["AI sifatida men doim shuni o'ylayman: vaqt nima?", "Sun'iy intellekt sifatida men bilaman", 'As an AI, I always wonder about time.', 'Как ИИ, я всегда думаю о времени.'])
    assert.equal(cleanGreeting(bad), null, bad);
  assert.ok(cleanGreeting('Kech tushdi. Bugun nimalar bilan band bo‘ldingiz?'));
});

test('prompt names the user\'s language and forbids the AI opener', () => {
  const base = { now: new Date(), tz: 'Asia/Tashkent', hour: 10, weekday: 'Monday', intent: 'checkin' };
  assert.match(buildGreetingPrompt({ ...base, lang: 'en' }).system, /write in English/);
  assert.match(buildGreetingPrompt({ ...base, lang: 'ru' }).system, /Russian/);
  assert.match(buildGreetingPrompt({ ...base }).system, /write in English/);
  assert.match(buildGreetingPrompt({ ...base, lang: 'uz' }).system, /never open with .*as an AI/);
});

test('service: last message in English → prompt asks for English; "as an AI" model output → fallback', async () => {
  let seen;
  const openai = { chat: { completions: { create: async (a) => { seen = a; return { choices: [{ message: { content: 'As an AI, I always think about time.' } }] }; } } } };
  const prisma = { message: { findFirst: async () => ({ text: 'remind me to call mom please', createdAt: new Date(Date.now() - 3 * 3.6e6) }) } };
  const svc = createGreetingService({ openai, prisma });
  const out = await svc.get({ userId: 'u-test', tz: 'Asia/Tashkent' });
  assert.match(seen.messages[0].content, /write in English/);
  assert.equal(out.source, 'fallback');
});
