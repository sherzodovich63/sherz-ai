import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createCompanion } from '../lib/companionGrowth.js';
import { companionRouter } from '../routes/companion.js';

function fakePrisma() { const rows = new Map(); return { fact: { count: async () => 0 }, companionProfile: { findUnique: async ({ where }) => (rows.has(where.userId) ? structuredClone(rows.get(where.userId)) : null), upsert: async ({ where, update, create }) => { rows.set(where.userId, structuredClone(rows.has(where.userId) ? { ...rows.get(where.userId), ...update } : { userId: where.userId, ...create })); } } }; }
async function boot(companion, user = { id: 'u1' }, isProd = true) {
  const app = express(); app.use(express.json()); app.use((req, _res, next) => { req.user = user; next(); });
  app.use('/api/companion', companionRouter({ companion, isProd })); const srv = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
  const base = `http://localhost:${srv.address().port}/api/companion`; const call = async (m, p, b) => { const r = await fetch(base + p, { method: m, headers: { 'content-type': 'application/json' }, body: b ? JSON.stringify(b) : undefined }); return { s: r.status, j: await r.json() }; };
  return { call, close: () => { srv.closeAllConnections?.(); srv.close(); } };
}

test('routes: read, teach, edit, delete, rules, traits — all scoped to the signed-in person', async () => {
  const c = createCompanion({ prisma: fakePrisma(), ttlMs: 0 }); const { call, close } = await boot(c);
  let r = await call('GET', '/'); assert.equal(r.s, 200); assert.equal(r.j.available, true); assert.equal(r.j.stage, 'curious');
  r = await call('POST', '/taught', { title: 'Tea time', steps: ['boil', 'steep 3 min'], trigger: 'afternoon' }); assert.equal(r.j.taught.length, 1); const id = r.j.taught[0].id;
  r = await call('PATCH', '/taught/' + id, { title: 'Tea ritual' }); assert.equal(r.j.taught[0].title, 'Tea ritual');
  r = await call('POST', '/rules', { text: 'Call me Ali' }); assert.equal(r.j.rules.length, 1); const rid = r.j.rules[0].id;
  r = await call('DELETE', '/rules/' + rid); assert.equal(r.j.rules.length, 0);
  r = await call('DELETE', '/taught/' + id); assert.equal(r.j.taught.length, 0);
  r = await call('DELETE', '/taught/' + id); assert.equal(r.s, 404);
  r = await call('POST', '/taught', { title: '  ' }); assert.equal(r.s, 400);
  r = await call('POST', '/rules', { text: '' }); assert.equal(r.s, 400);
  r = await call('DELETE', '/traits/nonsense'); assert.equal(r.s, 404);
  r = await call('POST', '/reset-style'); assert.equal(r.s, 200);
  close();
});

test('routes: another person cannot see or touch these (ids are only looked up inside the caller\'s own profile)', async () => {
  const prisma = fakePrisma(); const c = createCompanion({ prisma, ttlMs: 0 });
  const a = await boot(c, { id: 'alice' }); const b = await boot(c, { id: 'bob' });
  const t = await a.call('POST', '/taught', { title: 'Alice secret', steps: ['x'] }); const id = t.j.taught[0].id;
  assert.equal((await b.call('GET', '/')).j.taught.length, 0);
  assert.equal((await b.call('DELETE', '/taught/' + id)).s, 404); assert.equal((await a.call('GET', '/')).j.taught.length, 1);
  a.close(); b.close();
});

test('routes: not signed in → 401; table missing → { available:false } (the panel just hides itself)', async () => {
  const c = createCompanion({ prisma: fakePrisma() }); const anon = await boot(c, null); assert.equal((await anon.call('GET', '/')).s, 401); anon.close();
  const off = await boot(createCompanion({ prisma: {} })); const r = await off.call('GET', '/'); assert.deepEqual(r.j, { ok: true, available: false }); off.close();
});
