// routes/companion.js — mounted at /api/companion (behind the global JWT guard in server.js)
//   GET    /api/companion                 growth stage, milestones, learned style traits, the person's rules, taught behaviors
//   POST   /api/companion/taught          { title, steps?, trigger? }        · PATCH /taught/:id · DELETE /taught/:id
//   POST   /api/companion/rules           { text }                           · DELETE /rules/:id
//   DELETE /api/companion/traits/:key     forget one learned style trait (formality | energy | humor | directness)
//   POST   /api/companion/reset-style     forget every learned style trait (the person's own rules about tone stay unless they are tone rules)
import { Router } from 'express';

export function companionRouter({ companion, isProd = false, ensureUser = async () => {} } = {}) {
  const r = Router();
  const uid = (req) => req.user?.id || (!isProd ? String(req.query?.userId || req.body?.userId || 'u1') : null);
  const wrap = (fn) => async (req, res) => {
    try {
      const userId = uid(req);
      if (!userId || userId === 'anonymous') return res.status(401).json({ ok: false, error: 'login required' });
      if (!companion || !companion.available()) return res.json({ ok: true, available: false });
      await ensureUser(userId);
      await fn(req, res, userId);
    } catch (e) {
      if (e instanceof RangeError) return res.status(400).json({ ok: false, error: e.message });
      console.error('[companion] route error:', e);
      res.status(500).json({ ok: false, error: 'Companion error' });
    }
  };
  const done = async (res, userId, ok = true) => res.status(ok ? 200 : 404).json(ok ? { ok: true, ...(await companion.view(userId)) } : { ok: false, error: 'not found' });

  r.get('/', wrap(async (_req, res, userId) => res.json({ ok: true, ...(await companion.view(userId)) })));
  r.post('/taught', wrap(async (req, res, userId) => { await companion.addTaught(userId, req.body); await done(res, userId); }));
  r.patch('/taught/:id', wrap(async (req, res, userId) => done(res, userId, await companion.updateTaught(userId, String(req.params.id), req.body))));
  r.delete('/taught/:id', wrap(async (req, res, userId) => done(res, userId, await companion.removeTaught(userId, String(req.params.id)))));
  r.post('/rules', wrap(async (req, res, userId) => { await companion.addRule(userId, req.body?.text); await done(res, userId); }));
  r.delete('/rules/:id', wrap(async (req, res, userId) => done(res, userId, await companion.removeRule(userId, String(req.params.id)))));
  r.delete('/traits/:key', wrap(async (req, res, userId) => done(res, userId, await companion.forgetTrait(userId, String(req.params.key)))));
  r.post('/reset-style', wrap(async (_req, res, userId) => { await companion.resetStyle(userId); await done(res, userId); }));
  return r;
}
