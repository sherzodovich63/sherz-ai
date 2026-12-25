import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
const { problemsIn, linkedDeps } = createRequire(import.meta.url)('../desktop/scripts/check-pack.cjs');

test('private files are caught, normal app files are not', () => {
  const bad = ['\\node_modules\\sherz-ai\\server.js', '/x/.env', '/x/.env.local', 'www/index.html.bak-old', 'a/release.keystore'];
  assert.equal(problemsIn(bad).length, bad.length);
  assert.deepEqual(problemsIn(['/src/main.cjs', '/package.json', '/node_modules/electron-updater/out/main.js', 'www/index.html', 'app-update.yml']), []);
});
test('the desktop app never depends on a local folder', () => {
  assert.deepEqual(linkedDeps({ dependencies: { a: '^1.0.0', b: 'file:../..', c: '../x' } }), ['b', 'c']);
  assert.deepEqual(linkedDeps(JSON.parse(fs.readFileSync(new URL('../desktop/package.json', import.meta.url), 'utf8'))), []);
});
