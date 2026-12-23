// tests/depthRouter.test.mjs - checks brain/depthRouter.js (pure logic, no network).
import assert from 'node:assert/strict';
import { pickDepth, resetDepthCounters } from '../brain/depthRouter.js';

const KEYS = ['SHERZ_DEPTH_ROUTING', 'SHERZ_DEEP_MODEL', 'SHERZ_DEEP_EFFORT', 'SHERZ_NORMAL_EFFORT', 'SHERZ_WORK_EFFORT', 'SHERZ_DEEP_MAX_TOKENS', 'SHERZ_DEEP_PER_HOUR', 'SHERZ_VOICE_DEEP'];
const clear = () => { for (const k of KEYS) delete process.env[k]; resetDepthCounters(); };
const log = console.log; console.log = () => {};   // the router logs one line per turn
let failed = 0;
const t = (name, fn) => { try { clear(); fn(); log('  ok  ' + name); } catch (e) { failed++; console.error('  FAIL ' + name + '\n       ' + (e?.message || e)); } };
const P = (text, o = {}) => pickDepth({ userId: 'u', userText: text, baseModel: 'gpt-6.1-sol', ...o });
const DEEP_EN = 'Explain why the sky is blue and compare it with sunset colours step by step';

t('greeting -> fast, no effort on a non-reasoning fast model', () => { const d = pickDepth({ userText: 'salom', isTrivialGreeting: true, baseModel: 'gpt-4o-mini' }); assert.equal(d.level, 'fast'); assert.deepEqual(d.extra, {}); });
t('everyday chat -> normal, low effort', () => { const d = P('what do you think about coffee in the morning'); assert.equal(d.level, 'normal'); assert.equal(d.extra.reasoning_effort, 'low'); assert.equal(d.timeoutMs, 18000); });
t('one cue alone stays normal', () => assert.equal(P('why is the sky blue?').level, 'normal'));
t('deep: English', () => { process.env.SHERZ_DEEP_MODEL = 'gpt-6.2-sol'; const d = P(DEEP_EN); assert.equal(d.level, 'deep'); assert.equal(d.model, 'gpt-6.2-sol'); assert.equal(d.extra.reasoning_effort, 'high'); assert.equal(d.extra.max_completion_tokens, 16000); assert.equal(d.timeoutMs, 80000); });
t('deep: Uzbek', () => assert.equal((process.env.SHERZ_DEEP_MODEL = 'gpt-6.2-sol', P("Menga ikkita kreditni solishtirib, qaysi biri foydaliroqligini tahlil qilib ber")).level, 'deep'));
t('deep: Russian', () => assert.equal((process.env.SHERZ_DEEP_MODEL = 'gpt-6.2-sol', P('Объясни и сравни два подхода пошагово')).level, 'deep'));
t('deep: code block + question', () => assert.equal((process.env.SHERZ_DEEP_MODEL = 'gpt-6.2-sol', P('```js\nfoo()\n```\nwhy does this fail?')).level, 'deep'));
t('deep: user asks to think carefully', () => assert.equal((process.env.SHERZ_DEEP_MODEL = 'gpt-6.2-sol', P('think carefully: what should I cook tonight')).level, 'deep'));
t('long text without analytical cues stays normal; with a cue goes deep', () => {
  process.env.SHERZ_DEEP_MODEL = 'gpt-6.2-sol';
  const filler = 'the weather was nice and we walked by the river for a long time. '.repeat(25);
  assert.equal(P(filler).level, 'normal'); assert.equal(P(filler + ' Why did that happen?').level, 'deep');
});
t('voice never deep (unless SHERZ_VOICE_DEEP=1)', () => { process.env.SHERZ_DEEP_MODEL = 'gpt-6.2-sol'; assert.equal(P(DEEP_EN, { voice: true }).level, 'normal'); process.env.SHERZ_VOICE_DEEP = '1'; assert.equal(P(DEEP_EN, { voice: true }).level, 'deep'); });
t('expert mode (tools) is not routed deep', () => { process.env.SHERZ_DEEP_MODEL = 'gpt-6.2-sol'; assert.equal(P(DEEP_EN, { expertMode: true }).level, 'normal'); });
t('no stronger model available -> stays normal', () => assert.equal(pickDepth({ userText: DEEP_EN, baseModel: 'gpt-4.1-mini' }).level, 'normal'));
t('deep model that is not a reasoning model: model switches, no effort sent', () => { process.env.SHERZ_DEEP_MODEL = 'gpt-4.1'; const d = pickDepth({ userText: DEEP_EN, baseModel: 'gpt-4.1-mini' }); assert.equal(d.level, 'deep'); assert.equal(d.model, 'gpt-4.1'); assert.deepEqual(d.extra, {}); });
t('kill switch SHERZ_DEPTH_ROUTING=0 = old behaviour', () => { process.env.SHERZ_DEPTH_ROUTING = '0'; process.env.SHERZ_DEEP_MODEL = 'gpt-6.2-sol'; const d = P(DEEP_EN); assert.equal(d.level, 'normal'); assert.equal(d.model, 'gpt-6.1-sol'); assert.deepEqual(d.extra, {}); });
t('effort from the environment is sanitised (none/max are never sent)', () => {
  process.env.SHERZ_DEEP_MODEL = 'gpt-6.2-sol';
  process.env.SHERZ_DEEP_EFFORT = 'max'; assert.equal(P(DEEP_EN).extra.reasoning_effort, 'high');
  process.env.SHERZ_DEEP_EFFORT = 'none'; assert.equal(P(DEEP_EN).extra.reasoning_effort, 'high');
  process.env.SHERZ_DEEP_EFFORT = 'xhigh'; assert.equal(P(DEEP_EN).extra.reasoning_effort, 'xhigh');
  process.env.SHERZ_NORMAL_EFFORT = 'none'; assert.equal(P('hello there my friend').extra.reasoning_effort, 'low');
});
t('hourly cap: extra deep turns run as normal, peek does not count', () => {
  process.env.SHERZ_DEEP_MODEL = 'gpt-6.2-sol'; process.env.SHERZ_DEEP_PER_HOUR = '2';
  for (let i = 0; i < 5; i++) assert.equal(P(DEEP_EN, { peek: true }).level, 'deep');
  assert.equal(P(DEEP_EN).level, 'deep'); assert.equal(P(DEEP_EN).level, 'deep');
  const d = P(DEEP_EN); assert.equal(d.level, 'normal'); assert.ok(d.reasons.includes('hourly-cap')); assert.equal(d.model, 'gpt-6.1-sol');
  assert.equal(P(DEEP_EN, { userId: 'someone-else' }).level, 'deep');
});
t('work mode: work level, medium effort (high when the message is hard)', () => {
  const a = P('please continue', { workMode: { name: 'x' } }); assert.equal(a.level, 'work'); assert.equal(a.extra.reasoning_effort, 'medium');
  assert.equal(P(DEEP_EN, { workMode: { name: 'x' } }).extra.reasoning_effort, 'high');
});
console.log = log;
if (failed) { console.error(`${failed} test(s) failed`); process.exitCode = 1; } else console.log('depthRouter: all tests passed');
