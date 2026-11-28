// Run from the project root:  node fix-test-paths.mjs
// Fixes the Windows "C:\C:\Users\..." path bug in 3 test files: `new URL(..., import.meta.url).pathname`
// becomes `fileURLToPath(new URL(..., import.meta.url))`. Only those expressions change. Safe to run twice. Backups: <file>.orig
import { readFileSync, writeFileSync, copyFileSync, existsSync } from 'node:fs';

const FILES = ['tests/factsOwnership.test.mjs', 'tests/memoryTrust.test.mjs', 'tests/voice.test.mjs'];
const RE = /(new URL\([^()]*import\.meta\.url\))\.pathname/g;

for (const f of FILES) {
  if (!existsSync(f)) { console.log(`skip   ${f} (not found)`); continue; }
  const raw = readFileSync(f, 'utf8');
  const crlf = raw.includes('\r\n');
  let s = raw.replace(/\r\n/g, '\n');
  const n = (s.match(RE) || []).length;
  if (!n) { console.log(`ok     ${f} (nothing to change)`); continue; }
  s = s.replace(RE, 'fileURLToPath($1)');
  if (!/\bfileURLToPath\b[^\n]*from|import[^\n]*\bfileURLToPath\b/.test(s.replace(/fileURLToPath\(new URL/g, ''))) {
    s = "import { fileURLToPath } from 'node:url';\n" + s;
  }
  if (!existsSync(f + '.orig')) copyFileSync(f, f + '.orig');
  writeFileSync(f, crlf ? s.replace(/\n/g, '\r\n') : s);
  console.log(`fixed  ${f} (${n} place${n > 1 ? 's' : ''})`);
}
