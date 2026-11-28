// lib/memory/voiceContext.js — facts / profile summary / history for a SPOKEN turn, with a hard waiting ceiling (default 200 ms).
// Two ways in:
//   serveEarly(key, promise, opts)  — wraps a lookup that is ALREADY running (what brain/systemContext.js does today): no change to its loaders needed.
//   loadVoiceContext({...})         — the full version: you give loaders, it runs them through the cache in parallel under one ceiling and ranks facts for this question.
// Nothing here ever throws into the voice path: a slow or failing database costs the reply some memory, never time.
import { createHybridCache } from './hybridCache.js';
import { invalidateFactSnapshot } from './voiceFacts.js';

export const shared = createHybridCache({ max: 2000, ttlMs: 60_000, staleMs: 30 * 60_000 });
const lastByGroup = new Map();    // "facts:<user>" → last good value (any question) — the relevance-preserving fallback

export function ceilingMs(env = process.env) {
  const n = Number(env.VOICE_MEMORY_CEILING_MS ?? env.VOICE_MEMORY_BUDGET_MS ?? 200);
  return n > 0 ? n : 0;   // 0 = wait as long as it takes
}

export function serveEarly(key, promise, { ceiling = ceilingMs(), group = key, shortcut = false, fallback = [] } = {}) {
  const landed = Promise.resolve(promise).then((v) => { shared.set(key, v); lastByGroup.set(group, v); return v; });
  landed.catch(() => {});
  const hit = shortcut ? shared.peek(key) : null;
  if (hit?.fresh) return Promise.resolve(hit.value);          // the real lookup keeps running and refreshes the cache
  if (!(ceiling > 0)) return landed;
  let timer;
  const late = new Promise((res) => { timer = setTimeout(() => res(lastByGroup.has(group) ? lastByGroup.get(group) : fallback), ceiling); });
  return Promise.race([landed.catch(() => (lastByGroup.has(group) ? lastByGroup.get(group) : fallback)), late]).finally(() => clearTimeout(timer));
}

// ---- relevance ranking (no database, no model): word overlap with the question, small recency bonus ----
const tok = (s) => String(s || '').toLowerCase().replace(/[’ʻ‘`]/g, "'").match(/[\p{L}\p{N}']{3,}/gu) || [];
const factText = (f) => (typeof f === 'string' ? f : f && (f.text || f.fact || f.content || f.value || f.summary || f.memory)) || '';
export function rankFacts(facts, query, k = 12) {
  if (!Array.isArray(facts) || facts.length <= 1) return facts || [];
  const q = new Set(tok(query));
  if (!q.size) return facts.slice(0, k);
  const scored = facts.map((f, i) => {
    const words = tok(factText(f));
    let s = 0; for (const w of words) if (q.has(w)) s += 1;
    const t = f && (f.updatedAt || f.createdAt); const age = t ? (Date.now() - new Date(t).getTime()) / 86400000 : 999;
    return { f, i, s: s + (age < 7 ? 0.25 : 0) };
  });
  if (!scored.some((x) => x.s >= 1)) return facts.slice(0, k);    // nothing overlaps → keep the profile-level facts as they were
  return scored.sort((a, b) => b.s - a.s || a.i - b.i).slice(0, k).map((x) => x.f);
}

// ---- full version ----
// loaders: { facts(userId) → array, summary(userId) → string, history(userId, convId) → array }  (each optional)
export async function loadVoiceContext({ userId, query = '', convId = null, loaders = {}, ceiling = ceilingMs(), cache = shared, topK = 12 }) {
  const t0 = Date.now();
  const degraded = [];
  const part = (name, key, fn, fallback, opts = {}) => {
    if (!fn) return Promise.resolve(fallback);
    return cache.get(key, fn, { budgetMs: ceiling, fallback: () => { degraded.push(name); return lastByGroup.get(`${name}:${userId}`) ?? fallback; }, ...opts })
      .then((v) => { lastByGroup.set(`${name}:${userId}`, v); return v; });
  };
  const [facts, summary, history] = await Promise.all([
    part('facts', `facts:${userId}`, () => loaders.facts?.(userId), []),
    part('summary', `summary:${userId}`, () => loaders.summary?.(userId), ''),
    part('history', `history:${userId}:${convId || ''}`, () => loaders.history?.(userId, convId), []),
  ]);
  return { facts: rankFacts(facts, query, topK), summary, history, meta: { ms: Date.now() - t0, degraded, ceiling } };
}

// hydrate everything for a person BEFORE their first question (call when the voice socket opens)
export function prewarmUser(userId, loaders = {}, cache = shared) {
  const go = (k, fn) => fn && cache.get(k, () => fn(userId)).catch(() => {});
  return Promise.all([go(`facts:${userId}`, loaders.facts), go(`summary:${userId}`, loaders.summary)]);
}

// call after a fact is saved/edited/deleted so the next turn sees it
export function invalidateUser(userId, cache = shared) { invalidateFactSnapshot(userId); cache.invalidate(`facts:${userId}`); cache.invalidate(`summary:${userId}`); lastByGroup.delete(`facts:${userId}`); }
