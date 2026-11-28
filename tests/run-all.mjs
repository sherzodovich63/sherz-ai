import { readdirSync, statSync } from 'node:fs';
import { join, relative, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const testsDir = join(root, 'tests');

// Skipped on purpose (optional or retired). Add a pattern here instead of deleting a test.
const SKIP = [
  /[\\/]fe[\\/]/,                 // browser tests, need playwright-core
  /apply_week2/,                  // retired installer tests
  /integration\.test\.mjs$/,      // needs missing tests/helpers/tree.mjs
  /[\\/]lang\.test\.mjs$/,        // needs missing tools/lang_eval.mjs
  /memoryTrust\.test\.mjs$/,      // memory-trust patch never applied
]; 

function walk(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules') continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else if (/\.test\.(mjs|js)$/.test(name)) out.push(p);
  }
  return out;
}

const all = walk(testsDir).sort();
const skipped = all.filter((f) => SKIP.some((re) => re.test(f)));
const files = all.filter((f) => !skipped.includes(f));

console.log(`Running ${files.length} test files, skipping ${skipped.length}:`);
for (const f of skipped) console.log('  skip ' + relative(root, f));

const r = spawnSync(process.execPath, ['--test', '--test-force-exit', ...files], { stdio: 'inherit', cwd: root });
process.exit(r.status ?? 1);