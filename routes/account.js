// routes/account.js
// ─────────────────────────────────────────────────────────────────
// SHERZ AI — account safety & data control (mounted at /api/account)
//
//   POST /session                 this device signed in → returns a token that names the device (enables "sign out this device")
//   GET  /security                devices, recent security events, unread alerts, whether age is still needed
//   POST /security/seen           mark alerts as read
//   POST /devices/:id/signout     sign one device out (its token stops working within seconds)
//   POST /devices/signout-others  sign every other device out
//   POST /profile                 name + birth month/year (13+ rule)
//   GET  /export-link             a 2-minute download link for ALL of the person's data (JSON)
//   GET  /export/dl?t=…           the download itself (the link is the credential)
//   POST /delete                  permanently delete the account and everything attached to it
// ─────────────────────────────────────────────────────────────────
import { Router } from 'express';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { signJwt, authRequired } from '../middleware/auth.js';
import {
  MIN_AGE, parseBirth, isOldEnough, DEVICE_ID_RE, cleanLabel, labelFromUserAgent, clientIp, hashIp, newSessionId,
  persistRevoked, recordEvent,
} from '../lib/security.js';

const isGuest = (u) => !u?.id || String(u.id).startsWith('guest_');
const requireAccount = (req, res, next) => (isGuest(req.user)
  ? res.status(403).json({ ok: false, error: 'Bu amal faqat hisob uchun', code: 'guest' })
  : next());

const SessionSchema = z.object({
  deviceId: z.string().regex(DEVICE_ID_RE),
  label:    z.string().max(80).optional(),
  platform: z.enum(['android', 'ios', 'web', 'desktop']).optional(),
});
const ProfileSchema = z.object({
  name:       z.string().trim().min(1).max(80).optional(),
  birthYear:  z.coerce.number().int().optional(),
  birthMonth: z.coerce.number().int().optional(),
});
const DeleteSchema = z.object({ confirm: z.string(), password: z.string().max(128).optional() });

const iso = (d) => (d ? new Date(d).toISOString() : null);

export function accountRouter(prisma) {
  const router = Router();

  // ── POST /session ──────────────────────────────────────────────
  router.post('/session', authRequired, requireAccount, async (req, res) => {
    const p = SessionSchema.safeParse(req.body);
    if (!p.success) return res.status(400).json({ ok: false, error: 'Qurilma ma\'lumoti noto\'g\'ri' });
    const { deviceId, platform = 'web' } = p.data;
    try {
      const user = await prisma.user.findUnique({ where: { id: req.user.id } });
      if (!user) return res.status(404).json({ ok: false, error: 'Foydalanuvchi topilmadi' });

      const label = cleanLabel(p.data.label, labelFromUserAgent(req.headers['user-agent']));
      const existing = await prisma.userDevice.findUnique({ where: { userId_deviceId: { userId: user.id, deviceId } } });
      const others = await prisma.userDevice.count({ where: { userId: user.id, deviceId: { not: deviceId } } });
      const sid = newSessionId();
      const ipHash = hashIp(clientIp(req));

      await prisma.userDevice.upsert({
        where:  { userId_deviceId: { userId: user.id, deviceId } },
        update: { sessionId: sid, label, platform, ipHash, lastSeenAt: new Date() },
        create: { userId: user.id, deviceId, sessionId: sid, label, platform, ipHash },
      });
      if (existing?.sessionId && existing.sessionId !== req.user.sid) { /* an older sign-in on this device is simply replaced */ }

      // A device the account has never been on, while it already has others → the owner is told.
      const isNew = !existing;
      if (isNew) await recordEvent(prisma, user.id, 'new_device', { req, deviceId, deviceLabel: label, alert: others > 0, meta: { platform } });

      const token = signJwt({ id: user.id, email: user.email, name: user.name, did: deviceId, sid }, '7d');
      return res.json({ ok: true, token, newDevice: isNew, needsAge: !user.birthYear, deviceId });
    } catch (err) {
      console.error('[account/session] error:', err);
      return res.status(500).json({ ok: false, error: 'Qurilmani yozib bo\'lmadi' });
    }
  });

  // ── GET /security ──────────────────────────────────────────────
  router.get('/security', authRequired, requireAccount, async (req, res) => {
    try {
      const [user, devices, events, unseen] = await Promise.all([
        prisma.user.findUnique({ where: { id: req.user.id }, select: { id: true, name: true, email: true, birthYear: true, birthMonth: true, createdAt: true, passwordHash: true } }),
        prisma.userDevice.findMany({ where: { userId: req.user.id }, orderBy: { lastSeenAt: 'desc' }, take: 30 }),
        prisma.securityEvent.findMany({ where: { userId: req.user.id }, orderBy: { createdAt: 'desc' }, take: 40 }),
        prisma.securityEvent.count({ where: { userId: req.user.id, alert: true, seenAt: null } }),
      ]);
      if (!user) return res.status(404).json({ ok: false, error: 'Foydalanuvchi topilmadi' });
      return res.json({
        ok: true,
        needsAge: !user.birthYear,
        hasPassword: !!user.passwordHash,
        birth: user.birthYear ? { year: user.birthYear, month: user.birthMonth } : null,
        unseenAlerts: unseen,
        devices: devices.map((d) => ({
          id: d.id, label: d.label, platform: d.platform, firstSeenAt: iso(d.firstSeenAt), lastSeenAt: iso(d.lastSeenAt),
          current: !!(req.user.did && d.deviceId === req.user.did),
        })),
        events: events.map((e) => ({ id: e.id, kind: e.kind, alert: e.alert, seen: !!e.seenAt, at: iso(e.createdAt), device: e.deviceLabel || null, meta: e.meta || null })),
      });
    } catch (err) {
      console.error('[account/security] error:', err);
      return res.status(500).json({ ok: false, error: 'Xavfsizlik ma\'lumoti yuklanmadi' });
    }
  });

  router.post('/security/seen', authRequired, requireAccount, async (req, res) => {
    try {
      await prisma.securityEvent.updateMany({ where: { userId: req.user.id, alert: true, seenAt: null }, data: { seenAt: new Date() } });
      return res.json({ ok: true });
    } catch (err) { return res.status(500).json({ ok: false, error: 'Saqlanmadi' }); }
  });

  // ── sign devices out ───────────────────────────────────────────
  async function signOutDevice(userId, dev, req) {
    if (dev.sessionId) await persistRevoked(prisma, userId, dev.sessionId);
    await prisma.userDevice.delete({ where: { id: dev.id } }).catch(() => {});
    await recordEvent(prisma, userId, 'device_signed_out', { req, deviceId: dev.deviceId, deviceLabel: dev.label });
  }
  router.post('/devices/signout-others', authRequired, requireAccount, async (req, res) => {
    try {
      const where = { userId: req.user.id };
      if (req.user.did) where.deviceId = { not: req.user.did };
      const list = await prisma.userDevice.findMany({ where });
      for (const d of list) await signOutDevice(req.user.id, d, req);
      return res.json({ ok: true, count: list.length });
    } catch (err) {
      console.error('[account/signout-others] error:', err);
      return res.status(500).json({ ok: false, error: 'Chiqib bo\'lmadi' });
    }
  });
  router.post('/devices/:id/signout', authRequired, requireAccount, async (req, res) => {
    try {
      const dev = await prisma.userDevice.findFirst({ where: { id: String(req.params.id), userId: req.user.id } });
      if (!dev) return res.status(404).json({ ok: false, error: 'Qurilma topilmadi' });
      await signOutDevice(req.user.id, dev, req);
      return res.json({ ok: true, self: !!(req.user.did && dev.deviceId === req.user.did) });
    } catch (err) {
      console.error('[account/device-signout] error:', err);
      return res.status(500).json({ ok: false, error: 'Chiqib bo\'lmadi' });
    }
  });

  // ── POST /profile — name + birth month/year (13+) ──────────────
  router.post('/profile', authRequired, requireAccount, async (req, res) => {
    const p = ProfileSchema.safeParse(req.body);
    if (!p.success) return res.status(400).json({ ok: false, error: 'Ma\'lumot noto\'g\'ri' });
    const { name, birthYear, birthMonth } = p.data;
    try {
      const data = {};
      if (name) data.name = name;
      if (birthYear != null || birthMonth != null) {
        if (!parseBirth(birthYear, birthMonth)) return res.status(400).json({ ok: false, error: 'Tug\'ilgan oy va yilni to\'g\'ri kiriting' });
        if (!isOldEnough(birthYear, birthMonth)) {
          // Nothing about the age is stored. An account made in the last 24 hours (the person has only just signed up) is removed completely;
          // an older one is never deleted because of one answer — it could be a slip of the finger — but the app is closed to them.
          const me = await prisma.user.findUnique({ where: { id: req.user.id }, select: { createdAt: true } });
          const fresh = me?.createdAt && Date.now() - new Date(me.createdAt).getTime() < 24 * 3600 * 1000;
          if (fresh) { await deleteUserEverything(prisma, req.user.id); }
          return res.status(403).json({ ok: false, code: 'underage', deleted: !!fresh, error: `SHERZ ${MIN_AGE} yosh va undan katta foydalanuvchilar uchun` });
        }
        data.birthYear = birthYear; data.birthMonth = birthMonth; data.ageConfirmedAt = new Date();
      }
      if (!Object.keys(data).length) return res.status(400).json({ ok: false, error: 'O\'zgartirish yo\'q' });
      await prisma.user.update({ where: { id: req.user.id }, data });
      if (data.ageConfirmedAt) await recordEvent(prisma, req.user.id, 'age_confirmed', { req });
      return res.json({ ok: true });
    } catch (err) {
      console.error('[account/profile] error:', err);
      return res.status(500).json({ ok: false, error: 'Saqlanmadi' });
    }
  });

  // ── data export ────────────────────────────────────────────────
  router.get('/export-link', authRequired, requireAccount, (req, res) => {
    try {
      const t = signJwt({ id: req.user.id, purpose: 'export' }, '2m');
      return res.json({ ok: true, path: '/api/account/export/dl?t=' + encodeURIComponent(t), expiresInSeconds: 120 });
    } catch (err) { return res.status(500).json({ ok: false, error: 'Havola yaratilmadi' }); }
  });

  router.get('/export/dl', async (req, res) => {
    let userId;
    try {
      const d = jwt.verify(String(req.query.t || ''), process.env.JWT_SECRET);
      if (d?.purpose !== 'export' || !d.id || isGuest(d)) throw new Error('bad purpose');
      userId = d.id;
    } catch { return res.status(403).type('text').send('This download link has expired. Open Security & data in SHERZ and try again.'); }
    try {
      const data = await collectUserData(prisma, userId);
      if (!data) return res.status(404).type('text').send('Account not found.');
      await recordEvent(prisma, userId, 'data_export', { req });
      res.set({
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="sherz-data-${new Date().toISOString().slice(0, 10)}.json"`,
        'Cache-Control': 'no-store',
      });
      return res.send(JSON.stringify(data, null, 2));
    } catch (err) {
      console.error('[account/export] error:', err);
      return res.status(500).type('text').send('Could not prepare your data. Please try again.');
    }
  });

  // ── POST /delete ───────────────────────────────────────────────
  router.post('/delete', authRequired, requireAccount, async (req, res) => {
    const p = DeleteSchema.safeParse(req.body);
    if (!p.success || p.data.confirm !== 'DELETE') return res.status(400).json({ ok: false, error: 'Tasdiqlash uchun DELETE deb yozing', code: 'confirm' });
    try {
      const user = await prisma.user.findUnique({ where: { id: req.user.id } });
      if (!user) return res.status(404).json({ ok: false, error: 'Foydalanuvchi topilmadi' });
      if (user.passwordHash) {                                                  // an account with a password must prove it
        const ok = p.data.password ? await bcrypt.compare(p.data.password, user.passwordHash) : false;
        if (!ok) return res.status(403).json({ ok: false, error: 'Parol noto\'g\'ri', code: 'password' });
      }
      await deleteUserEverything(prisma, user.id);
      console.log('[account/delete] account deleted:', user.id);
      return res.json({ ok: true });
    } catch (err) {
      console.error('[account/delete] error:', err);
      return res.status(500).json({ ok: false, error: 'O\'chirib bo\'lmadi. Qayta urinib ko\'ring' });
    }
  });

  return router;
}

// ── everything the person has stored (no password hash, no raw network addresses, no embeddings) ──
export async function collectUserData(prisma, userId) {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) return null;
  const q = (m, args) => prisma[m].findMany(args).catch(() => []);
  const [profile, messages, conversations, facts, emotions, moods, journal, todos, reminders, prefs, workSpaces, files, devices, events, voice] = await Promise.all([
    prisma.userProfile.findUnique({ where: { userId } }).catch(() => null),
    q('message',        { where: { userId }, orderBy: { createdAt: 'asc' }, select: { id: true, role: true, text: true, createdAt: true, conversationId: true } }),
    q('conversation',   { where: { userId }, orderBy: { createdAt: 'asc' }, select: { id: true, title: true, kind: true, description: true, createdAt: true, updatedAt: true, spaceId: true } }),
    q('fact',           { where: { userId }, orderBy: { createdAt: 'asc' }, select: { key: true, value: true, type: true, time: true, rating: true, pinned: true, createdAt: true, updatedAt: true } }),
    q('emotionLog',     { where: { userId }, orderBy: { createdAt: 'asc' }, select: { emotion: true, score: true, reason: true, createdAt: true } }),
    q('moodEntry',      { where: { userId }, orderBy: { loggedAt: 'asc' } }),
    q('journalEntry',   { where: { userId }, orderBy: { loggedAt: 'asc' } }),
    q('todo',           { where: { userId }, orderBy: { createdAt: 'asc' } }),
    q('reminder',       { where: { userId }, orderBy: { scheduledFor: 'asc' } }),
    q('userPref',       { where: { userId } }),
    q('workSpace',      { where: { userId }, include: { skills: { select: { name: true, summary: true, body: true, triggers: true, source: true, status: true, createdAt: true } } } }),
    q('generatedFile',  { where: { userId }, select: { name: true, mime: true, size: true, source: true, createdAt: true } }),   // file contents are not included (they can be very large); names and sizes are
    q('userDevice',     { where: { userId }, select: { label: true, platform: true, firstSeenAt: true, lastSeenAt: true } }),
    q('securityEvent',  { where: { userId }, orderBy: { createdAt: 'asc' }, select: { kind: true, alert: true, deviceLabel: true, createdAt: true, meta: true } }),
    q('voiceClone',     { where: { userId }, select: { name: true, status: true, active: true, consentVersion: true, consentAt: true, createdAt: true } }),
  ]);
  const { passwordHash: _p, googleId: _g, ...account } = user;
  return {
    exportedAt: new Date().toISOString(),
    note: 'Everything SHERZ stores about you. Passwords, internal ids from other services and search embeddings are not included.',
    account: { ...account, signedInWithGoogle: !!user.googleId, hasPassword: !!user.passwordHash },
    profile, conversations, messages, facts, emotions, moods, journal, todos, reminders, preferences: prefs, workSpaces,
    files, voiceClone: voice, devices, securityEvents: events,
  };
}

// ── delete: provider voice first (best effort), then every table that holds the person's data ──
export async function deleteUserEverything(prisma, userId, { fetchImpl = globalThis.fetch } = {}) {
  try {                                                                           // a cloned voice lives at the provider too
    const vc = await prisma.voiceClone.findUnique({ where: { userId } }).catch(() => null);
    if (vc?.voiceId && process.env.ELEVENLABS_API_KEY && fetchImpl) {
      const r = await fetchImpl(`https://api.elevenlabs.io/v1/voices/${encodeURIComponent(vc.voiceId)}`, { method: 'DELETE', headers: { 'xi-api-key': process.env.ELEVENLABS_API_KEY } });
      if (!r.ok && r.status !== 404) console.warn('[account/delete] voice provider answered', r.status);
    }
  } catch (e) { console.warn('[account/delete] voice not removed at the provider:', e.message); }

  try {                                                                           // every signed-in device stops working at once
    const devs = await prisma.userDevice.findMany({ where: { userId }, select: { sessionId: true } });
    for (const d of devs) if (d.sessionId) await persistRevoked(prisma, userId, d.sessionId);
  } catch (e) { console.warn('[account/delete] sessions not revoked:', e.message); }

  const by = { where: { userId } };
  await prisma.$transaction([
    prisma.skillEvent.deleteMany(by), prisma.skill.deleteMany(by),
    prisma.habitEvent.deleteMany(by), prisma.userPref.deleteMany(by), prisma.todo.deleteMany(by), prisma.reminder.deleteMany(by),
    prisma.moodEntry.deleteMany(by), prisma.journalEntry.deleteMany(by), prisma.profileSummaryCache.deleteMany(by),
    prisma.proactiveEvent.deleteMany(by), prisma.userProactivePolicy.deleteMany(by), prisma.proactiveInbox.deleteMany(by),
    prisma.pushSubscription.deleteMany(by), prisma.voiceClone.deleteMany(by),
    prisma.agentAction.deleteMany(by), prisma.userPattern.deleteMany(by), prisma.agentRun.deleteMany(by),
    prisma.agentSettings.deleteMany(by), prisma.helperDevice.deleteMany(by),
    // sessions: the rest cascades from the user row (messages, conversations, facts, work spaces, files, devices, events…)
    prisma.user.delete({ where: { id: userId } }),
  ]);
}
