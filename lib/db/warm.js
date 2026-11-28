// lib/db/warm.js — Neon connection pool settings + keep-warm engine.
// Neon suspends an idle compute after ~5 min; the next query then waits 2–3 s for it to wake. This keeps it awake while people are around
// and keeps a few pooled connections open, so a voice turn never pays for a cold start.
//
//   prismaOptions()        → options for `new PrismaClient(...)`: pooled (-pooler) host + connection_limit/pool_timeout, runtime only (migrations keep using the direct URL)
//   startWarmup(prisma)    → background "SELECT 1" every DB_WARM_INTERVAL_MS (default 4 min); detects a cold wake and re-pings; never throws, never keeps the process alive
//   warmNow()              → call when someone connects (voice socket / app open): pings at once if the last ping is older than 60 s
//
// .env:  DB_WARMUP=0 (off) · DB_WARM_INTERVAL_MS=240000 · DB_WARM_CONNECTIONS=2 · DB_COLD_MS=700
//        DB_POOL=0 (leave the URL as it is) · DB_POOL_LIMIT=10 · DB_POOL_TIMEOUT=10 · DATABASE_URL_POOLED (use this URL instead of deriving one)
//        DB_WARM_ACTIVE=7-24 (only ping between these local hours; saves Neon compute hours at night) · DB_WARM_TZ_OFFSET=5 (Tashkent)

export function pooledUrl(url, { connectionLimit = 10, poolTimeout = 10 } = {}) {
  if (!url) return url;
  let u;
  try { u = new URL(url); } catch { return url; }
  const parts = u.hostname.split('.');
  if (u.hostname.endsWith('.neon.tech') && !parts[0].endsWith('-pooler')) { parts[0] += '-pooler'; u.hostname = parts.join('.'); }
  const set = (k, v) => { if (!u.searchParams.has(k)) u.searchParams.set(k, String(v)); };
  if (parts[0].endsWith('-pooler')) set('pgbouncer', 'true');   // PgBouncer (transaction mode) has no prepared statements
  set('connection_limit', connectionLimit);
  set('pool_timeout', poolTimeout);
  set('connect_timeout', 15);
  return u.toString();
}

export function prismaOptions(env = process.env) {
  const base = env.DATABASE_URL_POOLED || env.DATABASE_URL;
  if (!base || env.DB_POOL === '0') return {};
  const url = env.DATABASE_URL_POOLED ? base : pooledUrl(base, { connectionLimit: Number(env.DB_POOL_LIMIT || 10), poolTimeout: Number(env.DB_POOL_TIMEOUT || 10) });
  return { datasources: { db: { url } } };
}

function parseWindow(spec) {
  const m = /^(\d{1,2})-(\d{1,2})$/.exec(String(spec || '').trim());
  return m ? [Number(m[1]), Number(m[2])] : null;
}

let current = null;
export function warmNow() { return current ? current.touch() : Promise.resolve(null); }

export function startWarmup(prisma, opts = {}) {
  const env = opts.env || process.env;
  if (env.DB_WARMUP === '0') return { stop() {}, stats: () => ({ disabled: true }), ping: async () => null, touch: async () => null };
  const interval = Number(env.DB_WARM_INTERVAL_MS || 240000);
  const coldMs = Number(env.DB_COLD_MS || 700);
  const conns = Math.max(1, Math.min(5, Number(env.DB_WARM_CONNECTIONS || 2)));
  const win = parseWindow(env.DB_WARM_ACTIVE);
  const tz = Number(env.DB_WARM_TZ_OFFSET ?? 5);
  const query = opts.query || (() => prisma.$queryRaw`SELECT 1`);
  const log = opts.log || ((m) => console.log(m));
  const now = opts.now || Date.now;
  const st = { pings: 0, errors: 0, cold: 0, lastMs: null, lastAt: 0, lastError: null, recent: [] };
  let timer = null, stopped = false, inflight = null;

  const inWindow = () => {
    if (!win) return true;
    const h = (new Date(now()).getUTCHours() + tz + 24) % 24;
    return win[0] <= win[1] ? h >= win[0] && h < win[1] : h >= win[0] || h < win[1];
  };

  async function one() {
    const t = now();
    await query();
    return now() - t;
  }

  function ping(reason = 'tick') {
    if (inflight) return inflight;
    inflight = (async () => {
      try {
        const times = await Promise.all(Array.from({ length: conns }, () => one()));   // parallel → opens (and warms) several pooled connections
        const ms = Math.max(...times);
        st.pings++; st.lastMs = ms; st.lastAt = now(); st.lastError = null;
        st.recent.push(ms); if (st.recent.length > 20) st.recent.shift();
        if (ms > coldMs) { st.cold++; log(`[db-warm] compute was asleep (${ms} ms, ${reason}) — woken, pool is warm now`); }
        return ms;
      } catch (e) {
        st.errors++; st.lastError = String(e?.message || e).slice(0, 160);
        return null;
      } finally { inflight = null; }
    })();
    return inflight;
  }

  function schedule() {
    if (stopped) return;
    const jitter = 1 + (Math.random() * 0.2 - 0.1);
    timer = setTimeout(async () => {
      if (inWindow()) await ping('tick');
      schedule();
    }, Math.round(interval * jitter));
    timer.unref?.();
  }

  const touch = () => (now() - st.lastAt > 60000 ? ping('connect') : Promise.resolve(st.lastMs));

  ping('boot').then(() => schedule(), () => schedule());
  const api = {
    stop() { stopped = true; if (timer) clearTimeout(timer); if (current === api) current = null; },
    stats: () => ({ ...st, p50: median(st.recent) }),
    ping, touch,
  };
  current = api;
  return api;
}

function median(a) { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; }
