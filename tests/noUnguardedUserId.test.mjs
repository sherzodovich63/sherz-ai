// Static guard (run from project root): in server.js every `|| 'u1'` dev fallback must sit behind an isProd check,
// so production can never fall back to a shared/forged user id.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test("server.js: no `|| 'u1'` fallback without an isProd guard", () => {
  const lines = readFileSync(process.env.SERVER_JS || 'server.js', 'utf8').split(/\r?\n/);
  const bad = lines.map((l, i) => [i + 1, l.trim()]).filter(([, l]) => /\|\|\s*'u1'/.test(l) && !/isProd/.test(l));
  assert.deepEqual(bad, [], 'unguarded u1 fallback:\n' + bad.map(([n, l]) => `  line ${n}: ${l}`).join('\n'));
});
