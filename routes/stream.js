// routes/stream.js — realtime (SSE) stream. Identity comes from a signed one-time ticket.
import { sseAddClient, sseRemoveClient } from '../realtime/sseHub.js';
import { consumeStreamTicket, issueStreamTicket } from '../lib/sseTicket.js';

/**
 * GET /api/stream?ticket=…   (registered BEFORE the /api auth gate: it authenticates itself)
 * opts.isProd            – in production a ticket is mandatory
 * opts.isSessionRevoked  – (sid) => boolean
 * Outside production only, `?userId=` still works so local testing keeps working.
 */
export function streamRoute(app, { isProd = true, isSessionRevoked = () => false } = {}) {
  app.get('/api/stream', (req, res) => {
    let userId = null;
    const t = req.query.ticket ? consumeStreamTicket(String(req.query.ticket)) : null;
    if (t && !(t.sid && isSessionRevoked(t.sid))) userId = t.userId;
    else if (!isProd && !req.query.ticket) userId = String(req.query.userId || 'u1');

    if (!userId) return res.status(401).json({ ok: false, error: 'stream ticket required' });

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');   // reverse proxies must not buffer the stream
    res.flushHeaders?.();

    console.log(JSON.stringify({ ts: Date.now(), userId, event: 'sse_connect' }));
    const ping = setInterval(() => { try { res.write(`event: ping\ndata: {}\n\n`); } catch {} }, 15000);
    sseAddClient(userId, res);

    req.on('close', () => {
      clearInterval(ping);
      sseRemoveClient(userId, res);
      console.log(JSON.stringify({ ts: Date.now(), userId, event: 'sse_disconnect' }));
    });
  });
}

/** POST /api/stream/ticket — mount AFTER the auth gate so req.user is set. */
export function streamTicketRoute(app, { isProd = true } = {}) {
  app.post('/api/stream/ticket', (req, res) => {
    const userId = req.user?.id || (!isProd ? String(req.body?.userId || 'u1') : null);
    if (!userId) return res.status(401).json({ ok: false, error: 'login required' });
    res.json({ ok: true, ticket: issueStreamTicket({ userId, sid: req.user?.sid || null }) });
  });
}
