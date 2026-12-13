// apply-sherz-thread.mjs — run from the project root:  node apply-sherz-thread.mjs
// "Companion" → "SHERZ" in the visible UI: menu card (no ∞), no mode pill in the personal thread (pill stays inside Work Spaces/Projects), clickable SHERZ name in the top bar, Brain panel/onboarding/settings labels.
// Internal keys (companion mode, /api/companion, companionProfile, DB) are NOT touched. Every SEARCH must match exactly ONCE or NOTHING is written. Backups: <file>.bak-sherzthread. Refuses to run twice.
import fs from 'node:fs';

const EDITS = [
 {
  "kind": "replace",
  "file": "public/index.html",
  "search": "aria-label=\"Open your Companion thread\">\n            <span class=\"mc-orb\" aria-hidden=\"true\"></span>\n            <span class=\"mc-text\"><span class=\"mc-name\">Companion</span><span id=\"companionSub\" class=\"mc-sub\">Your personal thread · always here</span></span>\n            <span class=\"mc-badge\" aria-hidden=\"true\">∞</span>\n          </button>",
  "replace": "aria-label=\"Open your SHERZ thread\">\n            <span class=\"mc-orb\" aria-hidden=\"true\"></span>\n            <span class=\"mc-text\"><span class=\"mc-name\">SHERZ</span><span id=\"companionSub\" class=\"mc-sub\">Your personal thread · always here</span></span>\n          </button>"
 },
 {
  "kind": "replace",
  "file": "public/index.html",
  "search": "<div class=\"brand-name\">SHERZ</div>",
  "replace": "<div class=\"brand-name\" id=\"brandHome\" role=\"link\" tabindex=\"0\" title=\"Your SHERZ thread\" aria-label=\"SHERZ — back to your personal thread\">SHERZ</div>"
 },
 {
  "kind": "replace",
  "file": "public/index.html",
  "search": "hidden title=\"Companion — your personal thread\"><span class=\"mb-ico\" aria-hidden=\"true\"></span><span id=\"modeBadgeText\" class=\"mb-text\">Companion</span>",
  "replace": "hidden title=\"SHERZ — your personal thread\"><span class=\"mb-ico\" aria-hidden=\"true\"></span><span id=\"modeBadgeText\" class=\"mb-text\">SHERZ</span>"
 },
 {
  "kind": "replace",
  "file": "public/index.html",
  "search": "        badge.hidden = !convSupported;\n",
  "replace": "        badge.hidden = !convSupported || !work;   // personal thread: nothing next to the SHERZ name; the pill shows only inside a Work Space / Project\n"
 },
 {
  "kind": "replace",
  "file": "public/index.html",
  "search": "+ p.title : 'Companion';\n        badge.title = work ? (isSpace ? 'Work Space “' : 'Work mode — project “') + p.title + '”' : 'Companion — your personal thread';",
  "replace": "+ p.title : 'SHERZ';\n        badge.title = work ? (isSpace ? 'Work Space “' : 'Work mode — project “') + p.title + '”' : 'SHERZ — your personal thread';"
 },
 {
  "kind": "replace",
  "file": "public/index.html",
  "search": "|| 'Companion'; }catch(e){ return 'Companion'; } },",
  "replace": "|| 'SHERZ'; }catch(e){ return 'SHERZ'; } },"
 },
 {
  "kind": "replace",
  "file": "public/index.html",
  "search": "    $('companionBtn')?.addEventListener('click', () => { const c = companionConv(); if (c) openConversation(c.id); else closeMenuOnMobile(); });\n",
  "replace": "    $('companionBtn')?.addEventListener('click', () => { const c = companionConv(); if (c) openConversation(c.id); else closeMenuOnMobile(); });\n    { const bh = $('brandHome'); if (bh){   // the SHERZ name in the top bar always takes you back to your personal thread (same action as the menu card)\n      bh.addEventListener('click', () => $('companionBtn')?.click());\n      bh.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' '){ e.preventDefault(); $('companionBtn')?.click(); } });\n    } }\n"
 },
 {
  "kind": "replace",
  "file": "public/index.html",
  "search": "title=\"Auto: violet for Companion, emerald for projects\"",
  "replace": "title=\"Auto: violet for your SHERZ thread, emerald for projects\""
 },
 {
  "kind": "replace",
  "file": "public/index.html",
  "search": "<b id=\"brainThinkingMode\">Casual Companion &amp; Long-Term Memory</b>",
  "replace": "<b id=\"brainThinkingMode\">Personal thread &amp; Long-Term Memory</b>"
 },
 {
  "kind": "replace",
  "file": "public/index.html",
  "search": ": 'Casual Companion & Long-Term Memory';",
  "replace": ": 'Personal thread & Long-Term Memory';"
 },
 {
  "kind": "replace",
  "file": "public/index.html",
  "search": "separate from your Companion thread. Teach it",
  "replace": "separate from your personal SHERZ thread. Teach it"
 },
 {
  "kind": "replace",
  "file": "public/index.html",
  "search": "<button id=\"obCompanion\" class=\"ob-choice\" type=\"button\"><b>Companion</b>",
  "replace": "<button id=\"obCompanion\" class=\"ob-choice\" type=\"button\"><b>SHERZ</b>"
 },
 {
  "kind": "replace",
  "file": "public/index.html",
  "search": "aria-label=\"Companion growth\" hidden>",
  "replace": "aria-label=\"How SHERZ grows\" hidden>",
  "optional": true,
  "manual": "already-renamed or not applied yet: change the visible text \"Companion growth\" to \"How SHERZ grows\" by hand (optional)"
 },
 {
  "kind": "replace",
  "file": "public/index.html",
  "search": "<span class=\"bc-label\">Companion growth</span>",
  "replace": "<span class=\"bc-label\">How SHERZ grows</span>",
  "optional": true,
  "manual": "already-renamed or not applied yet: change the visible text \"Companion growth\" to \"How SHERZ grows\" by hand (optional)"
 },
 {
  "kind": "replace",
  "file": "public/i18n.js",
  "search": "    ['Open your Companion thread', 'Hamroh suhbatini ochish', 'Открыть чат с компаньоном'],",
  "replace": "    ['Open your SHERZ thread', 'SHERZ suhbatini ochish', 'Открыть ваш чат SHERZ'],"
 },
 {
  "kind": "replace",
  "file": "public/i18n.js",
  "search": "    ['Companion — your personal thread', 'Hamroh — sizning shaxsiy suhbatingiz', 'Компаньон — ваш личный чат'],",
  "replace": "    ['SHERZ — your personal thread', 'SHERZ — sizning shaxsiy suhbatingiz', 'SHERZ — ваш личный чат'],"
 },
 {
  "kind": "replace",
  "file": "public/i18n.js",
  "search": "    ['Auto: violet for Companion, emerald for projects', 'Avto: Hamroh uchun binafsha, loyihalar uchun zumrad', 'Авто: фиолетовый для компаньона, изумрудный для проектов'],",
  "replace": "    ['Auto: violet for your SHERZ thread, emerald for projects', 'Avto: SHERZ suhbati uchun binafsha, loyihalar uchun zumrad', 'Авто: фиолетовый для вашего чата SHERZ, изумрудный для проектов'],"
 },
 {
  "kind": "replace",
  "file": "public/i18n.js",
  "search": "    ['Casual Companion & Long-Term Memory', 'Oddiy hamroh va uzoq muddatli xotira', 'Непринуждённый компаньон и долговременная память'],",
  "replace": "    ['Personal thread & Long-Term Memory', 'Shaxsiy suhbat va uzoq muddatli xotira', 'Личный чат и долговременная память'],"
 },
 {
  "kind": "replace",
  "file": "public/i18n.js",
  "search": "    ['This Space has its own role, rules and skills, separate from your Companion thread. Teach it procedures and it will use them when your message matches.', 'Bu maydonning o‘z roli, qoidalari va ko‘nikmalari bor — Hamroh suhbatingizdan alohida. Unga tartib-qoidalarni o‘rgating, xabaringizga mos kelganda ulardan foydalanadi.', 'У этого пространства своя роль, правила и навыки — отдельно от вашего чата с компаньоном. Научите его процедурам, и он будет применять их, когда сообщение подойдёт.'],",
  "replace": "    ['This Space has its own role, rules and skills, separate from your personal SHERZ thread. Teach it procedures and it will use them when your message matches.', 'Bu maydonning o‘z roli, qoidalari va ko‘nikmalari bor — shaxsiy SHERZ suhbatingizdan alohida. Unga tartib-qoidalarni o‘rgating, xabaringizga mos kelganda ulardan foydalanadi.', 'У этого пространства своя роль, правила и навыки — отдельно от вашего личного чата SHERZ. Научите его процедурам, и он будет применять их, когда сообщение подойдёт.'],"
 },
 {
  "kind": "replace",
  "file": "public/i18n.js",
  "optional": true,
  "manual": "optional: rename the \"Companion growth\" translation key to \"How SHERZ grows\"",
  "search": "    ['Companion growth', 'Hamroh o‘sishi', 'Рост компаньона'],",
  "replace": "    ['How SHERZ grows', 'SHERZ qanday o‘sadi', 'Как растёт SHERZ'],"
 },
 {
  "kind": "append",
  "file": "public/sherz-modern.css",
  "marker": "SHERZ IS THE PERSONAL THREAD",
  "text": "\n\n/* ═══ SHERZ IS THE PERSONAL THREAD — no mode pill in personal chat, clickable brand name ═══ */\n.brand-name#brandHome{ cursor:pointer; border-radius:6px; transition:opacity .15s; }\n.brand-name#brandHome:hover{ opacity:.8; }\n.brand-name#brandHome:focus-visible{ outline:2px solid var(--accent, #a78bfa); outline-offset:3px; -webkit-text-fill-color:initial; }\n/* narrow phones: the name stays visible in the personal thread (nothing else sits next to it); inside a Work Space the pill gets the room */\n@media (max-width:400px){ html body:not(.mode-work) .topbar .brand .brand-name{ display:block; } }\n/* END sherz personal thread */\n"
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
for (const [file, txt] of out) { fs.copyFileSync(file, file + '.bak-sherzthread'); fs.writeFileSync(file, txt); console.log('patched ' + file); }
for (const c of creates) { fs.mkdirSync(c.file.replace(/[\\/][^\\/]*$/, '') || '.', { recursive: true }); fs.writeFileSync(c.file, c.content); console.log('created ' + c.file); }
if (skipped.length) { console.log('\nSKIPPED (did not match — the feature needs these done by hand):'); for (const m of new Set(skipped.map((x) => x.file + ' → ' + x.manual))) console.log(' - ' + m); }
console.log(`done: ${edits.length} edits in ${out.size} files, ${creates.length} new files`);
