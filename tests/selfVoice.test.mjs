import test from 'node:test';
import assert from 'node:assert/strict';
import { aboutSelf, namesSelf, SELF_VOICE, SELF_TAIL } from '../lib/selfVoice.js';

process.env.GOOGLE_CSE_KEY = 'test'; process.env.GOOGLE_CSE_CX = 'test'; process.env.SHERZ_WEB_DEBUG = '0';
delete process.env.GOOGLE_API_KEY; delete process.env.SERPAPI_KEY; delete process.env.SHERZ_AUTO_SEARCH;
const { runWebLookup, directAnswerFromWeb } = await import('../lib/webLookup.js');
globalThis.fetch = async () => ({ ok: true, json: async () => ({ items: [{ title: 'T', link: 'https://example.com', snippet: 'Some fact.', displayLink: 'example.com' }] }) });

let n = 0;
async function lookup(text, { search = true, force = false } = {}) {
  const systems = [];
  const openai = { chat: { completions: { create: async (b) => { systems.push(b.messages[0].content);
    return { choices: [{ message: { content: b.response_format ? JSON.stringify({ search, query: search ? 'q' : '', reason: search ? 'ok' : 'no_query' }) : 'A finished answer from the web results.' } }] }; } } } };
  const block = await runWebLookup({ userId: 'u' + (++n), text, history: [], openai, force });
  return { systems, direct: directAnswerFromWeb(block), block };
}

test('about SHERZ vs only addressed to SHERZ vs somebody else', () => {
  for (const t of ['What do you think SHERZ still needs?', 'SHERZ haqida nima deysan', 'How is SHERZ different from ChatGPT?', "Nega SHERZ'ning javobi sekin", 'что умеет SHERZ', 'расскажи про Шерза', 'why is SHERZ AI slow', 'SHERZ haqida nima deb o‘ylaysan', 'SHERZ is too slow today', 'SHERZ nima qila oladi', 'Salom SHERZ haqida gapirib ber']) assert.equal(aboutSelf(t), true, t);
  for (const t of ['SHERZ, who won the world cup?', 'Hey SHERZ who won the world cup', 'SHERZ kim yutdi kecha', 'SHERZ what is the capital of Peru', 'who won the match, SHERZ?', 'Sherzod qayerda tug‘ilgan', 'Шерзод кто это', 'open sherz.si please', 'mail me at bek@sherz.co']) assert.equal(aboutSelf(t), false, t);
  assert.equal(namesSelf('SHERZ nima qila oladi'), true); assert.equal(namesSelf('Sherzod kim'), false);
});
test('a question about SHERZ never becomes a web answer: no model call, the main brain replies', async () => {
  for (const t of ['What do you think SHERZ still needs?', 'How is SHERZ different from ChatGPT?', 'SHERZ haqida nima deysan']) {
    const r = await lookup(t); assert.equal(r.block, null, t); assert.equal(r.systems.length, 0, t);
  }
});
test('the retry after an unsure answer does not force a search about SHERZ either', async () => {
  assert.equal((await lookup('What does SHERZ know about me now then', { search: false, force: true })).block, null);
  assert.equal((await lookup('SHERZ nima qila oladi', { search: false, force: true })).block, null, 'the planner said no and the name is in the message');
  assert.ok((await lookup('who won the chess title', { search: false, force: true })).direct, 'other topics are still forced');
});
test('real-world questions are still searched, also when SHERZ is addressed by name', async () => {
  for (const t of ['SHERZ, who won the world cup?', 'who won the chess title', 'Sherzod Karimov kim bo‘lgan']) assert.ok((await lookup(t)).direct, t);
});
test('every helper that writes text the person sees is told it is SHERZ; planners know the name', async () => {
  const r = await lookup('who won the chess title');
  assert.match(r.systems[0], /THE ASSISTANT'S NAME IS SHERZ/); assert.ok(r.systems[1].startsWith(SELF_VOICE));
  const g = await lookup('google who won the chess title');
  assert.match(g.systems[0], /THE ASSISTANT'S NAME IS SHERZ/); assert.ok(g.systems[1].startsWith(SELF_VOICE));
  assert.doesNotMatch(g.block, /WHAT SHERZ CAN AND CANNOT/); assert.match(g.block, /WHAT YOU CAN AND CANNOT/);
});
test('the main brain gets the identity line after the history', async () => {
  const fs = await import('node:fs');
  const brain = fs.readFileSync(new URL('../brain/brain.js', import.meta.url), 'utf8');
  const a = brain.indexOf("content: SELF_TAIL"), b = brain.indexOf('content: _langTail'), h = brain.indexOf('...messages');
  assert.ok(h > 0 && a > h && b > a, 'history → identity → language');
  assert.match(SELF_TAIL, /slip/);
});
