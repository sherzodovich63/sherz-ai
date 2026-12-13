// apply-brain-textpill.mjs — run from the project root:  node apply-brain-textpill.mjs
// Makes the Brain button in the top bar a clean text-only pill (removes the icon image) on desktop and mobile,
// with a clear open state. Changes 1 line in public/index.html + appends one CSS block to public/sherz-modern.css.
// Safe by design: every SEARCH must match exactly ONCE (and every CSS block must not exist yet) or NOTHING is written;
// each file is backed up as <file>.bak-brainpill first. To undo: copy the .bak-brainpill files back.
import fs from 'node:fs';

const EDITS = [
 {
  "kind": "replace",
  "file": "public/index.html",
  "search": "<img class=\"bb-img\" src=\"/sherz-brain.png\" alt=\"\" width=\"28\" height=\"28\" decoding=\"async\" draggable=\"false\">\n            <span class=\"bb-text\">Brain</span>",
  "replace": "<span class=\"bb-text\">Brain</span>"
 },
 {
  "kind": "append",
  "file": "public/sherz-modern.css",
  "marker": "BRAIN BUTTON — clean text-only pill",
  "text": "\n\n/* ═══ BRAIN BUTTON — clean text-only pill (no icon), desktop + mobile ═══ */\nhtml #btnBrainPanel{ width:auto; min-width:0; height:36px; min-height:36px; padding:0 15px; gap:0; border-radius:999px; justify-content:center; align-items:center; white-space:nowrap; line-height:1; font-size:13.5px; flex:none; }\nhtml #btnBrainPanel .bb-text{ display:inline !important; white-space:nowrap; }\nhtml #btnBrainPanel .bb-img, html #btnBrainPanel .bb-ico, html #btnBrainPanel .bb-chev{ display:none !important; }   /* icon + arrow glyph hidden; #brainLabel stays in the DOM for the existing script */\n/* open state: clearly \"on\" without an icon */\nhtml #btnBrainPanel[aria-expanded=\"true\"]{ color:#fff; border-color:rgb(var(--brain-rgb)); background:linear-gradient(135deg, rgba(var(--brain-rgb),.50), rgba(var(--brain-rgb),.26)); box-shadow:0 0 0 2px rgba(var(--brain-rgb),.30), 0 0 24px rgba(var(--brain-rgb),.55), inset 0 1px 0 rgba(255,255,255,.22); }\nhtml[data-theme=\"light\"] #btnBrainPanel[aria-expanded=\"true\"]{ color:#1d1840; background:linear-gradient(135deg, rgba(var(--brain-rgb),.34), rgba(var(--brain-rgb),.16)); box-shadow:0 0 0 2px rgba(var(--brain-rgb),.26), 0 4px 16px rgba(var(--brain-rgb),.35), inset 0 1px 0 #fff; }\n@media (max-width:768px){\n  html #btnBrainPanel{ height:var(--tap, 44px); min-height:var(--tap, 44px); min-width:0; width:auto; padding:0 13px; font-size:13px; border-radius:999px; }\n  html .top-actions{ gap:6px; }\n}\n@media (max-width:400px){\n  html #btnBrainPanel{ padding:0 11px; font-size:12.5px; }\n}\n/* END brain button */\n"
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
for (const [file, txt] of out) { fs.copyFileSync(file, file + '.bak-brainpill'); fs.writeFileSync(file, txt); console.log('patched ' + file); }
console.log(`done: ${EDITS.length} edits in ${out.size} files`);
