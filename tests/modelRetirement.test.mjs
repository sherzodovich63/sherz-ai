import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { currentModel, liteEffort, prepareBody, resetLearned } from '../lib/openaiCompat.js';
import { pickDepth } from '../brain/depthRouter.js';

const M = [{ role: 'user', content: 'hi' }];
delete process.env.SHERZ_RETIRED_MODELS; delete process.env.SHERZ_TOOL_MODEL;

test('retired chat models (also from an env variable, also dated ones) become gpt-6-luna; everything else is left alone', () => {
  for (const m of ['gpt-4.1', 'gpt-4.1-mini', 'gpt-4o', 'gpt-4o-mini', 'gpt-4o-mini-2024-07-18', 'GPT-4.1-mini']) assert.equal(currentModel(m), 'gpt-6-luna', m);
  for (const m of ['gpt-6-luna', 'gpt-6.1-sol', 'gpt-4o-mini-transcribe', 'gpt-4o-transcribe', 'gpt-4o-mini-tts', 'ft:gpt-4o-mini:x', '']) assert.equal(currentModel(m), m, m);
  process.env.SHERZ_RETIRED_MODELS = 'keep'; assert.equal(currentModel('gpt-4o-mini'), 'gpt-4o-mini'); delete process.env.SHERZ_RETIRED_MODELS;
});
test('helper calls on Luna run without hidden thinking (its default is medium = slow); an explicit effort is kept', () => {
  resetLearned();
  const a = prepareBody({ model: 'gpt-4.1-mini', messages: M, temperature: 0.1, response_format: { type: 'json_object' } });   // emotion detection: no cap, no effort
  assert.equal(a.model, 'gpt-6-luna'); assert.equal(a.reasoning_effort, 'none'); assert.equal(a.temperature, undefined); assert.deepEqual(a.response_format, { type: 'json_object' });
  const b = prepareBody({ model: 'gpt-6-luna', messages: M, max_tokens: 110 });
  assert.equal(b.reasoning_effort, 'none'); assert.equal(b.max_tokens, undefined); assert.ok(b.max_completion_tokens >= 110);
  assert.equal(prepareBody({ model: 'gpt-6-luna', messages: M, reasoning_effort: 'high' }).reasoning_effort, 'high');
  assert.equal(prepareBody({ model: 'gpt-6-luna', messages: M, tools: [{ type: 'function', function: { name: 'f' } }] }).reasoning_effort, 'none');
  assert.equal(prepareBody({ model: 'gpt-6.1-sol', messages: M, max_tokens: 110 }).reasoning_effort, 'low', 'Sol refuses "none"');
  assert.equal(liteEffort('gpt-6-luna'), 'none'); assert.equal(liteEffort('gpt-6.1-sol'), 'low');
});
test('greetings on Luna are not slowed down by thinking', () => {
  assert.equal(pickDepth({ userText: 'salom', isTrivialGreeting: true, baseModel: 'gpt-6-luna', peek: true }).extra.reasoning_effort, 'none');
  assert.equal(pickDepth({ userText: 'salom', isTrivialGreeting: true, baseModel: 'gpt-6.1-sol', peek: true }).extra.reasoning_effort, 'low');
});
test('no server file still names a chat model that OpenAI shuts down on 2027-01-14', () => {
  const root = path.resolve(import.meta.dirname, '..'), bad = [];
  const files = ['server.js', 'mvp_endpoints.js'];
  for (const d of ['brain', 'brain/policy', 'lib', 'lib/voice', 'lib/docs', 'lib/agent', 'memory', 'nlu', 'proactive', 'services', 'routes', 'personality', 'realtime', 'llm'])
    if (fs.existsSync(path.join(root, d))) for (const f of fs.readdirSync(path.join(root, d))) if (f.endsWith('.js')) files.push(d + '/' + f);
  for (const f of files) if (fs.existsSync(path.join(root, f))) fs.readFileSync(path.join(root, f), 'utf8').split('\n').forEach((l, i) => { if (/['"`]gpt-4(?:\.1|o)(?:-mini)?['"`]/.test(l)) bad.push(f + ':' + (i + 1)); });
  assert.deepEqual(bad, []);
});
