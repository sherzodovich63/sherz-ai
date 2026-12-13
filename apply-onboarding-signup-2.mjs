// apply-onboarding-signup-2.mjs — run from the project root, AFTER apply-onboarding-signup.mjs:  node apply-onboarding-signup-2.mjs
// Connects the welcome step (name + birth month/year) to account-security.js so a new account is asked ONCE:
//  • the welcome's birth month/year is saved to the server (no second "One quick thing" age question on top of it);
//  • a returning account whose server record already has a birth month/year is not welcomed again on a new device;
//  • guests are never asked for an age (the old "guest who finished the welcome" prompt is removed).
// Files: public/index.html (1 edit), public/account-security.js (2 edits). Every SEARCH must match exactly ONCE or NOTHING is written.
// Backups: <file>.bak-onboarding2. To undo: copy them back.
import fs from 'node:fs';

const EDITS = [
 {
  "kind": "replace",
  "file": "public/index.html",
  "search": "      authReady.then(() => {\n        if (!isAuthenticatedUser || get(FLAG)) return;\n",
  "replace": "      authReady.then(async () => {\n        if (!isAuthenticatedUser || get(FLAG)) return;\n        // a returning account (the server already holds its birth month/year) is not welcomed again on a new device\n        const sec = window.SherzSecurity, known = sec && sec.refresh ? await sec.refresh().catch(() => null) : null;\n        if (known && known.birth) { set(FLAG, '1'); return; }\n"
 },
 {
  "kind": "replace",
  "file": "public/account-security.js",
  "search": "      if (LS.get('sherz_onboarded') === '1' && !storedBirth()) await askAge({});",
  "replace": "      /* guests are never asked anything here: the age question belongs to sign-up (the welcome step after sign-in) */"
 },
 {
  "kind": "replace",
  "file": "public/account-security.js",
  "search": "  async function resolveAccountAge() {\n    const local = storedBirth();",
  "replace": "  // The welcome step (name + birth month/year) is the one place a new account is asked. While it is on its way or open, wait for it,\n  // so the person never gets two age questions on top of each other; its answer is then saved to the server just below.\n  const welcomePending = () => LS.get('sherz_onboarded') !== '1' && !storedBirth() && !!$('obOverlay');\n  async function waitForWelcome() {\n    const t0 = Date.now();\n    while (welcomePending()) {\n      const ov = $('obOverlay');\n      if (ov && ov.hidden && Date.now() - t0 > 6000) return;                // it never opened: do not leave the account without an age\n      await new Promise((r) => setTimeout(r, 300));\n    }\n  }\n  async function resolveAccountAge() {\n    await waitForWelcome();\n    if (LS.get('sherz_age_block') === '1') return;\n    const local = storedBirth();"
 }
];

const byFile = new Map();
for (const e of EDITS) { if (!byFile.has(e.file)) byFile.set(e.file, []); byFile.get(e.file).push(e); }
const out = new Map(); let bad = 0;
for (const [file, list] of byFile) {
  if (!fs.existsSync(file)) { console.error('MISSING FILE: ' + file); bad++; continue; }
  let txt = fs.readFileSync(file, 'utf8');
  const crlf = txt.includes('\r\n');
  const eol = (s) => (crlf ? s.replace(/\r?\n/g, '\r\n') : s);
  for (const e of list) {
    if (e.kind === 'append') {
      if (txt.includes(e.marker)) { console.error(`ALREADY APPLIED in ${file}: ${e.marker.slice(0, 60)}`); bad++; continue; }
      txt = txt.replace(/\s*$/, '') + eol(e.text);
      continue;
    }
    const s = eol(e.search), r = eol(e.replace);
    const n = txt.split(s).length - 1;
    if (n !== 1) { console.error(`NOT APPLIED (${n} matches, need exactly 1) in ${file}:\n  ${e.search.split('\n')[0].slice(0, 120)}`); bad++; continue; }
    txt = txt.replace(s, () => r);
  }
  out.set(file, txt);
}
if (bad) { console.error(`\n${bad} problem(s) — NOTHING was written. Send me this output.`); process.exit(1); }
for (const [file, txt] of out) { fs.copyFileSync(file, file + '.bak-onboarding2'); fs.writeFileSync(file, txt); console.log('patched ' + file); }
console.log(`done: ${EDITS.length} edits in ${out.size} files`);
