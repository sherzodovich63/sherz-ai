// lib/memory/voiceFacts.js — facts for a SPOKEN turn without waiting for the slow semantic search.
// Why: getRelevantFacts() loads up to 80 facts WITH their embedding vectors (~0.5 MB over the network) and makes an OpenAI embedding call — well over 200 ms from Tashkent.
// A 200 ms ceiling on that search simply dropped the facts, so SHERZ "forgot" things it had saved (e.g. why you were tired).
// Now: a small per-person snapshot (plain facts, no vectors, held in memory, refreshed in the background) is the base. The semantic search is used when it answers in
// time (it also sees brand-new facts), and its results go first. Pinned facts (conversation summaries) and the most recent facts are always included, so recall works across sessions.
import { createHybridCache } from './hybridCache.js';

const cache = createHybridCache({ max: 500, ttlMs: 15_000, staleMs: 6 * 3600_000 });   // fresh 15 s, then stale-while-revalidate: a new fact shows up within a turn or two
const NOISE = new Set(['last_state', 'memory_compaction_watermark_at']);              // bookkeeping rows, not things the person said
const isNoise = (k) => NOISE.has(k) || /^(?:learn|system|internal)[:_]/i.test(String(k || ''));   // e.g. "learn:skill:remember" — internal skill statistics

const tok = (s) => String(s || '').toLowerCase().replace(/[’ʻ‘`]/g, "'").match(/[\p{L}\p{N}']{3,}/gu) || [];
const text = (f) => `${f?.key || ''} ${f?.value ?? f?.text ?? ''}`;
const idOf = (f) => f?.id || `${f?.key}|${f?.value ?? f?.text}`;
const sleep = (ms) => { let t; const p = new Promise((r) => { t = setTimeout(() => r(null), ms); }); p.cancel = () => clearTimeout(t); return p; };

export function loadFactSnapshot(prisma, userId) {
  return cache.get(`snap:${userId}`, async () => {
    const rows = await prisma.fact.findMany({ where: { userId }, orderBy: { updatedAt: 'desc' }, take: 80 });   // no `include: { embedding }` → small
    return (rows || []).filter((f) => !isNoise(f.key));
  });
}
export function invalidateFactSnapshot(userId) { cache.invalidate(`snap:${userId}`); }

// pinned first (summaries), then the best keyword matches, then the most recent — dedupe, cap k
export function pickFacts(snapshot, query, k = 8) {
  const out = [], seen = new Set();
  const add = (f) => { const id = idOf(f); if (!seen.has(id) && out.length < k) { seen.add(id); out.push(f); } };
  (snapshot || []).filter((f) => f.pinned).slice(0, 3).forEach(add);
  const q = new Set(tok(query));
  if (q.size) {
    (snapshot || [])
      .map((f, i) => ({ f, i, s: tok(text(f)).reduce((n, w) => n + (q.has(w) ? 1 : 0), 0) }))
      .filter((x) => x.s > 0).sort((a, b) => b.s - a.s || a.i - b.i).slice(0, 4).forEach((x) => add(x.f));
  }
  (snapshot || []).forEach(add);
  return out;
}

export async function voiceFacts({ prisma, userId, query = '', semantic = null, waitMs = Number(process.env.VOICE_FACTS_SEMANTIC_MS ?? 400), snapMs = 900, k = 8 }) {
  const snapP = Promise.resolve().then(() => loadFactSnapshot(prisma, userId)).catch(() => []);
  const semP = Promise.resolve(semantic).catch(() => []);
  const w = sleep(waitMs), s = sleep(snapMs);
  const [sem, snap] = await Promise.all([
    Promise.race([semP, w.then(() => null)]).finally(() => w.cancel()),
    Promise.race([snapP, s.then(() => [])]).finally(() => s.cancel()),
  ]);
  const out = [], seen = new Set();
  const add = (f) => { const id = idOf(f); if (!seen.has(id) && !isNoise(f?.key) && out.length < k) { seen.add(id); out.push(f); } };
  (Array.isArray(sem) ? sem : []).slice(0, 4).forEach(add);
  pickFacts(snap, query, k).forEach(add);
  return out;
}
