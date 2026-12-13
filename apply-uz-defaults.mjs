// apply-uz-defaults.mjs — run from the project root:  node apply-uz-defaults.mjs
// Removes the remaining hard-coded Uzbek defaults: Wikipedia facts/search answers now use the language of the question,
// the "remember this" language guess no longer falls back to Uzbek, and the wake-word language fallback is English.
// Edits server.js, lib/rememberNote.js, public/wake-word.js.
// Safe by design: every SEARCH must match exactly ONCE (and every CSS block must not exist yet) or NOTHING is written;
// each file is backed up as <file>.bak-uzdef first. To undo: copy the .bak-uzdef files back.
import fs from 'node:fs';

const EDITS = [
 {
  "file": "server.js",
  "search": "import { createGreetingService } from './lib/greeting.js';",
  "replace": "import { createGreetingService, detectLang as detectMsgLang } from './lib/greeting.js';"
 },
 {
  "file": "server.js",
  "search": "async function buildBriefAnswer(query) {\n  // Wiki birinchi\n  const wiki = await wikiSummary(query, 'uz');",
  "replace": "// which Wikipedia to read: the language of the question itself (uz / ru / en); unknown → English. Never a hard-coded Uzbek.\nconst wikiLangOf = (text) => detectMsgLang(text) || 'en';\n\nasync function buildBriefAnswer(query, preferLang = null) {\n  const wl = preferLang || wikiLangOf(query);\n  // Wiki birinchi\n  const wiki = await wikiSummary(query, wl);"
 },
 {
  "file": "server.js",
  "search": "  const rnd = await randomWikiFact('uz');\n  return rnd || null;",
  "replace": "  const rnd = await randomWikiFact(wl);\n  return rnd || null;"
 },
 {
  "file": "server.js",
  "search": "  let factText = null;\n  if (topic) {\n    factText = await wikiSummary(topic, 'uz') || await buildBriefAnswer(`interesting fact about ${topic}`);\n  } else {\n    factText = await randomWikiFact('uz') || await buildBriefAnswer('random interesting fact');\n  }\n  if (!factText) return { said: 'Uzr, hozir fakt topa olmadim.' };",
  "replace": "  const wl = mUz ? 'uz' : 'en';   // the phrase they used decides: \"qiziq fakt ayt\" → Uzbek, \"interesting fact\" → English\n  let factText = null;\n  if (topic) {\n    factText = await wikiSummary(topic, wl) || await buildBriefAnswer(`interesting fact about ${topic}`, wl);\n  } else {\n    factText = await randomWikiFact(wl) || await buildBriefAnswer('random interesting fact', wl);\n  }\n  if (!factText) return { said: wl === 'uz' ? 'Uzr, hozir fakt topa olmadim.' : \"Sorry, I couldn't find a fact right now.\" };"
 },
 {
  "file": "lib/rememberNote.js",
  "search": "export function detectLang(text) {\n  const t = String(text || '');\n  if (/[а-яё]/i.test(t)) return 'ru';\n  if (/\\b(?:remember|this|that|the|and|when|if|you|to|call|before|with|for|is|it|there|hello|hi)\\b/i.test(t) && !/\\b(?:qol|bilan|uchun|va|bu|men|sen|bor|yoq|emas|qil|deb|degan|agar|ham|ga|ni)\\b/i.test(t)) return 'en';\n  return 'uz';\n}\n\n",
  "replace": "export function detectLang(text) {\n  const t = String(text || '');\n  if (/[а-яё]/i.test(t)) return 'ru';\n  // Uzbek cue words or Uzbek function words → Uzbek; anything else (e.g. \"remember: call the dentist at 5\") → English. No silent Uzbek default.\n  if (/eslab\\s*qol|esingda\\s*tut|yodda\\s*tut/i.test(t)) return 'uz';\n  if (/\\b(?:qol|bilan|uchun|va|bu|men|sen|bor|yoq|emas|qil|deb|degan|agar|ham|ga|ni)\\b/i.test(t)) return 'uz';\n  return 'en';\n}\n\n"
 },
 {
  "file": "public/wake-word.js",
  "search": "(window.SherzI18n && window.SherzI18n.lang) || document.documentElement.lang || 'uz';",
  "replace": "(window.SherzI18n && window.SherzI18n.lang) || document.documentElement.lang || 'en';"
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
for (const [file, txt] of out) { fs.copyFileSync(file, file + '.bak-uzdef'); fs.writeFileSync(file, txt); console.log('patched ' + file); }
console.log(`done: ${EDITS.length} edits in ${out.size} files`);
