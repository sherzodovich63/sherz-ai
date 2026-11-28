// apply-server-patch.mjs — applies the account-safety + reminder/stream edits to YOUR server.js.
//   node apply-server-patch.mjs [path\to\server.js]
// Safe by design: all-or-nothing. Makes a backup first, skips edits that are already in,
// stops without changing anything if a piece of your file does not match, and refuses to
// write a file that does not pass a syntax check.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const target = path.resolve(process.argv[2] || 'server.js');
const EDITS = JSON.parse(fs.readFileSync(path.join(here, 'patch_edits.json'), 'utf8'));
if (!fs.existsSync(target)) { console.error('Cannot find ' + target + '\nRun this from your project folder, or pass the path to server.js.'); process.exit(1); }

let src = fs.readFileSync(target, 'utf8');
const crlf = src.includes('\r\n');
if (crlf) src = src.replace(/\r\n/g, '\n');
const report = [];

for (const e of EDITS) {
  if (src.includes(e.marker)) { report.push(['already in', e.title]); continue; }
  if (e.kind === 'literal') {
    const n = src.split(e.search).length - 1;
    if (n !== 1) fail(e.title, n === 0 ? 'the original line was not found' : 'the original line appears ' + n + ' times');
    src = src.replace(e.search, () => e.replace);
  } else if (e.kind === 'regex') {
    const m = new RegExp(e.pattern).exec(src);
    if (!m) fail(e.title, 'the original line was not found');
    src = src.slice(0, m.index) + e.replace + src.slice(m.index + m[0].length);
  } else if (e.kind === 'region') {
    const a = src.indexOf(e.start);
    if (a < 0 || src.indexOf(e.start, a + 1) >= 0) fail(e.title, 'start of the block "' + e.start + '" not found exactly once');
    const b = src.indexOf(e.endAfter, a);
    if (b < 0) fail(e.title, 'end of the block not found');
    const c = src.indexOf(e.close, b);
    if (c < 0) fail(e.title, 'closing line of the block not found');
    src = src.slice(0, a) + e.replace + src.slice(c + e.close.length);
  }
  report.push(['applied', e.title]);
}

// syntax check before anything is written
const tmp = path.join(path.dirname(target), '.server.check.mjs');
fs.writeFileSync(tmp, src);
const chk = spawnSync(process.execPath, ['--check', tmp], { encoding: 'utf8' });
fs.rmSync(tmp, { force: true });
if (chk.status !== 0) { console.error('The patched file did not pass the syntax check, so NOTHING was changed.\n' + chk.stderr); process.exit(1); }

const changed = report.some(([s]) => s === 'applied');
if (changed) {
  const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 16);
  const bak = target + '.bak-' + stamp;
  fs.copyFileSync(target, bak);
  fs.writeFileSync(target, crlf ? src.replace(/\n/g, '\r\n') : src);
  console.log('Backup saved: ' + bak);
}
for (const [s, t] of report) console.log((s === 'applied' ? '  ✔ applied    ' : '  · already in ') + t);
console.log(changed ? '\nDone. server.js passes the syntax check. Now run:  npx prisma db push  &&  npx prisma generate  — then restart the server.' : '\nNothing to do: every edit was already in server.js.');

function fail(title, why) {
  console.error('\nSTOPPED — nothing was changed.\nEdit: ' + title + '\nProblem: ' + why + '\nSend me this message and your server.js and I will adjust the patch.');
  process.exit(1);
}
