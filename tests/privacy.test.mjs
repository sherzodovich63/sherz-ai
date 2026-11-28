import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { privacyRouter } from '../routes/privacy.js';

function boot(prisma) {
  const app = express();
  app.use('/api/privacy', privacyRouter({ prisma, verifyToken: (t) => (t === 'good' ? { id: 'u1' } : null), now: () => new Date('2026-01-01T00:00:00Z') }));
  return new Promise((r) => { const s = app.listen(0, () => r({ s, url: `http://127.0.0.1:${s.address().port}` })); });
}
const fake = () => {
  const calls = [];
  return { calls, fact: { deleteMany: async (a) => { calls.push(['fact.deleteMany', a]); return { count: 3 }; }, findMany: async (a) => { calls.push(['fact.findMany', a]); return [{ id: 'f1', key: 'pref:tea', value: 'green' }]; } },
    user: { findUnique: async () => ({ id: 'u1', name: 'A', email: 'a@x', createdAt: 'd' }) },
    conversation: { findMany: async () => [{ id: 'c1' }] }, message: { findMany: async () => [{ id: 'm1', text: 'hi' }] },
    voiceClone: { findUnique: async (a) => { calls.push(['vc', a]); return { name: 'Me', status: 'ready' }; } } };
};
test('needs a signed-in person', async () => {
  const { s, url } = await boot(fake());
  assert.equal((await fetch(url + '/api/privacy/memories', { method: 'DELETE' })).status, 401);
  assert.equal((await fetch(url + '/api/privacy/export')).status, 401); s.close();
});
test('delete memories only touches the caller', async () => {
  const p = fake(); const { s, url } = await boot(p);
  const r = await fetch(url + '/api/privacy/memories', { method: 'DELETE', headers: { Authorization: 'Bearer good' } }); const j = await r.json();
  assert.deepEqual(j, { ok: true, deleted: 3 }); assert.deepEqual(p.calls[0], ['fact.deleteMany', { where: { userId: 'u1' } }]); s.close();
});
test('export is a download with no secrets', async () => {
  const p = fake(); const { s, url } = await boot(p);
  const r = await fetch(url + '/api/privacy/export', { headers: { Authorization: 'Bearer good' } });
  assert.match(r.headers.get('content-disposition'), /sherz-my-data\.json/);
  const j = JSON.parse(await r.text());
  assert.equal(j.exportedAt, '2026-01-01T00:00:00.000Z'); assert.equal(j.memories.length, 1); assert.equal(j.customVoice.name, 'Me');
  const sel = p.calls.find((c) => c[0] === 'vc')[1].select; assert.ok(!sel.voiceId && !sel.ipHash);
  assert.ok(!JSON.stringify(j).includes('passwordHash')); s.close();
});
test('works when models are missing', async () => {
  const { s, url } = await boot({}); const r = await fetch(url + '/api/privacy/memories', { method: 'DELETE', headers: { Authorization: 'Bearer good' } });
  assert.deepEqual(await r.json(), { ok: true, deleted: 0 }); s.close();
});
