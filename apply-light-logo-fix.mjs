// apply-light-logo-fix.mjs — run from the project root:  node apply-light-logo-fix.mjs
// Light-mode header emblem: the ink-coloured mark is now embedded in index.html (no file to 404 / go stale in the cache), and the "S" fallback is ink-coloured in Light.
// Needs apply-mobile-polish.mjs applied first. Dark mode unchanged. Every SEARCH must match exactly ONCE or NOTHING is written. Backups: <file>.bak-lightlogo. Refuses to run twice.
import fs from 'node:fs';

const EDITS = [
 {
  "kind": "replace",
  "file": "public/index.html",
  "search": "const logoLightImg = new Image(); logoLightImg.src = '/sherz-icon-light.svg';",
  "replace": "const LOGO_LIGHT_SVG = \"<svg width=\\\"283.5\\\" height=\\\"303.6\\\" viewBox=\\\"165.9 146.7 283.5 303.6\\\" id=\\\"Layer_1\\\" xmlns=\\\"http://www.w3.org/2000/svg\\\" version=\\\"1.1\\\"> <defs> <style> .st0 { fill: #1b1f4a; } </style> </defs> <path class=\\\"st0\\\" d=\\\"M359.55,430.53c-22.22,19.4-52.36,25.07-79.62,14.29-9.57-3.78-18.62-8.67-25.99-16.04l-53.94-53.89c-5.41-5.4-10.45-10.22-14.99-16.39-8.36-11.33-14.33-24.17-16.93-38.19-6-32.45,2.37-67.95,25.99-91.47l61.29-61.03c27.94-27.82,75.95-28.31,104.03-.36l58.91,58.64c11.29,11.24,20.54,24.17,25.3,39.45,4.95,15.93,6.87,28.3,5.14,45.26-1.21,11.9-4.89,23.06-9.85,33.75-4.69,10.1-11.54,18.05-19.35,25.87l-59.97,60.12ZM350.25,415.27l55.36-55.22c16.8-16.76,26.72-38.48,25.84-62.48-.41-11.31-2.09-22.29-7.04-32.52-4.76-9.84-10.99-18.55-18.8-26.34l-55.79-55.65c-22.22-22.16-60.76-23.37-82.04-2.22l-57.74,57.37c-11.19,11.12-19.89,23.88-23.41,39.49-6.61,29.29-1.48,57.28,20.12,78.98l57.11,57.36c23.4,23.5,62.57,24.97,86.38,1.23Z\\\"/> <path fill=\\\"none\\\" d=\\\"M350.25,415.27c-23.81,23.74-62.98,22.28-86.38-1.23l-57.11-57.36c-21.6-21.7-26.73-49.69-20.12-78.98,3.52-15.61,12.21-28.37,23.41-39.49l57.74-57.37c21.28-21.15,59.83-19.94,82.04,2.22l55.79,55.65c7.81,7.79,14.04,16.5,18.8,26.34,4.95,10.23,6.62,21.2,7.04,32.52.88,24-9.04,45.72-25.84,62.48l-55.36,55.22ZM265.28,254.7l26.03-25.65c9.1-8.97,22.55-8.48,31.71,0l45.73,42.35c8.03,7.44,12.63,17.2,16.56,27.35l2-1.74,1.34,2.47,1.33-1.76c.39-.52,4.58,2.92,8.22-2.4.05.9.25,1.96,1.03,2.38-.82-16.85-8.84-31.61-20.9-43l-41.37-39.09c-9.05-8.56-20.06-13.43-32.86-12.22-10.26.97-19.82,5.55-27.17,12.87l-27.37,27.28c-15.49,15.44-17.52,43.2,1.51,59.3,15.11,12.78,30.66,24.26,46.32,36.35l14.93,11.52-.28-2.33c-.04-.37,1.26-.67,1.5-.96l3.26-3.88c.75-.9.61-2.64,1.95-3.14,1.57-.58,2.68-.44,5.09-.36-2.52-4.91-6.32-8.88-10.8-12.39l-47.02-36.86c-5.29-4.15-8.39-9.18-8.74-15.97-.41-7.78,2.28-14.47,8.01-20.11ZM254.76,345.57c-9.01-7.88-16.99-15.6-24.86-23.95.03,1.36-.29,2.52-1.06,2.87l-3.72,1.69c-1.8-.74-3.74-.33-4.91,1.03l-2.1-2.66c2.09,9.46,7.34,17.32,14.45,23.78l48.66,44.16c16.9,15.34,42.73,14.58,59.63-.64,6.73-6.07,12.89-12.12,19.01-18.74,20.44-22.14,17.76-57.82-3.03-76.08l-45.5-39.95,1.16,2.7c.4.94-1.99,3.94-2.05,3.95l-1.52.18c-.59,1.49-1.53,2.79-2.88,2.99l-3.1.48-1.09.14c-2.41.32,8.19,10.87,8.92,11.53l31.13,28.24c8.06,7.32,13.31,16.31,13.61,27.61.22,8.25-1.62,17.39-6.76,24.1s-11.09,11.19-16.48,17.01c-5.84,6.3-13.45,9.42-22.04,9.39-6.55-.02-12.05-1.84-16.96-6.13l-38.5-33.7Z\\\"/> <g> <path class=\\\"st0\\\" d=\\\"M265.28,254.7c-5.73,5.64-8.42,12.33-8.01,20.11.35,6.78,3.45,11.82,8.74,15.97l47.02,36.86c4.48,3.51,8.28,7.48,10.8,12.39-2.41-.08-3.52-.22-5.09.36-1.34.5-1.2,2.24-1.95,3.14l-3.26,3.88c-.24.28-1.55.59-1.5.96l.28,2.33-14.93-11.52c-15.66-12.08-31.21-23.56-46.32-36.35-19.03-16.1-17-43.86-1.51-59.3l27.37-27.28c7.34-7.32,16.91-11.91,27.17-12.87,12.8-1.2,23.81,3.67,32.86,12.22l41.37,39.09c12.05,11.39,20.08,26.15,20.9,43-.78-.42-.98-1.48-1.03-2.38-3.64,5.32-7.82,1.89-8.22,2.4l-1.33,1.76-1.34-2.47-2,1.74c-3.94-10.15-8.53-19.91-16.56-27.35l-45.73-42.35c-9.15-8.48-22.61-8.96-31.71,0l-26.03,25.65Z\\\"/> <path class=\\\"st0\\\" d=\\\"M254.76,345.57l38.5,33.7c4.91,4.3,10.41,6.11,16.96,6.13,8.59.03,16.2-3.09,22.04-9.39,5.39-5.82,11.58-10.63,16.48-17.01,5.15-6.7,6.98-15.84,6.76-24.1-.3-11.3-5.55-20.29-13.61-27.61l-31.13-28.24c-.73-.66-11.33-11.21-8.92-11.53l1.09-.14,3.1-.48c1.35-.21,2.29-1.51,2.88-2.99l1.52-.18c.05,0,2.45-3.01,2.05-3.95l-1.16-2.7,45.5,39.95c20.8,18.26,23.47,53.94,3.03,76.08-6.12,6.63-12.27,12.68-19.01,18.74-16.9,15.22-42.73,15.97-59.63.64l-48.66-44.16c-7.11-6.46-12.36-14.33-14.45-23.78l2.1,2.66c1.17-1.37,3.12-1.77,4.91-1.03l3.72-1.69c.77-.35,1.09-1.51,1.06-2.87,7.87,8.34,15.85,16.06,24.86,23.95Z\\\"/> </g> </svg>\";   // inlined: no file request, so it can never 404 or come from a stale cache\n  const logoLightImg = new Image(); logoLightImg.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(LOGO_LIGHT_SVG);"
 },
 {
  "kind": "replace",
  "file": "public/index.html",
  "search": "    ctx.fillStyle = rgba([255,255,255], 0.92 + 0.08 * pulse);\n    ctx.fillText('S', CX, baselineY);",
  "replace": "    ctx.fillStyle = (inHeader && isLightTheme()) ? rgba([27,31,74], 0.95) : rgba([255,255,255], 0.92 + 0.08 * pulse);   // never white-on-white in Light\n    ctx.fillText('S', CX, baselineY);"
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
for (const [file, txt] of out) { fs.copyFileSync(file, file + '.bak-lightlogo'); fs.writeFileSync(file, txt); console.log('patched ' + file); }
for (const c of creates) { fs.mkdirSync(c.file.replace(/[\\/][^\\/]*$/, '') || '.', { recursive: true }); fs.writeFileSync(c.file, c.content); console.log('created ' + c.file); }
if (skipped.length) { console.log('\nSKIPPED (did not match — the feature needs these done by hand):'); for (const m of new Set(skipped.map((x) => x.file + ' → ' + x.manual))) console.log(' - ' + m); }
console.log(`done: ${edits.length} edits in ${out.size} files, ${creates.length} new files`);
