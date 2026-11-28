import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { runDueReminders, toDb, fromDb, whereToDb, nextOccurrence } from '../lib/reminders.js';
import { issueStreamTicket, consumeStreamTicket } from '../lib/sseTicket.js';
import { streamRoute, streamTicketRoute } from '../routes/stream.js';
import { ssePushToUser } from '../realtime/sseHub.js';
import { fakePrisma } from './fakeReminderPrisma.mjs';

process.env.JWT_SECRET = 'x'.repeat(48);
const NOW = new Date('2026-11-18T10:00:00Z');
const min = (n) => new Date(NOW.getTime() + n * 60000);

test('canonical pending reminder (what the brain creates) fires and is delivered', async () => {
  const p = fakePrisma([{ userId: 'a', text: 'call mom', scheduledFor: min(-1) }]);
  const sent = [];
  const r = await runDueReminders({ prisma: p, now: NOW, deliver: async (m) => sent.push(m) });
  assert.equal(r.fired, 1);
  assert.equal(sent[0].userId, 'a');
  assert.equal(sent[0].text, 'call mom');
  assert.equal(p.rows[0].status, 'fired');
  assert.ok(p.rows[0].firedAt);
});

test('future, todo and already-fired reminders are left alone', async () => {
  const p = fakePrisma([
    { userId: 'a', text: 'later', scheduledFor: min(30) },
    { userId: 'a', text: 'a todo', kind: 'todo', scheduledFor: min(-5) },
    { userId: 'a', text: 'done', status: 'fired', scheduledFor: min(-5) },
  ]);
  const sent = [];
  await runDueReminders({ prisma: p, now: NOW, deliver: async (m) => sent.push(m) });
  assert.equal(sent.length, 0);
});

test('each reminder goes to its own user only', async () => {
  const p = fakePrisma([{ userId: 'a', text: 'A', scheduledFor: min(-1) }, { userId: 'b', text: 'B', scheduledFor: min(-1) }]);
  const sent = [];
  await runDueReminders({ prisma: p, now: NOW, deliver: async (m) => sent.push([m.userId, m.text]) });
  assert.deepEqual(sent.sort(), [['a', 'A'], ['b', 'B']]);
});

test('two instances racing: delivered exactly once', async () => {
  const p = fakePrisma([{ userId: 'a', text: 'once', scheduledFor: min(-1) }]);
  const sent = [];
  const deliver = async (m) => { await new Promise(r => setTimeout(r, 5)); sent.push(m); };
  await Promise.all([runDueReminders({ prisma: p, now: NOW, deliver }), runDueReminders({ prisma: p, now: NOW, deliver })]);
  assert.equal(sent.length, 1);
});

test('failed delivery is retried, and not marked fired', async () => {
  const p = fakePrisma([{ userId: 'a', text: 'x', scheduledFor: min(-1) }]);
  const r = await runDueReminders({ prisma: p, now: NOW, deliver: async () => { throw new Error('db down'); }, log: { error() {} } });
  assert.equal(r.failed, 1);
  assert.equal(p.rows[0].status, 'pending');
  const ok = [];
  await runDueReminders({ prisma: p, now: NOW, deliver: async (m) => ok.push(m) });
  assert.equal(ok.length, 1);
});

test('a reminder missed for 2 days is flagged late, delivered once, and is not retried forever on failure', async () => {
  const p = fakePrisma([{ userId: 'a', text: 'old', scheduledFor: new Date(NOW.getTime() - 2 * 86400000) }]);
  const sent = [];
  await runDueReminders({ prisma: p, now: NOW, deliver: async (m) => sent.push(m) });
  assert.equal(sent[0].meta.late, true);
  const q = fakePrisma([{ userId: 'a', text: 'old', scheduledFor: new Date(NOW.getTime() - 2 * 86400000) }]);
  await runDueReminders({ prisma: q, now: NOW, deliver: async () => { throw new Error('x'); }, log: { error() {} } });
  assert.equal(q.rows[0].status, 'fired');
});

test('habit repeats daily and skips ahead past missed days', async () => {
  const p = fakePrisma([{ userId: 'a', text: 'Odat: run', kind: 'habit', scheduledFor: new Date(NOW.getTime() - 3 * 86400000 - 3600000) }]);
  const sent = [];
  const r = await runDueReminders({ prisma: p, now: NOW, deliver: async (m) => sent.push(m) });
  assert.equal(r.rescheduled, 1);
  assert.equal(p.rows[0].status, 'pending');
  assert.ok(p.rows[0].scheduledFor > NOW && p.rows[0].scheduledFor - NOW <= 86400000);
  assert.equal(sent.length, 1);
});

test('rrule reminder is rescheduled via the supplied rule function', async () => {
  const p = fakePrisma([{ userId: 'a', text: 'weekly', rrule: 'FREQ=WEEKLY', scheduledFor: min(-1) }]);
  const nextFromRRule = (rule, from) => new Date(from.getTime() + 7 * 86400000);
  await runDueReminders({ prisma: p, now: NOW, deliver: async () => {}, nextFromRRule });
  assert.equal(p.rows[0].status, 'pending');
  assert.ok(p.rows[0].scheduledFor > NOW);
});

test('legacy ↔ canonical translation', () => {
  const d = toDb({ title: ' Pay ', dueAt: '2026-11-19T00:00:00Z', notes: 'todo', channel: 'todo', status: 'todo_pending', userId: 7 });
  assert.equal(d.text, 'Pay'); assert.equal(d.kind, 'todo'); assert.equal(d.status, 'pending'); assert.equal(d.userId, '7');
  assert.ok(d.scheduledFor instanceof Date); assert.equal('title' in d, false); assert.equal('channel' in d, false);
  const back = fromDb({ id: 1, text: 'Pay', scheduledFor: d.scheduledFor, kind: 'todo', status: 'done' });
  assert.equal(back.title, 'Pay'); assert.equal(back.status, 'todo_done'); assert.equal(back.channel, 'todo');
  assert.deepEqual(whereToDb({ status: 'scheduled', dueAt: { lte: 1 }, userId: 'a' }), { status: 'pending', scheduledFor: { lte: 1 }, userId: 'a' });
});

test('nextOccurrence: one-off reminder has none', () => {
  assert.equal(nextOccurrence({ scheduledFor: min(-1), kind: 'reminder' }, NOW), null);
});

// ── SSE ──
const closers = [];
after(() => closers.forEach(f => f()));
function mkApp() { const routes = {}; return { routes, get: (p, h) => routes['GET ' + p] = h, post: (p, h) => routes['POST ' + p] = h }; }
function mkRes() { return { headers: {}, status: 200, body: '', setHeader(k, v) { this.headers[k] = v; }, flushHeaders() {}, write(s) { this.body += s; }, writeHead() {},
  json(o) { this.body = JSON.stringify(o); return this; }, statusCode: 200, // express-like
  get _status() { return this.status; } };
}
function call(app, key, req) { const res = mkRes(); const origStatus = (c) => { res.status = c; return res; }; res.status_ = origStatus;
  res.statusFn = null; const r = { query: {}, body: {}, on(ev, fn) { if (ev === 'close') closers.push(fn); }, ...req };
  const wrapped = Object.assign(res, { status: function (c) { this.code = c; return this; } });
  app.routes[key](r, wrapped); return wrapped; }

test('ticket: valid once, then rejected; tampered/expired rejected', () => {
  const t = issueStreamTicket({ userId: 'u-1', sid: 's1' });
  assert.deepEqual(consumeStreamTicket(t), { userId: 'u-1', sid: 's1' });
  assert.equal(consumeStreamTicket(t), null);
  const t2 = issueStreamTicket({ userId: 'u-1' });
  assert.equal(consumeStreamTicket(t2.slice(0, -2) + 'AA'), null);
  const old = issueStreamTicket({ userId: 'u-1' }, Date.now() - 120000);
  assert.equal(consumeStreamTicket(old), null);
  const forged = Buffer.from(JSON.stringify({ u: 'victim', n: 'z', e: Date.now() + 9999 })).toString('base64url') + '.AAAA';
  assert.equal(consumeStreamTicket(forged), null);
});

test('production stream: ?userId= is refused, ticket opens the right user only', () => {
  const app = mkApp(); streamRoute(app, { isProd: true });
  const bad = call(app, 'GET /api/stream', { query: { userId: 'victim' } });
  assert.equal(bad.code, 401);
  ssePushToUser('victim', 'message', { content: 'for-victim' });
  assert.doesNotMatch(bad.body, /for-victim/);
  const tk = issueStreamTicket({ userId: 'alice' });
  const ok = call(app, 'GET /api/stream', { query: { ticket: tk, userId: 'victim' } });
  ssePushToUser('alice', 'message', { content: 'hi' });
  ssePushToUser('victim', 'message', { content: 'victim-secret' });
  assert.match(ok.body, /"content":"hi"/);
  assert.doesNotMatch(ok.body, /victim-secret/);   // ?userId=victim next to a valid ticket is ignored
  const replay = call(app, 'GET /api/stream', { query: { ticket: tk } });
  assert.equal(replay.code, 401);
});

test('revoked session cannot open a stream', () => {
  const app = mkApp(); streamRoute(app, { isProd: true, isSessionRevoked: (s) => s === 'dead' });
  const res = call(app, 'GET /api/stream', { query: { ticket: issueStreamTicket({ userId: 'a', sid: 'dead' }) } });
  assert.equal(res.code, 401);
});

test('dev mode keeps ?userId= for local testing; prod ticket route needs a login', () => {
  const dev = mkApp(); streamRoute(dev, { isProd: false });
  const lr = call(dev, 'GET /api/stream', { query: { userId: 'local' } });
  ssePushToUser('local', 'message', { content: 'dev-ok' });
  assert.match(lr.body, /dev-ok/);
  const app = mkApp(); streamTicketRoute(app, { isProd: true });
  assert.equal(call(app, 'POST /api/stream/ticket', { user: null }).code, 401);
  const ok = call(app, 'POST /api/stream/ticket', { user: { id: 'bob', sid: 's' } });
  assert.equal(consumeStreamTicket(JSON.parse(ok.body).ticket).userId, 'bob');
});
