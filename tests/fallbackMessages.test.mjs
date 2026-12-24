// Static guard on server.js (run from project root): the 25s/90s timeout must NOT use the billing/quota message.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(process.env.SERVER_JS || 'server.js', 'utf8');

test('a separate timeout message exists and is not the quota message', () => {
  const quota = src.match(/const QUOTA_FALLBACK_MSG = "([^"]+)"/)?.[1];
  const timeout = src.match(/const TIMEOUT_FALLBACK_MSG = "([^"]+)"/)?.[1];
  assert.ok(quota && timeout);
  assert.notEqual(quota, timeout);
  assert.doesNotMatch(timeout, /balans|quota|billing|limit/i);
});

test('every awaited withFallbackTimeout(...) call falls back to the timeout message', () => {
  const calls = [...src.matchAll(/await withFallbackTimeout\((?!runWebLookup\()([\s\S]*?)\n\s*\);/g)].map(m => m[1]);
  assert.ok(calls.length >= 1);
  for (const c of calls) {
    assert.match(c, /\{ said: (?:TIMEOUT_FALLBACK_MSG \}|sysMsg\('slow',)/);   // sysMsg('slow') = the same timeout message in the person's language; a web lookup that times out returns null and shows nothing
    assert.doesNotMatch(c, /QUOTA_FALLBACK_MSG/);
  }
});

test('the quota message is only used behind isQuotaOrRateLimitError', () => {
  const lines = src.split(/\r?\n/);
  lines.forEach((l, i) => {
    if (!/QUOTA_FALLBACK_MSG/.test(l) || /const QUOTA_FALLBACK_MSG/.test(l)) return;
    const ctx = lines.slice(Math.max(0, i - 3), i + 1).join('\n');
    assert.match(ctx, /isQuotaOrRateLimitError/, `line ${i + 1} uses the quota message without a 429 check`);
  });
});
