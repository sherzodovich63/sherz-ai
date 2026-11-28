// Run from the project root:  node fix-facts-test.mjs
// Replaces ONE line in tests/factsOwnership.test.mjs (the stale "planted fact is stored under alice / 201" check)
// with the current behaviour: a forged body userId is refused (403) and nothing is stored. Safe to run twice.
import { readFileSync, writeFileSync } from 'node:fs';

const f = 'tests/factsOwnership.test.mjs';
const raw = readFileSync(f, 'utf8');
const crlf = raw.includes('\r\n');
let s = raw.replace(/\r\n/g, '\n');

const OLD = "  assert.equal(planted.code, 201); assert.equal(rows.find((r) => r.key === 'evil').userId, 'alice');";
const NEW = [
  "  assert.equal(planted.code, 403); assert.ok(!rows.some((r) => r.key === 'evil'));   // a body userId that is not yours is refused outright; nothing is stored",
  "  const own = await call(app, 'POST', '/api/facts', 'alice', { key: 'good', value: 'y' });   // no userId in the body → stored under the signed-in person",
  "  assert.equal(own.code, 201); assert.equal(rows.find((r) => r.key === 'good').userId, 'alice');",
].join('\n');

if (s.includes("planted.code, 403")) { console.log('already fixed — nothing to do'); process.exit(0); }
if (s.split(OLD).length !== 2) { console.log('could not find the expected line exactly once — send me: findstr /n "planted" ' + f); process.exit(1); }
writeFileSync(f, (crlf ? (s = s.replace(OLD, NEW)).replace(/\n/g, '\r\n') : s.replace(OLD, NEW)));
console.log('fixed ' + f);
