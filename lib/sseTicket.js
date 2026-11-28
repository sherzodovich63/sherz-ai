// lib/sseTicket.js
// ─────────────────────────────────────────────────────────────────
// EventSource cannot send an Authorization header, so the app asks
// POST /api/stream/ticket (normal signed-in request) and gets a ticket
// valid for 60 s and usable ONCE. GET /api/stream?ticket=… then opens the
// stream for exactly that user. The user id never comes from the client.
// ─────────────────────────────────────────────────────────────────
import crypto from 'node:crypto';

const TTL_MS = 60 * 1000;
const used = new Map(); // nonce → expiry

function secret() {
  const s = process.env.JWT_SECRET;
  if (!s || s.length < 16) throw new Error('JWT_SECRET is not set');
  return s;
}
const b64 = (b) => Buffer.from(b).toString('base64url');
const sign = (payload) => crypto.createHmac('sha256', secret()).update(payload).digest('base64url');

export function issueStreamTicket({ userId, sid = null }, now = Date.now()) {
  const body = b64(JSON.stringify({ u: String(userId), s: sid, n: crypto.randomBytes(12).toString('hex'), e: now + TTL_MS }));
  return `${body}.${sign(body)}`;
}

/** → { userId, sid } or null. Consumes the ticket. */
export function consumeStreamTicket(ticket, now = Date.now()) {
  try {
    const [body, mac] = String(ticket || '').split('.');
    if (!body || !mac) return null;
    const want = sign(body);
    const a = Buffer.from(mac), b = Buffer.from(want);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const p = JSON.parse(Buffer.from(body, 'base64url').toString());
    if (!p.u || p.e < now || used.has(p.n)) return null;
    used.set(p.n, p.e);
    for (const [k, exp] of used) if (exp < now) used.delete(k);   // tidy
    return { userId: p.u, sid: p.s || null };
  } catch { return null; }
}
