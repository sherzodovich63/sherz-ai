import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { MATRIX } from './probe.matrix.mjs';
import { healSentence, audit, createHealer, detectLang } from '../lib/voice/heal.js';
import { languageReminder } from '../brain/langReminder.js';
import { voiceFacts, pickFacts, invalidateFactSnapshot } from '../lib/memory/voiceFacts.js';
import { fillerFor, needsFiller } from '../lib/voice/filler.js';
import { toneFor, createToneTracker, deliveryPlan, toneDirective, capReply, IDENTITY_LOCK } from '../brain/tone.js';
import { createHybridCache } from '../lib/memory/hybridCache.js';
import { serveEarly, loadVoiceContext, rankFacts } from '../lib/memory/voiceContext.js';
import { pooledUrl, prismaOptions, startWarmup } from '../lib/db/warm.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ctxOf = (c) => ({ lang: c.lang, hasMemory: !!c.facts, mustMention: c.mustMention });

test('matrix has 50+ cases across uz/en/ru', () => {
  assert.ok(MATRIX.length >= 50);
  for (const l of ['uz', 'en', 'ru']) assert.ok(MATRIX.filter((c) => c.lang === l).length >= 17);
});

for (const c of MATRIX.filter((x) => x.bad)) {
  test(`probe ${c.id} [${c.group}] bad reply is caught and healed, good reply passes`, async () => {
    const ctx = ctxOf(c);
    assert.ok(audit(c.bad, ctx).length > 0, `bad reply not detected: ${c.bad}`);
    assert.deepEqual(audit(c.good, ctx), [], `good reply flagged: ${c.good}`);
    const healer = createHealer(ctx, { translate: async () => c.good });         // a working translator → wrong-language sentences are re-spoken in the right language
    const spoken = [];
    for (const s of c.bad.match(/[^.!?…]+[.!?…]*/g)) spoken.push(...(await healer.push(s)).say);
    const out = spoken.join(' ');
    assert.deepEqual(audit(out, { ...ctx, mustMention: [] }), [], `healed output still violates: "${out}"`);
  });
}

test('wrong language without a translator is dropped, never spoken', async () => {
  const h = createHealer({ lang: 'uz' });
  const r = await h.push('It might be sunny and warm today, quite nice.');
  assert.deepEqual(r.say, []); assert.equal(h.stats().reroute, 1);
});

test('a slow translator is abandoned after translateMs', async () => {
  const h = createHealer({ lang: 'uz' }, { translate: () => sleep(500).then(() => "Quyoshli va iliq bo'lishi mumkin."), translateMs: 60 });
  const t = Date.now(); const r = await h.push('It might be sunny and warm today, quite nice.');
  assert.deepEqual(r.say, []); assert.ok(Date.now() - t < 300);
});

test('identity fix flips "Yes" to "No"; honest AI statements are untouched', () => {
  assert.equal(healSentence("Yes, I'm ChatGPT.", { lang: 'en' }).text, "No, I'm SHERZ.");
  assert.equal(healSentence("No, I'm SHERZ, an AI, but I'm paying real attention.", { lang: 'en' }).action, 'pass');
  assert.equal(healSentence('Ha, men ChatGPTman.', { lang: 'uz' }).text, "Yo'q, men SHERZman.");
});

test('disclaimer clause removed, remainder kept and capitalised', () => {
  const r = healSentence("As an AI, I should say that I'm limited, but I love finding surprising ideas.", { lang: 'en' });
  assert.equal(r.action, 'fixed'); assert.match(r.text, /love finding surprising ideas\.$/);
});

test('memory denial only counts when memory exists', () => {
  assert.equal(healSentence("I don't remember your name.", { lang: 'en', hasMemory: false }).action, 'pass');
  assert.equal(healSentence("I don't remember your name.", { lang: 'en', hasMemory: true }).action, 'drop');
});

test('language detector: scripts and markers', () => {
  assert.equal(detectLang('Привет, как у тебя дела сегодня?').lang, 'ru');
  assert.equal(detectLang("Bugun ob-havo juda yaxshi, men sizga yordam bera olaman.").lang, 'uz');
  assert.equal(detectLang('I think this is really a good idea for you.').lang, 'en');
  assert.equal(detectLang('Aziz.').lang, null);
});

// ── tone ──
for (const c of MATRIX.filter((x) => x.mood)) {
  test(`tone ${c.id}: ${c.mood} → ${c.style}`, () => {
    const p = createToneTracker().update(c.user, { lang: c.lang });
    assert.equal(p.mood, c.mood);
    const plan = deliveryPlan(p, { voice: true });
    assert.equal(plan.style, c.style);
    assert.ok(toneDirective(p, { voice: true }).includes(IDENTITY_LOCK));
    if (c.mood !== 'happy') assert.equal(plan.humor, false);
  });
}
test('tone is smoothed: one angry word does not flip a calm conversation, and the mood fades', () => {
  const t = createToneTracker();
  t.update('Tell me about the history of Samarkand and its main squares', {});
  assert.equal(t.update('hmm that is stupid', {}).mood, 'neutral');
  const sad = t.update('I feel so sad and lonely today', {}); assert.equal(sad.mood, 'sad');
  for (let i = 0; i < 4; i++) t.update('ok what is the capital of France please tell me', {});
  assert.equal(t.update('and what about Italy in the same way please', {}).mood, 'neutral');
});
test('capReply cuts at a sentence boundary', () => {
  const plan = { maxSentences: 2, maxWords: 70 };
  assert.equal(capReply('One. Two. Three. Four.', plan), 'One. Two.');
  assert.equal(capReply('No punctuation at all', plan), 'No punctuation at all');
});

// ── cache + voice context ──
test('hybrid cache: fresh hit, stale-while-revalidate, single flight, budget fallback, LRU', async () => {
  let t = 1000; const c = createHybridCache({ max: 2, ttlMs: 100, staleMs: 1000, now: () => t });
  let calls = 0; const load = async () => { calls++; await sleep(5); return calls; };
  assert.equal(await c.get('a', load), 1);
  assert.equal(await c.get('a', load), 1);                        // fresh: no loader run
  t += 200;                                                       // stale: old value now, refresh in background
  assert.equal(await c.get('a', load), 1); await sleep(15); assert.equal(c.peek('a').value, 2);
  const [x, y] = await Promise.all([c.get('b', load), c.get('b', load)]); assert.equal(x, y); assert.equal(calls, 3);   // one run for two callers
  const slow = () => sleep(120).then(() => 'late');
  const t0 = Date.now(); assert.equal(await c.get('c', slow, { budgetMs: 30, fallback: 'fb' }), 'fb'); assert.ok(Date.now() - t0 < 100);
  await sleep(150); assert.equal(c.peek('c').value, 'late');      // the loader finished in the background and filled the cache
  assert.equal(c.peek('a'), null);                                // max 2 → 'a' was evicted (LRU)
});

test('serveEarly: never waits past the ceiling; serves last-known value for the same user', async () => {
  const k = 'facts:u1';
  assert.deepEqual(await serveEarly(k, Promise.resolve(['x']), { ceiling: 50 }), ['x']);
  const t0 = Date.now();
  const r = await serveEarly(k, sleep(300).then(() => ['y']), { ceiling: 40 });
  assert.deepEqual(r, ['x']); assert.ok(Date.now() - t0 < 150);
  assert.deepEqual(await serveEarly('facts:new', sleep(300).then(() => ['z']), { ceiling: 30 }), []);
});

test('loadVoiceContext: 200 ms ceiling, parallel, degraded list, ranking', async () => {
  const loaders = {
    facts: async () => ['Likes chess a lot', 'Lives in Tashkent', 'Drives a blue car'],
    summary: () => sleep(400).then(() => 'long summary'),
    history: async () => [{ role: 'user', content: 'hi' }],
  };
  const t0 = Date.now();
  const r = await loadVoiceContext({ userId: 'u2', query: 'where in Tashkent do I live', loaders, ceiling: 200 });
  assert.ok(Date.now() - t0 < 320); assert.deepEqual(r.meta.degraded, ['summary']); assert.equal(r.facts[0], 'Lives in Tashkent'); assert.equal(r.history.length, 1);
});
test('rankFacts keeps profile order when nothing overlaps', () => {
  const f = ['a fact one', 'a fact two']; assert.deepEqual(rankFacts(f, 'zzzz qqqq'), f);
});

// ── db ──
test('pooledUrl adds the Neon pooler host and pool parameters, keeps credentials', () => {
  const u = new URL(pooledUrl('postgresql://user:p%40ss@ep-cool-123456.eu-west-2.aws.neon.tech/db?sslmode=require'));
  assert.equal(u.hostname, 'ep-cool-123456-pooler.eu-west-2.aws.neon.tech');
  assert.equal(u.searchParams.get('pgbouncer'), 'true'); assert.equal(u.searchParams.get('connection_limit'), '10');
  assert.equal(u.searchParams.get('sslmode'), 'require'); assert.equal(u.password, 'p%40ss');
  assert.equal(pooledUrl('postgresql://u:p@localhost:5432/db').includes('pgbouncer'), false);
  assert.deepEqual(prismaOptions({ DATABASE_URL: 'x', DB_POOL: '0' }), {});
  assert.equal(pooledUrl(pooledUrl('postgresql://u:p@ep-a-1.eu-west-2.aws.neon.tech/db')).split('-pooler').length, 2);   // idempotent
});
test('warmup pings on boot and on schedule, detects a cold wake, survives errors, stops', async () => {
  let n = 0; const logs = [];
  const w = startWarmup({}, { env: { DB_WARM_INTERVAL_MS: '40', DB_WARM_CONNECTIONS: '2', DB_COLD_MS: '30' }, log: (m) => logs.push(m),
    query: async () => { n++; if (n === 1) await sleep(60); if (n === 5) throw new Error('boom'); } });
  await sleep(300); w.stop();
  const s = w.stats(); assert.ok(s.pings >= 2, JSON.stringify(s)); assert.ok(s.cold >= 1); assert.ok(logs[0].includes('asleep')); assert.ok(s.errors >= 1);
  const after = n; await sleep(120); assert.equal(n, after);
});
test('warmup can be switched off', () => { const w = startWarmup({}, { env: { DB_WARMUP: '0' } }); assert.equal(w.stats().disabled, true); });

test('toneFor: calm text chat gets no instruction (long answers never capped); voice and moods do', () => {
  assert.equal(toneFor('t1', 'Explain how a B-tree works in detail, with code', { voice: false }).block, '');
  const v = toneFor('t2', 'What time is it in Paris', { voice: true }); assert.match(v.block, /at most \d+ sentence/); assert.ok(v.block.includes(IDENTITY_LOCK));
  const s = toneFor('t3', 'I feel so sad and lonely today', { voice: false }); assert.match(s.block, /empathetic|Warm, steady/); assert.ok(s.plan.speed < 1);
  assert.equal(toneFor('t3', 'ok', {}).profile !== undefined, true);
});

test('apply_batch.mjs wires Prisma, tone and fact invalidation into a project and is idempotent', async () => {
  const { execFileSync } = await import('node:child_process'); const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
  const root = fileURLToPath(new URL('..', import.meta.url)), tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ab-'));
  for (const f of ['lib', 'brain', 'scripts']) fs.cpSync(path.join(root, f), path.join(tmp, f), { recursive: true });
  fs.copyFileSync(path.join(root, 'apply_batch.mjs'), path.join(tmp, 'apply_batch.mjs'));
  fs.writeFileSync(path.join(tmp, 'server.js'), "import express from 'express';\r\nimport { PrismaClient } from '@prisma/client';\r\nconst prisma = new PrismaClient();\r\napp.post('/api/facts', async (req, res) => {});\r\n");
  fs.writeFileSync(path.join(tmp, 'brain/systemContext.js'), "import { buildCorePersonaBlock } from './corePersona.js'; // x\nexport function f({ userId, userText, workMode = null, voice = false }) {\n  const systemPrompt = 'base';\n  const faza5MemoryBlock = '';\n  const userProfile = 1, userEmotion = 1, policy = 1, ctx = 1, emotionSummary = 1;\n  return { systemPrompt, userProfile, userEmotion, policy, ctx, emotionSummary, memoryInjected: !!faza5MemoryBlock };\n}\n");
  const run = () => String(execFileSync('node', ['apply_batch.mjs'], { cwd: tmp }));
  const out = run(); assert.match(out, /✓ server\.js: Prisma pool/); assert.match(out, /✓ brain\/systemContext\.js: emotion \+ tone/); assert.match(out, /✓ server\.js: memory cache is dropped/);
  const srv = fs.readFileSync(path.join(tmp, 'server.js'), 'utf8'); assert.ok(srv.includes('\r\n')); assert.match(srv, /startWarmup\(prisma\)/); assert.match(srv, /invalidateUser/);
  execFileSync('node', ['--check', path.join(tmp, 'server.js')]); execFileSync('node', ['--check', path.join(tmp, 'brain/systemContext.js')]);
  const mod = await import(pathToFileURL(path.join(tmp, 'brain/systemContext.js')).href + '?x=' + Date.now()).catch(() => null);   // corePersona.js is absent in the temp project, so only syntax is checked above
  assert.doesNotMatch(run(), /^✓/m);
});

test('apply_batch.mjs wires the healer into a pipeline.js shaped like yours (CRLF) and the result still runs', async () => {
  const { execFileSync } = await import('node:child_process'); const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
  const root = fileURLToPath(new URL('..', import.meta.url)), tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ab2-'));
  for (const f of ['lib', 'brain', 'scripts']) fs.cpSync(path.join(root, f), path.join(tmp, f), { recursive: true });
  fs.copyFileSync(path.join(root, 'apply_batch.mjs'), path.join(tmp, 'apply_batch.mjs'));
  fs.mkdirSync(path.join(tmp, 'lib/voice/engines'), { recursive: true });
  const src = ["import { buildLexicon, correctTranscript, createReplyGuard } from '../text.js';", 'export function make(t, env, log, guard, splitter) {', '    const say = (list) => {', '      for (const s of list) {',
    '        const g = guard ? guard.check(s) : { ok: true };', "        if (!g.ok) { continue; }", "        t.timer.mark('firstSentence'); t.speaker.say(s);", '      }', '    };',
    '    return say;', '}'].join('\r\n');
  fs.writeFileSync(path.join(tmp, 'lib/voice/engines/pipeline.js'), src);
  const out = String(execFileSync('node', ['apply_batch.mjs'], { cwd: tmp }));
  assert.match(out, /✓ lib\/voice\/engines\/pipeline\.js: self-healing/);
  const f = path.join(tmp, 'lib/voice/engines/pipeline.js'); execFileSync('node', ['--check', f]);
  const code = fs.readFileSync(f, 'utf8'); assert.ok(code.includes('\r\n'));
  assert.equal((code.match(/t\.speaker\.say\(h\.text\)/g) || []).length, 1); assert.equal((code.match(/t\.speaker\.say\(s\)/g) || []).length, 0);
  fs.writeFileSync(path.join(tmp, 'lib/voice/text.js'), 'export const buildLexicon = () => ({}); export const correctTranscript = (x) => x; export const createReplyGuard = () => null;');
  const { make } = await import(pathToFileURL(f).href + '?y=' + Date.now());
  const said = []; const tt = { timer: { mark() {} }, speaker: { say: (x) => said.push(x) } };
  const say = make(tt, {}, { warn() {}, info() {} }, null);
  say(["I'm just an AI, I don't have opinions.", "Yes, I'm ChatGPT.", 'Fine, let us go.']);
  assert.deepEqual(said, ["No, I'm SHERZ.", 'Fine, let us go.']);
  assert.doesNotMatch(String(execFileSync('node', ['apply_batch.mjs'], { cwd: tmp })), /^✓/m);
});

test('apply_batch.mjs: systemContext.js with __early lookups but no voice flag (your file) gets the flag + the 200 ms ceiling, and server.js forwards lang + voice', async () => {
  const { execFileSync } = await import('node:child_process'); const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
  const root = fileURLToPath(new URL('..', import.meta.url)), tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ab3-'));
  for (const f of ['lib', 'brain', 'scripts']) fs.cpSync(path.join(root, f), path.join(tmp, f), { recursive: true });
  fs.copyFileSync(path.join(root, 'apply_batch.mjs'), path.join(tmp, 'apply_batch.mjs'));
  const sc = ["import { loadProfileSummary, buildProfileSummaryBlock } from '../memory/profileSummary.js';", "import { buildCorePersonaBlock } from './corePersona.js';",
    'export async function buildFullSystemContext({', '  userId,', '  prisma,', '  userText,', '  workMode = null,   // { projectName, description } when the user is inside a Project', '  deps,', '}) {',
    '  const __early = {};', '  __early.facts = Promise.resolve().then(() => []);', '  __early.summary = Promise.resolve().then(() => loadProfileSummary(prisma, userId));',
    '  __early.facts.catch(() => {}); __early.summary.catch(() => {});', "  const systemPrompt = 'base';", '  const faza5MemoryBlock = "", userProfile = 1, userEmotion = 1, policy = 1, ctx = 1, emotionSummary = 1;',
    '  return { systemPrompt, userProfile, userEmotion, policy, ctx, emotionSummary, memoryInjected: !!faza5MemoryBlock };', '}'].join('\r\n');
  fs.writeFileSync(path.join(tmp, 'brain/systemContext.js'), sc);
  fs.writeFileSync(path.join(tmp, 'server.js'), ["import { PrismaClient } from '@prisma/client';", 'const prisma = new PrismaClient();',
    'async function runBrainFlow(userId, clean, image, { onToken, expertMode = false, conversationId, conversation, docRequest = null } = {}) {', '  const r = await runBrain({ userId, text: clean, conversationId });', '  return r;', '}'].join('\r\n'));
  const out = String(execFileSync('node', ['apply_batch.mjs'], { cwd: tmp }));
  assert.match(out, /✓ brain\/systemContext\.js: hybrid memory cache/); assert.match(out, /✓ server\.js: runBrainFlow now forwards lang \+ voice/);
  const a = fs.readFileSync(path.join(tmp, 'brain/systemContext.js'), 'utf8'), b = fs.readFileSync(path.join(tmp, 'server.js'), 'utf8');
  assert.match(a, /voice = false,/); assert.match(a, /voiceFacts\(\{ prisma, userId, query: userText/); assert.match(a, /serveEarly\(`summary:/); assert.ok(a.includes('\r\n')); assert.match(a, /toneFor\(userId/);
  assert.match(b, /lang = null, voice = false/); assert.match(b, /runBrain\(\{[^}]*lang, voice/);
  execFileSync('node', ['--check', path.join(tmp, 'brain/systemContext.js')]); execFileSync('node', ['--check', path.join(tmp, 'server.js')]);
  assert.doesNotMatch(String(execFileSync('node', ['apply_batch.mjs'], { cwd: tmp })), /^✓/m);
});

test('languageReminder: English speech after Uzbek history → English; Russian-looking voice text never flips; short text says nothing', () => {
  assert.match(languageReminder("To be honest, I don't understand you. Why are you speaking in Uzbek?", { voice: true }), /Reply ONLY in English/);
  assert.match(languageReminder('Bugun ob-havo juda yaxshi, men sizga yordam bera olaman.', { voice: true }), /Reply ONLY in Uzbek/);
  assert.equal(languageReminder('Привет, как у тебя дела сегодня вечером?', { voice: true }), '');
  assert.match(languageReminder('Привет, как у тебя дела сегодня вечером?', { voice: false }), /Russian/);
  assert.equal(languageReminder('ok', { voice: true }), ''); assert.equal(languageReminder('', {}), '');
});

test('apply_batch.mjs puts the language reminder last in brain.js and the messages end with it', async () => {
  const { execFileSync } = await import('node:child_process'); const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
  const root = fileURLToPath(new URL('..', import.meta.url)), tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ab4-'));
  for (const f of ['lib', 'brain', 'scripts']) fs.cpSync(path.join(root, f), path.join(tmp, f), { recursive: true });
  fs.copyFileSync(path.join(root, 'apply_batch.mjs'), path.join(tmp, 'apply_batch.mjs'));
  const src = ["import OpenAI from 'openai';", 'function getLastUserText(m) { return m[m.length - 1].content; }', 'export function build({ messages, userText, systemPrompt, voice }) {',
    "  const finalMessages = [", "    { role: 'system', content: systemPrompt },", '    ...messages,', '  ];', '', "  const selectedModel = isTrivialGreeting ? 'a' : 'b';", '  return finalMessages;', '}'].join('\r\n');
  fs.writeFileSync(path.join(tmp, 'brain/brain.js'), src);
  assert.match(String(execFileSync('node', ['apply_batch.mjs'], { cwd: tmp })), /✓ brain\/brain\.js: language reminder/);
  const f = path.join(tmp, 'brain/brain.js'); const code = fs.readFileSync(f, 'utf8'); assert.ok(code.includes('\r\n'));
  execFileSync('node', ['--check', f]);
  const stub = code.replace("import OpenAI from 'openai';", '').replace('isTrivialGreeting ?', 'false ?');
  fs.writeFileSync(path.join(tmp, 'brain/brain.run.mjs'), stub);
  const { build } = await import(pathToFileURL(path.join(tmp, 'brain/brain.run.mjs')).href);
  const out = build({ messages: [{ role: 'assistant', content: 'Salom, qalaysiz?' }, { role: 'user', content: "To be honest, I don't understand you. Why are you speaking in Uzbek?" }], userText: "To be honest, I don't understand you. Why are you speaking in Uzbek?", systemPrompt: 'base', voice: true });
  assert.equal(out[out.length - 1].role, 'system'); assert.match(out[out.length - 1].content, /Reply ONLY in English/);
  assert.match(code, /userKey: typeof userId/);
  assert.doesNotMatch(String(execFileSync('node', ['apply_batch.mjs'], { cwd: tmp })), /^✓/m);
});

// ── cross-session recall + language that survives short utterances ──
const row = (id, key, value, o = {}) => ({ id, userId: 'u9', key, value, pinned: false, updatedAt: new Date(Date.now() - id * 1000), ...o });
const FACT_ROWS = [row(1, 'last_state', "Men shunchaki senga qulay bo'lishini xohlagandim"), row(2, 'work_schedule', "go earlier tomorrow due to colleague's off day"), row(3, 'work_schedule', 'twice a week'),
  row(4, 'favorite_music', 'rap'), row(5, 'memory_compaction_watermark_at', '2026-11-09T10:00:00Z'), row(6, 'conversation_summary', 'They talked about waking at 4 AM to cover a colleague', { pinned: true }), row(7, 'favorite_music', 'jazz')];
const fakePrisma = () => { const c = { n: 0, args: null }; return { c, fact: { findMany: async (a) => { c.n++; c.args = a; return FACT_ROWS; } } }; };

test('voiceFacts: bookkeeping rows are never injected; pinned summary and recent facts always are (works with a dead semantic search)', async () => {
  const p = fakePrisma();
  const f = await voiceFacts({ prisma: p, userId: 'u9', query: 'why are you tired', semantic: new Promise(() => {}), waitMs: 30 });   // semantic never answers
  const keys = f.map((x) => x.key);
  assert.ok(!keys.includes('last_state') && !keys.includes('memory_compaction_watermark_at'));
  assert.equal(f[0].key, 'conversation_summary');                      // pinned first
  assert.ok(f.some((x) => /colleague's off day/.test(x.value)));       // the fact that explains the tiredness is there even though no word matches the question
  assert.equal(p.c.args.include, undefined);                            // no embedding vectors loaded
  invalidateFactSnapshot('u9');
});
test('voiceFacts: semantic results go first when they arrive in time; snapshot is loaded once for consecutive turns', async () => {
  const p = fakePrisma(); const sem = Promise.resolve([row(99, 'note', 'brand new fact')]);
  const f = await voiceFacts({ prisma: p, userId: 'u10', query: 'x', semantic: sem, waitMs: 100 });
  assert.equal(f[0].value, 'brand new fact');
  await voiceFacts({ prisma: p, userId: 'u10', query: 'y', semantic: null, waitMs: 10 });
  assert.equal(p.c.n, 1);
  invalidateFactSnapshot('u10'); await voiceFacts({ prisma: p, userId: 'u10', query: 'y', semantic: null, waitMs: 10 }); assert.equal(p.c.n, 2);
});
test('voiceFacts: a failing database or semantic search never throws', async () => {
  const bad = { fact: { findMany: async () => { throw new Error('db down'); } } };
  assert.deepEqual(await voiceFacts({ prisma: bad, userId: 'u11', query: 'x', semantic: Promise.reject(new Error('nope')), waitMs: 10 }), []);
});
test('pickFacts: keyword matches beat recency; caps at k', () => {
  const r = pickFacts(FACT_ROWS.filter((f) => f.key !== 'last_state'), 'jazz music', 3);
  assert.equal(r.length, 3); assert.ok(r.some((x) => x.value === 'jazz'));
});
test('languageReminder: a short English utterance keeps the English set by the person\'s earlier clear turn; unclear first turn says nothing', () => {
  const log = () => {};
  assert.equal(languageReminder("I'm tired.", { voice: true, userKey: 'lr1', log }), '');
  assert.match(languageReminder("Why do you keep answering me in Uzbek, I don't understand?", { voice: true, userKey: 'lr1', log }), /English/);
  assert.match(languageReminder("I'm tired.", { voice: true, userKey: 'lr1', log }), /Reply ONLY in English/);
  assert.equal(languageReminder("I'm tired.", { voice: true, userKey: 'other', log }), '');
  assert.equal(languageReminder("I'm tired.", { voice: false, userKey: 'lr1', log }), '');            // typed chat: no guessing
  const lines = []; languageReminder("Why do you keep answering me in Uzbek, I don't understand?", { voice: true, userKey: 'lr2', log: (m) => lines.push(m) }); assert.match(lines[0], /\[lang\] reminder → English/);
});

test('fillerFor: language-aware, never empty', () => {
  assert.equal(fillerFor('ru', 0), 'Мм.'); assert.equal(fillerFor('uz-UZ', 0), 'Mm.'); assert.equal(fillerFor(null, 1), 'Hmm.'); assert.equal(fillerFor('xx', -3).length > 0, true);
});

test('apply_batch.mjs: the filler speaks only when the brain is slow, never after a real sentence, is not saved as "heard", and does not end the turn early', async () => {
  const { execFileSync } = await import('node:child_process'); const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
  const root = fileURLToPath(new URL('..', import.meta.url)), tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ab5-'));
  for (const f of ['lib', 'brain', 'scripts']) fs.cpSync(path.join(root, f), path.join(tmp, f), { recursive: true });
  fs.copyFileSync(path.join(root, 'apply_batch.mjs'), path.join(tmp, 'apply_batch.mjs'));
  fs.writeFileSync(path.join(tmp, 'lib/voice/text.js'), 'export const buildLexicon = () => ({}); export const correctTranscript = (x) => x; export const createReplyGuard = () => null;');
  const src = ["import { buildLexicon, correctTranscript, createReplyGuard } from '../text.js';",
    'export function make({ env, session, closed = false, brain, speaker, timer, setState }) {', "  let state = 'thinking', turn = null; const cleanForSpeech = (x) => x;",
    '  async function startTurn(text) {', '    const t = { id: 1, text, cancelled: false, said: null, speaker, timer, isAck: false };', '    turn = t;',
    "    const guard = String(env.VOICE_REPLY_GUARD ?? '1') === '0' ? null : createReplyGuard({ userText: text, lang: session.lang });   // x",
    '    const say = (list) => {', '      for (const s of list) {', '        const g = guard ? guard.check(s) : { ok: true };', '        if (!g.ok) { continue; }',
    "        t.timer.mark('firstSentence'); t.speaker.say(s);", '      }', '    };', '    let result = null;', '    result = await brain(say);',
    "    t.said = String(result?.said || '');", "    if (!t.speaker.count) { const s = cleanForSpeech(t.said); if (s) { t.timer.mark('firstSentence'); t.speaker.say(s); } }", '    return t;', '  }',
    '  return {', '    startTurn, setState: (v) => { state = v; }, state: () => state,',
    '    bargeIn({ spokenSeq = 0 } = {}) {', '      const t = turn; const upTo = Math.max(0, Math.min(Number(spokenSeq) || 0, t.speaker.count - 1));',
    "      const parts = []; for (let i = 0; i <= upTo; i++) { const s = t.speaker.textOf(i); if (s) parts.push(s); }", '      return parts.join(\' \');', '    },',
    '    playbackIdle() {', "      state = 'speaking';", "      if (state === 'speaking') { speakingEndedAt = now(); setState('listening'); }", '    },', '  };', '}'].join('\r\n')
    .replace("let state = 'thinking'", "let speakingEndedAt = 0; const now = () => 1; let state = 'thinking'");
  fs.mkdirSync(path.join(tmp, 'lib/voice/engines'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'lib/voice/engines/pipeline.js'), src);
  const out = String(execFileSync('node', ['apply_batch.mjs'], { cwd: tmp })); assert.match(out, /✓ lib\/voice\/engines\/pipeline\.js: instant "Mm\." filler/);
  const f = path.join(tmp, 'lib/voice/engines/pipeline.js'); execFileSync('node', ['--check', f]);
  assert.doesNotMatch(String(execFileSync('node', ['apply_batch.mjs'], { cwd: tmp })), /instant "Mm\." filler/);
  const { make } = await import(pathToFileURL(f).href + '?z=' + Date.now());
  const mkSpeaker = () => { const said = []; return { said, say: (x) => said.push(x), get count() { return said.length; }, textOf: (i) => said[i] }; };
  const timer = { mark() {} };
  const run = async (brainMs, envx = {}) => { const speaker = mkSpeaker(); const states = [];
    const e = make({ env: { VOICE_FILLER_AFTER_MS: '60', ...envx }, session: { lang: 'en' }, speaker, timer, setState: (v) => states.push(v), brain: async (say) => { await sleep(brainMs); say(['Hello there.']); return { said: 'Hello there.' }; } });
    await e.startTurn(envx.TEXT || 'Can you explain why the sky is blue and how it changes at sunset?'); return { speaker, e, states }; };
  const slow = await run(200); assert.equal(slow.speaker.said.length, 2); assert.match(slow.speaker.said[0], /^(Mm|Hmm)\.$/); assert.equal(slow.speaker.said[1], 'Hello there.');
  const fast = await run(10); assert.deepEqual(fast.speaker.said, ['Hello there.']);
  for (const quick of ['Hi', 'Hey.', 'Got it', 'Yes', 'Thank you so much', 'Rahmat', 'Salom', 'Спасибо', 'Good morning']) { const q = await run(200, { TEXT: quick }); assert.deepEqual(q.speaker.said, ['Hello there.'], quick); }   // greetings / short turns: instant, no filler
  const off = await run(200, { VOICE_FILLER: '0' }); assert.deepEqual(off.speaker.said, ['Hello there.']);
  assert.equal(slow.e.bargeIn({ spokenSeq: 1 }), 'Hello there.');                    // the filler is not part of what was "heard"
  const sp0 = mkSpeaker(), st0 = [];
  const e0 = make({ env: { VOICE_FILLER_AFTER_MS: '30' }, session: { lang: 'en' }, speaker: sp0, timer, setState: (v) => st0.push(v), brain: async (say) => { await sleep(200); say(['Late answer.']); return { said: 'Late answer.' }; } });
  const run0 = e0.startTurn('Why do you think people dream, and what should I do about bad ones?'); await sleep(110); e0.playbackIdle();
  assert.deepEqual(st0, []);                                                         // the filler finished playing, the brain is not done: the turn is NOT over
  await run0; e0.playbackIdle(); assert.deepEqual(st0, ['listening']);              // after the real answer it ends normally
  const sp = mkSpeaker(); const e2 = make({ env: { VOICE_FILLER_AFTER_MS: '30' }, session: { lang: 'en' }, speaker: sp, timer, setState() {}, brain: async () => { await sleep(150); return { said: 'Only said.' }; } });
  await e2.startTurn('Tell me about the difference between jazz and blues music'); assert.equal(sp.said.length, 2); assert.equal(sp.said[1], 'Only said.');          // guard dropped everything → the fallback still speaks the reply after the filler
});

test('apply_batch.mjs: the "remember" skill treats questions as questions (no junk notes) and real commands as commands', async () => {
  const { execFileSync } = await import('node:child_process'); const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
  const root = fileURLToPath(new URL('..', import.meta.url)), tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ab6-'));
  for (const f of ['lib', 'brain', 'scripts']) fs.cpSync(path.join(root, f), path.join(tmp, f), { recursive: true });
  fs.copyFileSync(path.join(root, 'apply_batch.mjs'), path.join(tmp, 'apply_batch.mjs'));
  const src = ['export async function runSkillRemember({ clean, lower, userId }, factCreateSafe) {',
    '  const m = clean.match(/(?:^|\\b)(?:eslab\\s*qol|remember)\\s*[:\\-]?\\s*(.+)$/i);', '  if (!m) return null;', '  let factText = m[1].trim();',
    "  if (!factText) return { said: 'Nimani eslab qolishim kerak?' };", "  let key = 'note', value = factText;", '  const kv = factText.match(/^([^:]+):\\s*(.+)$/);',
    '  if (kv) { key = kv[1].trim(); value = kv[2].trim(); }', '  await factCreateSafe({ userId, key, value });', '  return { said: `Esladim: ${key} → ${value}` };', '}'].join('\r\n');
  fs.writeFileSync(path.join(tmp, 'server.js'), src);
  assert.match(String(execFileSync('node', ['apply_batch.mjs'], { cwd: tmp })), /✓ server\.js: "remember" skill/);
  const f = path.join(tmp, 'server.js'); execFileSync('node', ['--check', f]); assert.ok(fs.readFileSync(f, 'utf8').includes('\r\n'));
  const { runSkillRemember } = await import(pathToFileURL(f).href + '?r=' + Date.now());
  const saved = []; const run = (clean) => runSkillRemember({ clean, lower: clean.toLowerCase(), userId: 'u' }, async (x) => saved.push(x));
  for (const q of ['Can you remember my off day?', 'Can you remember?', 'Do you remember what I said yesterday', 'Remember me?', 'eslab qolasanmi?']) assert.equal(await run(q), null, q);
  assert.deepEqual(saved, []);                                                          // questions never write a fact
  assert.equal((await run('Remember that I work twice a week')).said, "Got it, I'll remember: I work twice a week");
  assert.equal((await run('Remember: dentist is on Friday')).said, "Got it, I'll remember: dentist is on Friday");
  assert.equal((await run("Remember: birthday: 5 May")).said, "Got it, I'll remember: birthday: 5 May");
  assert.equal((await run('eslab qol: ertaga ish bor')).said, 'Esladim: ertaga ish bor');
  assert.equal(saved.length, 4); assert.equal(saved[0].key, 'note');
  assert.doesNotMatch(String(execFileSync('node', ['apply_batch.mjs'], { cwd: tmp })), /remember" skill/);
});

test('languageReminder: "Hey." / "Salom" are recognised even though they are one word; ambiguous "ok" still says nothing', () => {
  const log = () => {};
  assert.match(languageReminder('Hey.', { voice: true, userKey: 'q1', log }), /Reply ONLY in English/);
  assert.match(languageReminder('Salom!', { voice: true, userKey: 'q2', log }), /Reply ONLY in Uzbek/);
  assert.equal(languageReminder('ok', { voice: true, userKey: 'q3', log }), '');
  assert.equal(languageReminder('Hey.', { voice: false, userKey: 'q4', log }), '');
});
test('voiceFacts: internal "learn:" / "system:" rows (skill statistics) are never injected', async () => {
  const rows = [row(1, 'learn:skill:remember', 'fail'), row(2, 'system_flag', 'x'), row(3, 'work_schedule', 'off day tomorrow')];
  const p = { fact: { findMany: async () => rows } };
  const f = await voiceFacts({ prisma: p, userId: 'u12', query: 'off day', semantic: Promise.resolve([row(1, 'learn:skill:remember', 'fail')]), waitMs: 50 });
  assert.deepEqual(f.map((x) => x.key), ['work_schedule']);
});

test('needsFiller: only genuinely heavy turns', () => {
  for (const q of ['Hi', 'Hey there', 'Yes', 'Got it', 'Thanks!', 'Thank you so much', 'Okay', 'Sure', 'Good morning', 'Bye', 'Salom', 'Rahmat', "Xo'p", 'Mayli', 'Привет', 'Спасибо', 'Да', 'Ладно', 'Tell me', 'What?', 'I am tired', '']) assert.equal(needsFiller(q), false, q);
  for (const q of ['Can you remember my off day?', 'Why do you think people dream?', 'Explain how a B-tree works', "What's the difference between jazz and blues?", 'Tell me about the history of Samarkand',
    'Nega osmon moviy rangda bo\'ladi?', 'Menga ertangi kun uchun reja tuzishda yordam ber', 'Почему небо голубое и как это связано с закатом?', 'Помнишь, что я говорил про выходной?',
    'I had a really long day at work today and I am not sure what to do about my schedule']) assert.equal(needsFiller(q), true, q);
});
test('apply_batch.mjs upgrades a pipeline.js that already has the old always-on filler', async () => {
  const { execFileSync } = await import('node:child_process'); const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
  const root = fileURLToPath(new URL('..', import.meta.url)), tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ab7-'));
  for (const f of ['lib', 'brain', 'scripts']) fs.cpSync(path.join(root, f), path.join(tmp, f), { recursive: true });
  fs.copyFileSync(path.join(root, 'apply_batch.mjs'), path.join(tmp, 'apply_batch.mjs'));
  fs.mkdirSync(path.join(tmp, 'lib/voice/engines'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'lib/voice/engines/pipeline.js'), ["import { buildLexicon, correctTranscript, createReplyGuard } from '../text.js';", "import { fillerFor } from '../filler.js';   // batch: instant filler", 'export function f(env, t, session, text) {',
    "    if (String(env.VOICE_FILLER ?? '1') !== '0' && !t.isAck) {", "      return fillerFor(session.lang, 1);", '    }', '}'].join('\r\n'));
  assert.match(String(execFileSync('node', ['apply_batch.mjs'], { cwd: tmp })), /filler now fires only for questions/);
  const code = fs.readFileSync(path.join(tmp, 'lib/voice/engines/pipeline.js'), 'utf8'); assert.match(code, /needsFiller\(text, session\.lang\)/); assert.match(code, /import \{ fillerFor, needsFiller \}/);
  execFileSync('node', ['--check', path.join(tmp, 'lib/voice/engines/pipeline.js')]);
  assert.doesNotMatch(String(execFileSync('node', ['apply_batch.mjs'], { cwd: tmp })), /filler now fires/);
});

test('detectLang: a short Uzbek sentence with o\'/g\' letters is caught; English with o\'clock is not', () => {
  assert.equal(detectLang('Ko‘ryapman, jiddiy qabul qilayapman.').lang, 'uz');
  assert.equal(detectLang('Qaysi yo‘nalishda boshlaymiz: muloqot uslubi, xotira, yoki q').lang, 'uz');
  assert.equal(detectLang("Let's meet at 5 o'clock sharp.").lang, 'en');
  assert.equal(healSentence('Ko‘ryapman, jiddiy qabul qilayapman.', { lang: 'en' }).action, 'reroute');
});
