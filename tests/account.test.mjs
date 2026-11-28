// node --test tests/account.test.mjs   (needs: express, jsonwebtoken, bcryptjs, zod — all already in the project)
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import bcrypt from 'bcryptjs';
process.env.JWT_SECRET = 'x'.repeat(48);
const { accountRouter, deleteUserEverything, collectUserData } = await import('../routes/account.js');
const sec = await import('../lib/security.js');
const { signJwt, authRequired } = await import('../middleware/auth.js');
const { fakePrisma } = await import('./fakePrisma.mjs');

const DEV_A = 'deviceAAAAAAAAAAAA1', DEV_B = 'deviceBBBBBBBBBBBB2';
async function boot() {
  const prisma = fakePrisma();
  const app = express(); app.use(express.json());
  app.use('/api/account', accountRouter(prisma));
  app.get('/api/ping', authRequired, (req, res) => res.json({ ok: true, id: req.user.id }));
  const srv = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
  const base = 'http://127.0.0.1:' + srv.address().port;
  const call = async (method, path, { token, body, headers } = {}) => {
    const r = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
    const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch {}
    return { status: r.status, json, text, headers: r.headers };
  };
  return { prisma, call, close: () => { srv.close(); srv.closeAllConnections?.(); } };
}
const mkUser = (prisma, extra = {}) => prisma.user.create({ data: { name: 'Ana', email: 'ana@example.com', ...extra } });
const tokenOf = (u, more = {}) => signJwt({ id: u.id, email: u.email, name: u.name, ...more });

test('age rule: 13+ counts only after the whole birth month has passed', () => {
  const now = new Date(Date.UTC(2026, 10, 17));                                  // 17 Nov 2026
  assert.equal(sec.isOldEnough(2013, 10, 13, now), true);                        // Oct 2013 → certainly 13
  assert.equal(sec.isOldEnough(2013, 11, 13, now), false);                       // Nov 2013 → birthday might be later this month
  assert.equal(sec.isOldEnough(2013, 12, 13, now), false);
  assert.equal(sec.isOldEnough(2010, 1, 13, now), true);
  assert.equal(sec.parseBirth(2027, 1, now), null);                              // future
  assert.equal(sec.parseBirth(1899, 5, now), null);
  assert.equal(sec.parseBirth(2000, 13, now), null);
  assert.equal(sec.parseBirth('abc', 1, now), null);
});

test('wrong-password guard locks after 5 and clears on success', () => {
  sec._resetLoginGuard();
  for (let i = 0; i < 4; i++) sec.recordLoginFail('a@b.c', '1.1.1.1');
  assert.equal(sec.isLoginLocked('a@b.c', '1.1.1.1'), false);
  sec.recordLoginFail('a@b.c', '1.1.1.1');
  assert.equal(sec.isLoginLocked('a@b.c', '1.1.1.1'), true);
  assert.equal(sec.isLoginLocked('a@b.c', '2.2.2.2'), false);                    // another address is not locked
  sec.clearLoginFails('a@b.c', '1.1.1.1');
  assert.equal(sec.isLoginLocked('a@b.c', '1.1.1.1'), false);
  assert.equal(sec.isLoginLocked('a@b.c', '1.1.1.1', Date.now() + 16 * 60000), false);
});

test('session: first device is quiet, a second device raises an alert, token names the device', async () => {
  const { prisma, call, close } = await boot();
  const u = await mkUser(prisma);
  let r = await call('POST', '/api/account/session', { token: tokenOf(u), body: { deviceId: DEV_A, platform: 'android', label: 'Xiaomi' } });
  assert.equal(r.status, 200); assert.equal(r.json.newDevice, true); assert.equal(r.json.needsAge, true);
  const claims = JSON.parse(Buffer.from(r.json.token.split('.')[1], 'base64url').toString());
  assert.equal(claims.did, DEV_A); assert.ok(claims.sid);
  assert.equal(prisma.securityEvent.rows.filter((e) => e.alert).length, 0);
  r = await call('POST', '/api/account/session', { token: tokenOf(u), body: { deviceId: DEV_B, platform: 'web' } });
  assert.equal(r.json.newDevice, true);
  const alerts = prisma.securityEvent.rows.filter((e) => e.alert);
  assert.equal(alerts.length, 1); assert.equal(alerts[0].kind, 'new_device');
  r = await call('POST', '/api/account/session', { token: tokenOf(u), body: { deviceId: DEV_B } });   // same device again → not new
  assert.equal(r.json.newDevice, false);
  assert.equal(prisma.userDevice.rows.length, 2);
  close();
});

test('session rejects guests and bad device ids', async () => {
  const { prisma, call, close } = await boot();
  let r = await call('POST', '/api/account/session', { token: signJwt({ id: 'guest_abc' }), body: { deviceId: DEV_A } });
  assert.equal(r.status, 403);
  const u = await mkUser(prisma);
  r = await call('POST', '/api/account/session', { token: tokenOf(u), body: { deviceId: 'short' } });
  assert.equal(r.status, 400);
  r = await call('POST', '/api/account/session', { body: { deviceId: DEV_A } });
  assert.equal(r.status, 401);
  close();
});

test('signing a device out kills its token; the other device keeps working; self flag is right', async () => {
  const { prisma, call, close } = await boot();
  const u = await mkUser(prisma);
  const a = (await call('POST', '/api/account/session', { token: tokenOf(u), body: { deviceId: DEV_A } })).json.token;
  const b = (await call('POST', '/api/account/session', { token: tokenOf(u), body: { deviceId: DEV_B } })).json.token;
  assert.equal((await call('GET', '/api/ping', { token: a })).status, 200);
  const sec1 = await call('GET', '/api/account/security', { token: b });
  const devA = sec1.json.devices.find((d) => !d.current);
  assert.ok(sec1.json.devices.find((d) => d.current), 'current device is flagged');
  const out = await call('POST', `/api/account/devices/${devA.id}/signout`, { token: b });
  assert.equal(out.json.ok, true); assert.equal(out.json.self, false);
  const dead = await call('GET', '/api/ping', { token: a });
  assert.equal(dead.status, 401); assert.equal(dead.json.code, 'session_revoked');
  assert.equal((await call('GET', '/api/ping', { token: b })).status, 200);
  assert.equal(prisma.userDevice.rows.length, 1);
  assert.ok(prisma.securityEvent.rows.some((e) => e.kind === 'device_signed_out'));
  // a fresh sign-in on the same device works again (new session id)
  const a2 = (await call('POST', '/api/account/session', { token: tokenOf(u), body: { deviceId: DEV_A } })).json.token;
  assert.equal((await call('GET', '/api/ping', { token: a2 })).status, 200);
  assert.equal((await call('GET', '/api/ping', { token: a })).status, 401);        // the old one stays dead
  close();
});

test('sign out all other devices keeps the current one', async () => {
  const { prisma, call, close } = await boot();
  const u = await mkUser(prisma);
  const a = (await call('POST', '/api/account/session', { token: tokenOf(u), body: { deviceId: DEV_A } })).json.token;
  const b = (await call('POST', '/api/account/session', { token: tokenOf(u), body: { deviceId: DEV_B } })).json.token;
  const r = await call('POST', '/api/account/devices/signout-others', { token: b });
  assert.equal(r.json.count, 1);
  assert.equal((await call('GET', '/api/ping', { token: a })).status, 401);
  assert.equal((await call('GET', '/api/ping', { token: b })).status, 200);
  close();
});

test('a person cannot sign out someone else\'s device', async () => {
  const { prisma, call, close } = await boot();
  const u1 = await mkUser(prisma), u2 = await mkUser(prisma, { email: 'bo@example.com' });
  await call('POST', '/api/account/session', { token: tokenOf(u1), body: { deviceId: DEV_A } });
  const t2 = (await call('POST', '/api/account/session', { token: tokenOf(u2), body: { deviceId: DEV_B } })).json.token;
  const devOfU1 = prisma.userDevice.rows.find((d) => d.userId === u1.id);
  const r = await call('POST', `/api/account/devices/${devOfU1.id}/signout`, { token: t2 });
  assert.equal(r.status, 404);
  assert.equal(prisma.userDevice.rows.length, 2);
  close();
});

test('profile: under 13 is refused and nothing is stored; 13+ is saved and logged', async () => {
  const { prisma, call, close } = await boot();
  const now = new Date();
  const y = now.getUTCFullYear();
  const fresh = await mkUser(prisma);
  let r = await call('POST', '/api/account/profile', { token: tokenOf(fresh), body: { name: 'Ana', birthYear: y - 10, birthMonth: 1 } });
  assert.equal(r.status, 403); assert.equal(r.json.code, 'underage');
  assert.equal(r.json.deleted, true);                                              // a brand-new account is removed completely
  assert.equal(prisma.user.rows.length, 0);
  const old = await mkUser(prisma, { email: 'old@example.com', createdAt: new Date(Date.now() - 3 * 86400000) });   // an older account is only refused
  r = await call('POST', '/api/account/profile', { token: tokenOf(old), body: { birthYear: y - 10, birthMonth: 1 } });
  assert.equal(r.status, 403); assert.equal(r.json.deleted, false); assert.equal(prisma.user.rows.length, 1); assert.equal(prisma.user.rows[0].birthYear, undefined);
  await prisma.user.delete({ where: { id: old.id } });
  const u = await mkUser(prisma);
  r = await call('POST', '/api/account/profile', { token: tokenOf(u), body: { birthYear: y - 20, birthMonth: 6 } });
  assert.equal(r.status, 200);
  assert.equal(prisma.user.rows[0].birthYear, y - 20);
  assert.ok(prisma.securityEvent.rows.some((e) => e.kind === 'age_confirmed'));
  r = await call('POST', '/api/account/profile', { token: tokenOf(u), body: { birthYear: y + 1, birthMonth: 6 } });
  assert.equal(r.status, 400);
  close();
});

test('security summary: unseen alerts count, then seen', async () => {
  const { prisma, call, close } = await boot();
  const u = await mkUser(prisma);
  await sec.recordEvent(prisma, u.id, 'login_locked', { alert: true, deviceLabel: 'Chrome' });
  const t = tokenOf(u);
  let r = await call('GET', '/api/account/security', { token: t });
  assert.equal(r.json.unseenAlerts, 1); assert.equal(r.json.events[0].kind, 'login_locked');
  await call('POST', '/api/account/security/seen', { token: t });
  r = await call('GET', '/api/account/security', { token: t });
  assert.equal(r.json.unseenAlerts, 0);
  close();
});

test('export: short-lived link, file download, no password hash; bad/foreign links refused', async () => {
  const { prisma, call, close } = await boot();
  const u = await mkUser(prisma, { passwordHash: await bcrypt.hash('secret-pass-1', 4), googleId: 'g-123' });
  await prisma.message.create({ data: { userId: u.id, role: 'user', text: 'salom' } });
  await prisma.fact.create({ data: { userId: u.id, key: 'note', value: 'likes tea' } });
  const link = await call('GET', '/api/account/export-link', { token: tokenOf(u) });
  assert.equal(link.json.ok, true);
  const dl = await call('GET', link.json.path);
  assert.equal(dl.status, 200);
  assert.match(dl.headers.get('content-disposition'), /attachment; filename="sherz-data-\d{4}-\d{2}-\d{2}\.json"/);
  assert.ok(!dl.text.includes('passwordHash') && !dl.text.includes('g-123'));
  assert.equal(dl.json.messages[0].text, 'salom'); assert.equal(dl.json.facts[0].value, 'likes tea');
  assert.equal(dl.json.account.hasPassword, true);
  assert.ok(prisma.securityEvent.rows.some((e) => e.kind === 'data_export'));
  assert.equal((await call('GET', '/api/account/export/dl?t=garbage')).status, 403);
  assert.equal((await call('GET', '/api/account/export/dl?t=' + encodeURIComponent(tokenOf(u)))).status, 403);          // an ordinary login token is not a download link
  assert.equal((await call('GET', '/api/account/export-link', { token: signJwt({ id: 'guest_1' }) })).status, 403);
  close();
});

test('delete: needs DELETE (+ password if set), removes everything, revokes all sessions', async () => {
  const { prisma, call, close } = await boot();
  const u = await mkUser(prisma, { passwordHash: await bcrypt.hash('secret-pass-1', 4) });
  const other = await mkUser(prisma, { email: 'keep@example.com' });
  const t = (await call('POST', '/api/account/session', { token: tokenOf(u), body: { deviceId: DEV_A } })).json.token;
  for (const m of ['message', 'fact', 'todo', 'reminder', 'userPref', 'journalEntry']) { await prisma[m].create({ data: { userId: u.id } }); await prisma[m].create({ data: { userId: other.id } }); }
  await prisma.voiceClone.create({ data: { userId: u.id, voiceId: 'v123' } });
  assert.equal((await call('POST', '/api/account/delete', { token: t, body: { confirm: 'delete' } })).status, 400);
  assert.equal((await call('POST', '/api/account/delete', { token: t, body: { confirm: 'DELETE' } })).status, 403);           // password required
  assert.equal((await call('POST', '/api/account/delete', { token: t, body: { confirm: 'DELETE', password: 'wrong-wrong' } })).status, 403);
  assert.equal(prisma.user.rows.length, 2);
  const seen = []; const orig = globalThis.fetch; process.env.ELEVENLABS_API_KEY = 'k';
  globalThis.fetch = async (url, opts) => { if (String(url).includes('elevenlabs')) { seen.push([url, opts?.method]); return { ok: true, status: 200 }; } return orig(url, opts); };
  const r = await call('POST', '/api/account/delete', { token: t, body: { confirm: 'DELETE', password: 'secret-pass-1' } });
  globalThis.fetch = orig; delete process.env.ELEVENLABS_API_KEY;
  assert.equal(r.json.ok, true);
  assert.deepEqual(seen, [['https://api.elevenlabs.io/v1/voices/v123', 'DELETE']]);
  assert.equal(prisma.user.rows.length, 1); assert.equal(prisma.user.rows[0].id, other.id);
  for (const m of ['message', 'fact', 'todo', 'reminder', 'userPref', 'journalEntry', 'voiceClone', 'userDevice']) assert.equal(prisma[m].rows.filter((x) => x.userId === u.id).length, 0, m);
  for (const m of ['message', 'fact', 'todo', 'reminder', 'userPref', 'journalEntry']) assert.equal(prisma[m].rows.filter((x) => x.userId === other.id).length, 1, 'kept ' + m);   // another person's data is untouched
  assert.equal((await call('GET', '/api/ping', { token: t })).status, 401);                                                  // the old token is dead
  close();
});

test('delete for a Google-only account needs only the typed word', async () => {
  const { prisma, call, close } = await boot();
  const u = await mkUser(prisma, { googleId: 'g-1' });
  const r = await call('POST', '/api/account/delete', { token: tokenOf(u), body: { confirm: 'DELETE' } });
  assert.equal(r.json.ok, true); assert.equal(prisma.user.rows.length, 0);
  close();
});
