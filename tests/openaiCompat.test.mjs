// tests/openaiCompat.test.mjs - checks lib/openaiCompat.js against a strict local fake of a GPT-6 style API (no network, no key).
import assert from 'node:assert/strict';
import http from 'node:http';
import OpenAI from 'openai';
import { prepareBody, isReasoningModel, resetLearned } from '../lib/openaiCompat.js';

const seen = [];
const server = http.createServer((req, res) => {
  let raw = ''; req.on('data', (c) => (raw += c)); req.on('end', () => {
    const q = JSON.parse(raw || '{}'); seen.push(q);
    const bad = (m) => { res.writeHead(400, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { message: m, type: 'invalid_request_error' } })); };
    if (q.model === 'gpt-6.1-sol') {
      if (q.max_tokens !== undefined) return bad("Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead.");
      if (q.temperature !== undefined && q.temperature !== 1) return bad("Unsupported value: 'temperature' does not support 0.6 with this model.");
      if (q.seed !== undefined) return bad("Unsupported parameter: 'seed' is not supported with this model.");
      if (q.tools && q.reasoning_effort === undefined) return bad("On this model, function tools conflict with the default 'reasoning_effort' in Chat Completions.");
      if (q.reasoning_effort === 'none') return bad("Unsupported value: 'reasoning_effort' does not support 'none' with this model. Supported values are: 'low', 'medium', 'high', and 'xhigh'.");
    }
    if (q.stream) {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', choices: [{ index: 0, delta: { content: 'hey' }, finish_reason: null }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
      return res.end();
    }
    const think = JSON.stringify(q.messages).includes('THINK') && (q.max_completion_tokens || 1e9) < 1000;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ id: 'x', object: 'chat.completion', model: q.model, choices: [{ index: 0, finish_reason: think ? 'length' : 'stop', message: { role: 'assistant', content: think ? '' : 'ok' } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }));
  });
});
await new Promise((r) => server.listen(0, r));
const client = new OpenAI({ apiKey: 'test', baseURL: `http://127.0.0.1:${server.address().port}/v1`, maxRetries: 0 });
const M = [{ role: 'user', content: 'hi' }];
let failed = 0;
const t = async (name, fn) => { try { resetLearned(); seen.length = 0; await fn(); console.log('  ok  ' + name); } catch (e) { failed++; console.error('  FAIL ' + name + '\n       ' + (e?.message || e)); } };

try {
  await t('isReasoningModel', () => {
    for (const m of ['gpt-6.1-sol', 'gpt-6-luna', 'gpt-5.5', 'o3-mini']) assert.equal(isReasoningModel(m), true, m);
    for (const m of ['gpt-4o-mini', 'gpt-4.1', 'gpt-5-chat-latest', 'text-embedding-3-small', '']) assert.equal(isReasoningModel(m), false, m);
  });
  await t('legacy params are translated (max_tokens, temperature)', async () => {
    const b = prepareBody({ model: 'gpt-6.1-sol', messages: M, temperature: 0.6, max_tokens: 150, top_p: 0.9 });
    assert.equal(b.max_tokens, undefined); assert.equal(b.temperature, undefined); assert.equal(b.top_p, undefined);
    assert.equal(b.max_completion_tokens, 950); assert.equal(b.reasoning_effort, 'low');
    const r = await client.chat.completions.create({ model: 'gpt-6.1-sol', messages: M, temperature: 0.6, max_tokens: 60 });
    assert.equal(r.choices[0].message.content, 'ok'); assert.equal(seen.length, 1);
  });
  await t('older models pass through untouched', async () => {
    await client.chat.completions.create({ model: 'gpt-4o-mini', messages: M, temperature: 0.2, max_tokens: 40, response_format: { type: 'json_object' } });
    assert.equal(seen[0].temperature, 0.2); assert.equal(seen[0].max_tokens, 40); assert.equal(seen[0].reasoning_effort, undefined);
  });
  await t('explicit caller settings are kept (effort, big cap, temperature 1)', () => {
    const b = prepareBody({ model: 'gpt-6.1-sol', messages: M, reasoning_effort: 'high', max_completion_tokens: 4000, temperature: 1 });
    assert.equal(b.reasoning_effort, 'high'); assert.equal(b.max_completion_tokens, 4000); assert.equal(b.temperature, 1);
  });
  const tools = [{ type: 'function', function: { name: 'f', parameters: { type: 'object', properties: {} } } }];
  await t('tools: model that refuses "none" -> tool model, then learned', async () => {
    process.env.SHERZ_TOOL_MODEL = 'gpt-4.1';
    const r = await client.chat.completions.create({ model: 'gpt-6.1-sol', messages: M, tools, temperature: 0.6, max_tokens: 100 });
    assert.equal(r.choices[0].message.content, 'ok');
    assert.equal(seen.at(-1).model, 'gpt-4.1'); assert.equal(seen.at(-1).reasoning_effort, undefined);
    const before = seen.length;
    await client.chat.completions.create({ model: 'gpt-6.1-sol', messages: M, tools });
    assert.equal(seen.length, before + 1, 'second tool call must go straight to the tool model'); assert.equal(seen.at(-1).model, 'gpt-4.1');
  });
  await t('unknown unsupported parameter is dropped and remembered', async () => {
    await client.chat.completions.create({ model: 'gpt-6.1-sol', messages: M, seed: 7 });
    assert.equal(seen.length, 2); assert.equal(seen.at(-1).seed, undefined);
    await client.chat.completions.create({ model: 'gpt-6.1-sol', messages: M, seed: 7 });
    assert.equal(seen.length, 3, 'learned: no failed attempt the second time');
  });
  await t('empty answer (thinking used the whole cap) is retried with a bigger cap', async () => {
    const r = await client.chat.completions.create({ model: 'gpt-6.1-sol', messages: [{ role: 'user', content: 'THINK hard' }], max_tokens: 90 });
    assert.equal(r.choices[0].message.content, 'ok'); assert.equal(seen.length, 2); assert.ok(seen[1].max_completion_tokens > seen[0].max_completion_tokens);
  });
  await t('streaming works through the wrapper', async () => {
    const s = await client.chat.completions.create({ model: 'gpt-6.1-sol', messages: M, stream: true, temperature: 0.6, max_tokens: 500 });
    let text = ''; for await (const ch of s) text += ch.choices?.[0]?.delta?.content || '';
    assert.equal(text, 'hey'); assert.equal(seen[0].stream, true); assert.equal(seen[0].temperature, undefined);
  });
} finally { server.close(); }
if (failed) { console.error(`${failed} test(s) failed`); process.exitCode = 1; } else console.log('openaiCompat: all tests passed');
