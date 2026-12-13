// apply-sherz-card-clean.mjs — run from the project root:  node apply-sherz-card-clean.mjs
// Removes the round orb from the SHERZ menu card (text only: SHERZ + "Your personal thread · always here") and rebalances its padding in Dark and Light.
// Needs apply-sherz-thread.mjs applied first. Every SEARCH must match exactly ONCE or NOTHING is written. Backups: <file>.bak-sherzcard. Refuses to run twice.
import fs from 'node:fs';

const EDITS = [
 {
  "kind": "replace",
  "file": "public/index.html",
  "search": "            <span class=\"mc-orb\" aria-hidden=\"true\"></span>\n            <span class=\"mc-text\"><span class=\"mc-name\">SHERZ</span>",
  "replace": "            <span class=\"mc-text\"><span class=\"mc-name\">SHERZ</span>"
 },
 {
  "kind": "append",
  "file": "public/sherz-modern.css",
  "marker": "SHERZ MENU CARD — text only",
  "text": "\n\n/* ═══ SHERZ MENU CARD — text only (no orb), balanced padding ═══ */\n.menu-companion{ gap:0; padding:13px 16px; }\n.menu-companion .mc-text{ gap:3px; }\n.menu-companion .mc-text .mc-name{ font-size:15px; font-weight:700; letter-spacing:.02em; color:#fff; }\n.menu-companion .mc-text .mc-sub{ font-size:12px; }\nhtml[data-theme=\"light\"] .menu-companion .mc-text .mc-name{ color:var(--text); }\nhtml[data-theme=\"light\"] .menu-companion .mc-text .mc-sub{ color:#4b4f72; }\n/* END sherz menu card */\n"
 }
];

const creates = EDITS.filter((e) => e.kind === 'create'), edits = EDITS.filter((e) => e.kind !== 'create');
let bad = 0; const skipped = [];
for (const c of creates) { if (fs.existsSync(c.file)) { console.error('ALREADY EXISTS (not overwritten): ' + c.file); bad++; } }
const byFile = new Map();
for (const e of edits) { if (!byFile.has(e.file)) byFile.set(e.file, []); byFile.get(e.file).push(e); }
const out = new Map();
for (const [file, list] of byFile) {
  if (!fs.existsSync(file)) { if (list.every((x) => x.optional)) { skipped.push(list[0]); continue; } console.error('MISSING FILE: ' + file); bad++; continue; }
  let txt = fs.readFileSync(file, 'utf8'); const txt0 = txt, sk0 = skipped.length;
  const crlf = txt.includes('\r\n');
  const eol = (s) => (crlf ? s.replace(/\r?\n/g, '\r\n') : s);
  for (const e of list) {
    if (e.kind === 'append') {
      if (txt.includes(e.marker)) { if (e.optional) { skipped.push(e); continue; } console.error(`ALREADY APPLIED in ${file}: ${e.marker.slice(0, 60)}`); bad++; continue; }
      txt = txt.replace(/\s*$/, '') + eol(e.text);
      continue;
    }
    const s = eol(e.search), r = eol(e.replace);
    const n = txt.split(s).length - 1;
    if (n !== 1 && e.optional) { skipped.push(e); continue; }
    if (n !== 1) { console.error(`NOT APPLIED (${n} matches, need exactly 1) in ${file}:\n  ${e.search.split('\n')[0].slice(0, 120)}`); bad++; continue; }
    txt = txt.replace(s, () => r);
  }
  if (list.every((x) => x.optional) && skipped.length > sk0) { for (const x of list) if (!skipped.includes(x)) skipped.push(x); continue; }   // all-or-nothing per optional file
  out.set(file, txt);
}
if (bad) { console.error(`\n${bad} problem(s) — NOTHING was written. Send me this output.`); process.exit(1); }
for (const [file, txt] of out) { fs.copyFileSync(file, file + '.bak-sherzcard'); fs.writeFileSync(file, txt); console.log('patched ' + file); }
for (const c of creates) { fs.mkdirSync(c.file.replace(/[\\/][^\\/]*$/, '') || '.', { recursive: true }); fs.writeFileSync(c.file, c.content); console.log('created ' + c.file); }
if (skipped.length) { console.log('\nSKIPPED (did not match — the feature needs these done by hand):'); for (const m of new Set(skipped.map((x) => x.file + ' → ' + x.manual))) console.log(' - ' + m); }
console.log(`done: ${edits.length} edits in ${out.size} files, ${creates.length} new files`);
