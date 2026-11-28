// routes/voiceClone.js — /api/voice-clone : status · create (multipart: audio, name, consent) · active · delete.
// Needs a signed-in account (guests are refused unless VOICE_CLONE_ALLOW_GUESTS=1). The ElevenLabs voice id is never sent to the browser.
import express from 'express';
import { CloneError, CONSENT_VERSION } from '../lib/voiceClone/service.js';

export function voiceCloneRouter({ service, upload, verifyToken, env = process.env, now = Date.now }) {
  const r = express.Router();
  const tries = new Map();                                         // ip → recent create attempts (in memory is enough: it only slows abuse down)
  const tooMany = (ip) => { const t = now(), list = (tries.get(ip) || []).filter((x) => t - x < 3600_000); list.push(t); tries.set(ip, list); if (tries.size > 5000) tries.delete(tries.keys().next().value); return list.length > 6; };

  async function who(req, res, next) {
    try {
      const h = String(req.headers.authorization || ''); const token = h.startsWith('Bearer ') ? h.slice(7) : '';
      const u = await verifyToken(token);
      if (!u?.id) return res.status(401).json({ ok: false, error: 'unauthorized' });
      if (String(u.id).startsWith('guest_') && env.VOICE_CLONE_ALLOW_GUESTS !== '1') return res.status(403).json({ ok: false, error: 'account_required' });
      req.cloneUser = u; next();
    } catch { res.status(401).json({ ok: false, error: 'unauthorized' }); }
  }
  const fail = (res, e) => {
    if (e instanceof CloneError) return res.status(e.status).json({ ok: false, error: e.code });
    console.error('[voice-clone]', e?.message || e); return res.status(500).json({ ok: false, error: 'server_error' });
  };

  r.get('/status', who, async (req, res) => { try { res.json({ ok: true, ...(await service.status(req.cloneUser.id)), consentVersion: CONSENT_VERSION }); } catch (e) { fail(res, e); } });

  r.post('/create', who, (req, res, next) => (tooMany(req.ip) ? res.status(429).json({ ok: false, error: 'rate_limited' }) : next()), upload.single('audio'), async (req, res) => {
    try {
      const out = await service.create({ userId: req.cloneUser.id, ip: req.ip, name: req.body?.name, consent: req.body?.consent, audio: req.file?.buffer });
      req.file = null; res.json({ ok: true, ...out });
    } catch (e) { fail(res, e); }
  });

  r.post('/active', who, express.json({ limit: '1kb' }), async (req, res) => { try { res.json({ ok: true, ...(await service.setActive(req.cloneUser.id, req.body?.on === true)) }); } catch (e) { fail(res, e); } });
  r.delete('/', who, async (req, res) => { try { res.json({ ok: true, ...(await service.remove(req.cloneUser.id)) }); } catch (e) { fail(res, e); } });
  return r;
}
