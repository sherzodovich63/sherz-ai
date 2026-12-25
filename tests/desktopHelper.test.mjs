import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { createHub } from '../lib/helper/hub.js';
import { helperRouter } from '../routes/helper.js';

const { createHelper, refuseFolder } = createRequire(import.meta.url)('../apps/desktop/src/helper.cjs');
const toolsPath = fileURLToPath(new URL('../helper/fsTools.mjs', import.meta.url));
const until = async (fn, ms = 4000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return; await new Promise((r) => setTimeout(r, 20)); } assert.fail('waited too long'); };

async function boot(t) {
  const hub = createHub({ pollMs: 300 }), app = express(); app.use(express.json()); app.use('/api/helper', helperRouter({ hub }));
  const srv = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dh-'))), folder = path.join(base, 'shared'), dir = path.join(base, 'data');
  fs.mkdirSync(folder); fs.writeFileSync(path.join(folder, 'a.txt'), 'hello'); fs.writeFileSync(path.join(base, 'secret.txt'), 'no');
  const opts = { dir, server: `http://127.0.0.1:${srv.address().port}`, toolsPath, fetch, seal: (s) => Buffer.from(s).toString('base64'), open: (s) => Buffer.from(s, 'base64').toString(), refuse: () => null, sleep: () => new Promise((r) => setTimeout(r, 20)) };
  const h = createHelper(opts); const all = [h];
  t.after(() => { all.forEach((x) => x.stop()); srv.closeAllConnections(); srv.close(); fs.rmSync(base, { recursive: true, force: true }); });
  const connect = async (x = h) => { assert.equal((await x.pick(folder)).ok, true); return x.pair((await hub.createPairCode('u')).code, 'pc'); };
  return { hub, h, opts, all, base, folder, dir, connect };
}

test('connects, works inside the folder only, and writes down what it did without file contents', async (t) => {
  const { hub, h, connect } = await boot(t);
  assert.equal((await connect()).ok, true); await until(() => h.state().online);
  assert.equal((await hub.exec('u', 'files.read', { path: 'a.txt' })).content, 'hello');
  await assert.rejects(hub.exec('u', 'files.read', { path: '../secret.txt' }), /not allowed/);
  const log = fs.readFileSync(h.logFile, 'utf8');
  assert.match(log, /done {5}files\.read a\.txt/); assert.match(log, /refused {2}files\.read/); assert.ok(!log.includes('hello'));
});
test('the page cannot connect without a folder chosen in the system window, and one choice works once', async (t) => {
  const { hub, h, connect } = await boot(t);
  assert.equal((await h.pair((await hub.createPairCode('u')).code)).ok, false);
  await connect(); assert.equal((await h.pair((await hub.createPairCode('u')).code)).error, 'no folder');
  assert.ok(!JSON.stringify(h.state()).includes('shd_'), 'the token is never handed to the page');
});
test('after a restart it reconnects by itself; the token is stored sealed; another server does not get it', async (t) => {
  const { hub, h, opts, all, dir, connect } = await boot(t);
  await connect(); h.stop();
  assert.ok(!fs.readFileSync(path.join(dir, 'helper.json'), 'utf8').includes('shd_'));
  const again = createHelper(opts); all.push(again); await again.init(); await until(() => again.state().online);
  assert.ok((await hub.exec('u', 'files.list', { path: '.' })).entries.length >= 1);
  const other = createHelper({ ...opts, server: 'http://127.0.0.1:1' }); all.push(other); assert.equal((await other.init()).connected, false);
});
test('pause: nothing runs, not even later; resume works again', async (t) => {
  const { hub, h, folder, connect } = await boot(t);
  await connect(); await until(() => h.state().online);
  h.setPaused(true); assert.equal(h.state().online, false);
  await new Promise((r) => setTimeout(r, 400));                                  // the server has let go of the last poll, so the job is queued
  await assert.rejects(hub.exec('u', 'files.write', { path: 'late.txt', content: 'x' }, { timeoutMs: 100 }), /did not answer/);
  h.setPaused(false); await until(() => h.state().online); await new Promise((r) => setTimeout(r, 200));
  assert.equal(fs.existsSync(path.join(folder, 'late.txt')), false, 'a job that timed out must not run after resume');
  assert.equal((await hub.exec('u', 'files.read', { path: 'a.txt' })).content, 'hello');
});
test('disconnect here or from the server removes the stored pairing', async (t) => {
  const { hub, h, dir, connect } = await boot(t);
  const { deviceId } = await connect(); await hub.revoke('u', deviceId); await until(() => !h.state().connected);
  assert.equal(fs.existsSync(path.join(dir, 'helper.json')), false);
  await connect(); h.disconnect(); assert.equal(h.state().connected, false); assert.equal(fs.existsSync(path.join(dir, 'helper.json')), false);
});
test('if the computer cannot encrypt the token, nothing is paired or saved', async (t) => {
  const { hub, opts, all, dir, connect } = await boot(t);
  const h = createHelper({ ...opts, seal: async () => { throw new Error('no key store'); } }); all.push(h);
  const r = await connect(h); assert.equal(r.ok, false); assert.match(r.error, /could not save safely/);
  assert.equal((await hub.list('u')).length, 0); assert.equal(fs.existsSync(path.join(dir, 'helper.json')), false);
});
test('private and oversized folders are refused', () => {
  const home = path.join(os.tmpdir(), 'home', 'me'), sys = path.join(os.tmpdir(), 'Windows'), o = { home, env: { SystemRoot: sys }, userData: path.join(home, 'cfg') };
  for (const f of [path.parse(home).root, path.dirname(home), home]) assert.equal(refuseFolder(f, o), 'home', f);
  for (const f of [sys, path.join(sys, 'System32'), path.join(home, 'AppData', 'x'), path.join(home, '.ssh'), path.join(home, 'cfg')]) assert.equal(refuseFolder(f, o), 'system', f);
  assert.equal(refuseFolder(path.join(home, 'Documents', 'Sherz'), o), null);
});
