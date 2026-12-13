// apply-onboarding-signup.mjs — run from the project root:  node apply-onboarding-signup.mjs
// The "Welcome to SHERZ" modal (name + birth month/year) no longer opens for guests. A first-time visitor lands straight in the app.
// It now opens once, right after the person has an ACCOUNT (sign-up / sign-in), and only if this browser has not completed it before.
// File: public/index.html (2 edits, inside the onboarding script). Every SEARCH must match exactly ONCE or NOTHING is written.
// Backup: public/index.html.bak-onboarding. To undo: copy it back.
import fs from 'node:fs';

const EDITS = [
 {
  "kind": "replace",
  "file": "public/index.html",
  "search": "    (function onboarding(){   // first-run welcome: optional name (saved as a memory) → Companion or Work Space; shown once",
  "replace": "    (function onboarding(){   // welcome after SIGN-UP / sign-in only (never for guests): optional name (saved as a memory) + birth month/year (13+) → Companion or Work Space; shown once"
 },
 {
  "kind": "replace",
  "file": "public/index.html",
  "search": "      setTimeout(() => { if (get(FLAG)) return; ov.hidden = false; document.addEventListener('keydown', onKey, true); inp.focus(); }, 900);",
  "replace": "      // Guests go straight into the app: no questionnaire. The welcome (name + birth month/year) appears only once the person has an account,\n      // i.e. right after they sign up / sign in. authReady settles who this is (account vs guest) before anything is shown.\n      authReady.then(() => {\n        if (!isAuthenticatedUser || get(FLAG)) return;\n        try { const n = localStorage.getItem('sherz_user_name'); if (n && !inp.value) inp.value = String(n).slice(0, 40); } catch {}   // already known from the account: pre-filled, still editable\n        setTimeout(() => { if (get(FLAG) || !isAuthenticatedUser) return; ov.hidden = false; document.addEventListener('keydown', onKey, true); inp.focus(); }, 600);\n      }).catch(() => {});"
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
for (const [file, txt] of out) { fs.copyFileSync(file, file + '.bak-onboarding'); fs.writeFileSync(file, txt); console.log('patched ' + file); }
console.log(`done: ${EDITS.length} edits in ${out.size} files`);
