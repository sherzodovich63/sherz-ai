// lib/security.js
// ─────────────────────────────────────────────────────────────────
// SHERZ AI — account security helpers
//   • age rule (13+) from a birth month + year
//   • sign-in guard: too many wrong passwords → temporary lock
//   • signed-out sessions: a revoked session id stops working within seconds
//   • security events (what the person sees in "Security & data")
// Every database call here is best-effort: a logging problem must never block a sign-in.
// ─────────────────────────────────────────────────────────────────
import crypto from 'node:crypto';

export const MIN_AGE = 13;

// ── age ─────────────────────────────────────────────────────────
// Only month + year are collected, so the exact birthday is unknown. The person counts as old enough only once the
// whole birth month is behind them — never a day too early.
export function parseBirth(year, month, now = new Date()) {
  const y = Number(year), m = Number(month);
  if (!Number.isInteger(y) || !Number.isInteger(m)) return null;
  if (m < 1 || m > 12) return null;
  const cy = now.getUTCFullYear(), cm = now.getUTCMonth() + 1;
  if (y < 1900 || y > cy || (y === cy && m > cm)) return null;   // impossible or in the future
  return { year: y, month: m };
}
export function isOldEnough(year, month, minAge = MIN_AGE, now = new Date()) {
  const b = parseBirth(year, month, now); if (!b) return false;
  const nowIdx = now.getUTCFullYear() * 12 + (now.getUTCMonth() + 1);
  return nowIdx > (b.year + minAge) * 12 + b.month;
}

// ── helpers ─────────────────────────────────────────────────────
export function clientIp(req) {
  const xf = String(req?.headers?.['x-forwarded-for'] || '').split(',')[0].trim();
  return xf || req?.ip || req?.socket?.remoteAddress || '';
}
export function hashIp(ip) {                    // keyed hash — the raw address is never stored
  if (!ip) return null;
  const key = process.env.VOICE_CLONE_IP_SECRET || process.env.JWT_SECRET || 'sherz';
  return crypto.createHmac('sha256', key).update(String(ip)).digest('hex').slice(0, 24);
}
export const DEVICE_ID_RE = /^[A-Za-z0-9_-]{16,64}$/;
export function cleanLabel(s, fallback = 'This device') {
  const v = String(s || '').replace(/[\u0000-\u001f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 60);
  return v || fallback;
}
export function labelFromUserAgent(ua = '') {
  const u = String(ua);
  const os = /Android/i.test(u) ? 'Android' : /iPhone|iPad|iPod/i.test(u) ? 'iPhone / iPad' : /Windows/i.test(u) ? 'Windows' : /Mac OS X|Macintosh/i.test(u) ? 'Mac' : /Linux/i.test(u) ? 'Linux' : '';
  const br = /Edg\//i.test(u) ? 'Edge' : /OPR\/|Opera/i.test(u) ? 'Opera' : /Firefox\//i.test(u) ? 'Firefox' : /Chrome\//i.test(u) ? 'Chrome' : /Safari\//i.test(u) ? 'Safari' : '';
  return [os, br].filter(Boolean).join(' · ') || 'Unknown device';
}
export const newSessionId = () => crypto.randomBytes(12).toString('hex');

// ── wrong-password guard (memory; resets on restart, which is fine for a 15-minute window) ──
const WINDOW_MS = 15 * 60 * 1000, MAX_FAILS = 5, MAX_FAILS_PER_IP = 25;
const fails = new Map();          // key → [timestamps]
function prune(arr, now) { while (arr.length && now - arr[0] > WINDOW_MS) arr.shift(); return arr; }
export function loginKeys(email, ip) { return [`e:${String(email || '').toLowerCase()}|${ip || ''}`, `i:${ip || ''}`]; }
export function isLoginLocked(email, ip, now = Date.now()) {
  const [k1, k2] = loginKeys(email, ip);
  const a = prune(fails.get(k1) || [], now), b = prune(fails.get(k2) || [], now);
  return a.length >= MAX_FAILS || b.length >= MAX_FAILS_PER_IP;
}
export function recordLoginFail(email, ip, now = Date.now()) {
  const [k1, k2] = loginKeys(email, ip);
  for (const k of [k1, k2]) { const a = prune(fails.get(k) || [], now); a.push(now); fails.set(k, a); }
  return prune(fails.get(k1), now).length;
}
export function clearLoginFails(email, ip) { fails.delete(loginKeys(email, ip)[0]); }
export function _resetLoginGuard() { fails.clear(); }
setInterval(() => { const now = Date.now(); for (const [k, a] of fails) { prune(a, now); if (!a.length) fails.delete(k); } }, 10 * 60 * 1000).unref?.();

// ── signed-out sessions ─────────────────────────────────────────
// A token carries a session id (`sid`). "Sign out this device" adds that id here and in the database,
// so every server instance learns about it within a minute and the old token stops working.
const TOKEN_LIFE_MS = 40 * 86400000;           // 7-day token + 30-day refresh grace, with room to spare
const revoked = new Map();                     // sid → expiresAt(ms)
export function isSessionRevoked(sid) {
  if (!sid) return false;
  const exp = revoked.get(String(sid)); if (!exp) return false;
  if (exp < Date.now()) { revoked.delete(String(sid)); return false; }
  return true;
}
export function markSessionRevoked(sid, expiresAt = Date.now() + TOKEN_LIFE_MS) { if (sid) revoked.set(String(sid), expiresAt); }
export async function persistRevoked(prisma, userId, sid) {
  markSessionRevoked(sid);
  try { await prisma.revokedSession.upsert({ where: { sid }, update: {}, create: { sid, userId, expiresAt: new Date(Date.now() + TOKEN_LIFE_MS) } }); }
  catch (e) { console.warn('[security] could not persist revoked session:', e.message); }
}
let timer = null;
export async function initSecurity(prisma, { everyMs = 60000 } = {}) {
  const load = async () => {
    try {
      const rows = await prisma.revokedSession.findMany({ where: { expiresAt: { gt: new Date() } }, select: { sid: true, expiresAt: true } });
      for (const r of rows) revoked.set(r.sid, r.expiresAt.getTime());
      await prisma.revokedSession.deleteMany({ where: { expiresAt: { lt: new Date() } } }).catch(() => {});
    } catch (e) { console.warn('[security] revoked-session list not loaded (run the migration?):', e.message); }
  };
  await load();
  if (timer) clearInterval(timer);
  timer = setInterval(load, everyMs); timer.unref?.();
}

// ── events ──────────────────────────────────────────────────────
// kind: signup | login | google_login | login_failed | login_locked | login_after_failures | new_device | device_signed_out | data_export | age_confirmed
export async function recordEvent(prisma, userId, kind, { req, deviceId, deviceLabel, alert = false, meta } = {}) {
  if (!userId) return null;
  try {
    return await prisma.securityEvent.create({
      data: {
        userId, kind, alert: !!alert,
        deviceId: deviceId || (req ? String(req.headers?.['x-device-id'] || '').slice(0, 64) || null : null),
        deviceLabel: deviceLabel || (req ? labelFromUserAgent(req.headers?.['user-agent']) : null),
        ipHash: req ? hashIp(clientIp(req)) : null,
        meta: meta ?? undefined,
      },
    });
  } catch (e) { console.warn('[security] event not saved:', e.message); return null; }
}
export async function recentFailures(prisma, userId, sinceMs = 30 * 60 * 1000) {
  try { return await prisma.securityEvent.count({ where: { userId, kind: 'login_failed', createdAt: { gt: new Date(Date.now() - sinceMs) } } }); }
  catch { return 0; }
}
