// lib/voice/timing.js — stage timing for ONE spoken turn, without threading a parameter through the whole brain.
// server.js runs the turn inside runWithTiming(); brain.js calls markTiming('…') at its stages (a no-op for normal chat).
import { AsyncLocalStorage } from 'node:async_hooks';

const als = new AsyncLocalStorage();

export function runWithTiming(fn, now = Date.now) {
  const store = { t0: now(), marks: {}, now };
  return als.run(store, () => fn(store));
}
export function markTiming(name) {
  const s = als.getStore();
  if (s && !(name in s.marks)) s.marks[name] = s.now();
}
// "where did the wait go": each piece is milliseconds between two marks (– = that stage did not run)
export function timingLine(store) {
  const m = store.marks, t0 = store.t0;
  const d = (a, b) => { const x = a === 't0' ? t0 : m[a], y = m[b]; return typeof x === 'number' && typeof y === 'number' ? `${Math.max(0, y - x)}ms` : '–'; };
  return [
    `conversation ${d('t0', 'conv_ready')}`,
    `skills ${d('conv_ready', 'skills_done')}`,
    `flow-setup ${d('flow_start', 'brain_start')}`,
    `safety ${d('brain_start', 'safety_done')}`,
    `memory+context ${d('safety_done', 'context_done')}`,
    `model-first-word ${d('llm_request', 'first_token')}`,
    `TOTAL-to-first-word ${d('t0', 'first_token')}`,
  ].join(' | ');
}

/** wait for `promise` at most `ms`; on timeout (or failure) give `fallback` instead. The slow promise keeps running — its own handlers can still use the result later. ms <= 0 = no limit. */
export function withBudget(promise, ms, fallback, { onLate = null } = {}) {
  if (!(ms > 0)) return Promise.resolve(promise);
  let timer, late = false;
  const timeout = new Promise((resolve) => { timer = setTimeout(() => { late = true; resolve(fallback); }, ms); });
  const real = Promise.resolve(promise).then((v) => { clearTimeout(timer); if (late && onLate) { try { onLate(v); } catch { /* best effort */ } } return v; }, (e) => { clearTimeout(timer); if (late) return fallback; return fallback; });
  return Promise.race([real, timeout]);
}
