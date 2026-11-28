// routes/privacy.js — /api/privacy : the person's own data, in one tap each.
//   DELETE /memories  → every remembered fact about this person, gone (embeddings and tags go with them)
//   GET    /export    → everything SHERZ holds about this person as one JSON file (no password hash, no provider ids, no network hashes)
// (Deleting the voice clone is /api/voice-clone, which also removes it at the voice provider.)
import express from 'express';

export function privacyRouter({ prisma, verifyToken, now = () => new Date() }) {
  const r = express.Router();
  async function who(req, res, next) {
    try {
      const h = String(req.headers.authorization || ''); const token = h.startsWith('Bearer ') ? h.slice(7) : '';
      const u = await verifyToken(token);
      if (!u?.id) return res.status(401).json({ ok: false, error: 'unauthorized' });
      req.privacyUser = u; next();
    } catch { res.status(401).json({ ok: false, error: 'unauthorized' }); }
  }
  const has = (m) => !!prisma && !!prisma[m];

  r.delete('/memories', who, async (req, res) => {
    try {
      const userId = req.privacyUser.id;
      const out = has('fact') ? await prisma.fact.deleteMany({ where: { userId } }) : { count: 0 };
      res.json({ ok: true, deleted: out.count || 0 });
    } catch (e) { console.error('[privacy] delete memories:', e?.message || e); res.status(500).json({ ok: false, error: 'server_error' }); }
  });

  r.get('/export', who, async (req, res) => {
    try {
      const userId = req.privacyUser.id;
      const [user, conversations, messages, facts, clone] = await Promise.all([
        has('user') ? prisma.user.findUnique({ where: { id: userId }, select: { id: true, name: true, email: true, createdAt: true } }) : null,
        has('conversation') ? prisma.conversation.findMany({ where: { userId }, orderBy: { createdAt: 'asc' } }) : [],
        has('message') ? prisma.message.findMany({ where: { userId }, orderBy: { createdAt: 'asc' }, select: { id: true, role: true, text: true, createdAt: true, conversationId: true } }) : [],
        has('fact') ? prisma.fact.findMany({ where: { userId }, orderBy: { createdAt: 'asc' }, select: { id: true, key: true, value: true, type: true, time: true, rating: true, pinned: true, createdAt: true } }) : [],
        has('voiceClone') ? prisma.voiceClone.findUnique({ where: { userId }, select: { name: true, status: true, active: true, createdAt: true, consentVersion: true, consentAt: true } }) : null,
      ]);
      const body = { exportedAt: now().toISOString(), account: user, conversations, messages, memories: facts, customVoice: clone || null };
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="sherz-my-data.json"');
      res.setHeader('Cache-Control', 'no-store');
      res.send(JSON.stringify(body, null, 2));
    } catch (e) { console.error('[privacy] export:', e?.message || e); res.status(500).json({ ok: false, error: 'server_error' }); }
  });
  return r;
}
