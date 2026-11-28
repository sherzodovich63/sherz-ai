// lib/memory/hybridCache.js — in-memory LRU + async database hydrate.
//   fresh hit  → returned at once, nothing waits for the database
//   stale hit  → returned at once, refreshed in the background (stale-while-revalidate)
//   miss       → the loader runs; with a budget the caller stops waiting after `budgetMs` and gets the fallback, while the loader keeps going and fills the cache for the next turn
// Concurrent callers for one key share one loader run (single-flight).
const TIMEOUT = Symbol('timeout');

export function createHybridCache({ max = 1000, ttlMs = 60_000, staleMs = 30 * 60_000, now = Date.now } = {}) {
  const m = new Map();           // key → { v, at }   (Map order = recency)
  const flying = new Map();
  const st = { hit: 0, stale: 0, miss: 0, timeout: 0, error: 0, evict: 0 };

  function peek(key) {
    const e = m.get(key);
    if (!e) return null;
    const age = now() - e.at;
    if (age > staleMs) { m.delete(key); return null; }
    m.delete(key); m.set(key, e);
    return { value: e.v, age, fresh: age <= ttlMs };
  }
  function set(key, v) {
    m.delete(key); m.set(key, { v, at: now() });
    while (m.size > max) { m.delete(m.keys().next().value); st.evict++; }
    return v;
  }
  function hydrate(key, loader) {
    if (flying.has(key)) return flying.get(key);
    const p = Promise.resolve().then(loader).then((v) => set(key, v)).finally(() => flying.delete(key));
    p.catch(() => {});
    flying.set(key, p);
    return p;
  }
  const fb = (f) => (typeof f === 'function' ? f() : f);

  async function get(key, loader, { budgetMs = 0, fallback } = {}) {
    const hit = peek(key);
    if (hit?.fresh) { st.hit++; return hit.value; }
    if (hit) { st.stale++; hydrate(key, loader); return hit.value; }
    st.miss++;
    const p = hydrate(key, loader);
    let timer;
    try {
      if (!(budgetMs > 0)) return await p;
      const r = await Promise.race([p, new Promise((res) => { timer = setTimeout(() => res(TIMEOUT), budgetMs); })]);
      if (r === TIMEOUT) { st.timeout++; return fb(fallback); }
      return r;
    } catch (e) {
      st.error++;
      if (fallback !== undefined) return fb(fallback);
      throw e;
    } finally { clearTimeout(timer); }
  }

  return {
    get, peek, set,
    invalidate(prefix) { for (const k of [...m.keys()]) if (k.startsWith(prefix)) m.delete(k); },
    clear() { m.clear(); },
    size: () => m.size,
    stats: () => ({ ...st, size: m.size }),
  };
}
