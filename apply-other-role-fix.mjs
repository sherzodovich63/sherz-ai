// apply-other-role-fix.mjs — run from the project root, AFTER apply-other-role.mjs:  node apply-other-role-fix.mjs
// Makes the role grid self-healing: if the role list (the 10 featured roles + field tabs) has not been loaded when the
// "New Work Space" sheet opens, it asks the server again and re-draws the grid, with a "Loading roles…" hint meanwhile.
// It never removes or hides any role card; the "Other" card is still always the last card.
// Files: public/index.html (2 edits), public/i18n.js (1 edit). Every SEARCH must match exactly ONCE or NOTHING is written.
// Backups: <file>.bak-otherfix. To undo: copy them back.
import fs from 'node:fs';

const EDITS = [
 {
  "kind": "replace",
  "file": "public/index.html",
  "search": "spCat = null, spOtherOpen = false;",
  "replace": "spCat = null, spOtherOpen = false, spMetaAt = 0;"
 },
 {
  "kind": "replace",
  "file": "public/index.html",
  "search": "      const hint = $('spRolesHint');\n      if (hint) hint.textContent = !list.length ? 'No matching role. Pick “Other” to describe yours, or describe it above.' :",
  "replace": "      // the role list comes from the server (/api/spaces). If it has not arrived (slow start, a failed first request), ask again instead of showing an empty grid.\n      const noCats = !(spaceMeta.categories || []).length;\n      if (noCats && Date.now() - spMetaAt > 3000){ spMetaAt = Date.now(); refreshSpaces().then(() => { if (!$('spaceModal').hidden && (spaceMeta.categories || []).length) spRenderCats(); }); }\n      const hint = $('spRolesHint');\n      if (hint) hint.textContent = noCats ? 'Loading roles… If nothing appears, check the connection. “Other” works without the list.' : !list.length ? 'No matching role. Pick “Other” to describe yours, or describe it above.' :"
 },
 {
  "kind": "replace",
  "file": "public/i18n.js",
  "search": "    ['Search roles…', 'Rollarni qidirish…', 'Поиск ролей…'],\n",
  "replace": "    ['Loading roles… If nothing appears, check the connection. “Other” works without the list.', 'Rollar yuklanmoqda… Hech narsa chiqmasa, ulanishni tekshiring. “Boshqa” ro‘yxatsiz ham ishlaydi.', 'Загрузка ролей… Если ничего не появилось, проверьте соединение. «Другое» работает и без списка.'],\n    ['Search roles…', 'Rollarni qidirish…', 'Поиск ролей…'],\n"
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
for (const [file, txt] of out) { fs.copyFileSync(file, file + '.bak-otherfix'); fs.writeFileSync(file, txt); console.log('patched ' + file); }
console.log(`done: ${EDITS.length} edits in ${out.size} files`);
