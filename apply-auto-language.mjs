// apply-auto-language.mjs — run from the project root:  node apply-auto-language.mjs
// Language "Auto" no longer falls back to Uzbek: the greeting uses the latest message's language, else the browser/device language, else English.
// Explicit choices (O‘zbek / English / Русский) still override everything. Edits lib/greeting.js, routes/greeting.js, public/index.html (+ updates old test assertions if found).
// Safe by design: every SEARCH must match exactly ONCE (and every CSS block must not exist yet) or NOTHING is written;
// each file is backed up as <file>.bak-autolang first. To undo: copy the .bak-autolang files back.
import fs from 'node:fs';

const EDITS = [
 {
  "file": "lib/greeting.js",
  "search": "export function detectLang(text) {\n  const t = String(text ?? '');\n  if (/[ўқғҳ]/i.test(t)) return 'uz';\n  if (/[а-яё]/i.test(t)) return 'ru';\n  if (/\\b(the|and|you|what|how|are|my|for|with|can|please|hello|remind)\\b/i.test(t)) return 'en';\n  return 'uz';\n}\n",
  "replace": "const UZ_HINTS = /\\b(salom|assalomu|bugun|sen|siz|nima|nega|qanday|qalay|yaxshi|rahmat|bilan|uchun|emas|bor|yo['‘’ʻ`]?q|xo['‘’ʻ`]?sh|kerak|qil\\w*|gapir\\w*|ayt\\w*|bo['‘’ʻ`]?l\\w*|hozir|keyin|juda|lekin|ammo|mening|sening|bizning|qachon|qayer\\w*|haqida|kecha|ertaga|ishlar|ish|kun|men)\\b/gi;\nconst EN_HINTS = /\\b(the|and|you|your|what|how|are|is|am|my|me|for|with|can|please|remind|add|set|make|show|a|an|to|of|in|on|it|i|do|not|this|that|todo|task|tasks|note|today|tomorrow|want|need|have|will|would|about|from|just|thanks|thank)\\b/gi;\n\n/** 'ru' | 'en' | 'uz' from the user's last message, or null when the text carries no reliable language signal\n *  (empty, digits/emoji only, too short or ambiguous). Callers then use the browser language — never a hard-coded Uzbek. */\nexport function detectLang(text) {\n  const t = String(text ?? '').trim();\n  if (!t) return null;\n  if (/[ўқғҳ]/i.test(t)) return 'uz';\n  if (/[а-яё]/i.test(t)) return 'ru';\n  if (!/[a-z]/i.test(t)) return null;\n  const uz = (t.match(UZ_HINTS) || []).length + (/[oOgG][‘’ʻ`'ʼ]/.test(t) ? 2 : 0);\n  const en = (t.match(EN_HINTS) || []).length;\n  if (uz > en) return 'uz';\n  if (en > uz) return 'en';\n  return null;\n}\n"
 },
 {
  "file": "lib/greeting.js",
  "search": "lang ? `Language: write in ${LANG_NAME[lang] || LANG_NAME.uz}, because that is the language the user is using.` : 'Language and script: Uzbek in Latin script.',",
  "replace": "lang ? `Language: write in ${LANG_NAME[lang] || LANG_NAME.en}, because that is the language the user is using.` : 'Language: write in English — there is no signal yet about which language this user speaks.',"
 },
 {
  "file": "lib/greeting.js",
  "search": "export function fallbackGreeting({ hour }) {\n  const g = periodOf(hour) === 'morning' ? 'Hayrli tong' : periodOf(hour) === 'afternoon' ? 'Salom' : 'Xayrli kech';\n  return `${g}.\\nMen shu yerdaman. Xohlasang shunchaki gaplashamiz, xohlasang ish qilamiz.`;\n}\n\n",
  "replace": "export function fallbackGreeting({ hour, lang = null }) {\n  const p = periodOf(hour);\n  if (lang === 'uz') {\n    const g = p === 'morning' ? 'Hayrli tong' : p === 'afternoon' ? 'Salom' : 'Xayrli kech';\n    return `${g}.\\nMen shu yerdaman. Xohlasang shunchaki gaplashamiz, xohlasang ish qilamiz.`;\n  }\n  if (lang === 'ru') {\n    const g = p === 'morning' ? 'Доброе утро' : p === 'afternoon' ? 'Привет' : 'Добрый вечер';\n    return `${g}.\\nЯ здесь. Можем просто поговорить, а можем заняться делами.`;\n  }\n  const g = p === 'morning' ? 'Good morning' : p === 'afternoon' ? 'Hi' : 'Good evening';\n  return `${g}.\\nI'm here. We can just talk, or we can get something done.`;\n}\n\n"
 },
 {
  "file": "lib/greeting.js",
  "search": "async function get({ userId, tz = '', lang = null, force = false } = {}) {",
  "replace": "async function get({ userId, tz = '', lang = null, hint = null, force = false } = {}) {"
 },
 {
  "file": "lib/greeting.js",
  "search": "text: fallbackGreeting(lp), source: 'fallback'",
  "replace": "text: fallbackGreeting({ ...lp, lang: lang || hint }), source: 'fallback'"
 },
 {
  "file": "lib/greeting.js",
  "search": "lang: lang || c.lang, facts: c.facts",
  "replace": "lang: lang || c.lang || hint, facts: c.facts"
 },
 {
  "file": "routes/greeting.js",
  "search": "lang: normalizeLang(req.query?.lang), force:",
  "replace": "lang: normalizeLang(req.query?.lang), hint: normalizeLang(req.query?.hint), force:"
 },
 {
  "file": "public/index.html",
  "search": "    async function fetchFreshIntro(force){",
  "replace": "    // the language SHERZ assumes: the Appearance choice, else the device language (navigator.languages → first of uz / ru / en, otherwise English). Never a hard-coded Uzbek.\n    window.__sherzUiLang = function(){\n      try { const l = window.SherzI18n && window.SherzI18n.lang; if (l === 'uz' || l === 'en' || l === 'ru') return l; } catch(e){}\n      try { const list = (navigator.languages && navigator.languages.length) ? navigator.languages : [navigator.language || '']; for (const x of list){ const c = String(x || '').toLowerCase().slice(0, 2); if (c === 'uz' || c === 'ru' || c === 'en') return c; } } catch(e){}\n      return 'en';\n    };\n    async function fetchFreshIntro(force){"
 },
 {
  "file": "public/index.html",
  "search": "(gl ? '&lang=' + gl : '') + (force ? '&fresh=1' : '')",
  "replace": "(gl ? '&lang=' + gl : '') + '&hint=' + encodeURIComponent(window.__sherzUiLang ? window.__sherzUiLang() : 'en') + (force ? '&fresh=1' : '')"
 },
 {
  "file": "public/index.html",
  "search": "const uiLang = (window.SherzI18n && window.SherzI18n.lang) || 'uz';",
  "replace": "const uiLang = (window.SherzI18n && window.SherzI18n.lang) || (window.__sherzUiLang ? window.__sherzUiLang() : 'en');"
 },
 {
  "file": "public/index.html",
  "search": "const uiL = (window.SherzI18n && window.SherzI18n.lang) || 'uz';",
  "replace": "const uiL = (window.SherzI18n && window.SherzI18n.lang) || (window.__sherzUiLang ? window.__sherzUiLang() : 'en');"
 },
 {
  "file": "public/index.html",
  "search": "lang: () => (window.SherzI18n && window.SherzI18n.lang) || 'uz',",
  "replace": "lang: () => (window.SherzI18n && window.SherzI18n.lang) || (window.__sherzUiLang ? window.__sherzUiLang() : 'en'),"
 },
 {
  "file": "public/index.html",
  "search": "const pool = uiL === 'en' ? INTROS_EN : uiL === 'ru' ? INTROS_RU : INTROS;",
  "replace": "const pool = uiL === 'uz' ? INTROS : uiL === 'ru' ? INTROS_RU : INTROS_EN;"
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
for (const [file, txt] of out) { fs.copyFileSync(file, file + '.bak-autolang'); fs.writeFileSync(file, txt); console.log('patched ' + file); }
// optional: update old test assertions that expected the Uzbek default (only exact single matches; other test files are untouched)
const TEST_EDITS = [
 {
  "search": "assert.equal(detectLang(''), 'uz');",
  "replace": "assert.equal(detectLang(''), null);\n  assert.equal(detectLang('Add a todo: test seven'), 'en');\n  assert.equal(detectLang('12345 :)'), null);"
 },
 {
  "search": "assert.match(buildGreetingPrompt({ ...base }).system, /Uzbek in Latin script/);",
  "replace": "assert.match(buildGreetingPrompt({ ...base }).system, /write in English/);"
 },
 {
  "search": "assert.match(p.system, /Uzbek in Latin script/);",
  "replace": "assert.match(p.system, /write in English/);"
 },
 {
  "search": "assert.match(fallbackGreeting({ hour: 8 }), /^Hayrli tong/); assert.match(fallbackGreeting({ hour: 14 }), /^Salom/); assert.match(fallbackGreeting({ hour: 21 }), /^Xayrli kech/);",
  "replace": "assert.match(fallbackGreeting({ hour: 8, lang: 'uz' }), /^Hayrli tong/); assert.match(fallbackGreeting({ hour: 14, lang: 'uz' }), /^Salom/); assert.match(fallbackGreeting({ hour: 21, lang: 'uz' }), /^Xayrli kech/);\n  assert.match(fallbackGreeting({ hour: 8 }), /^Good morning/); assert.match(fallbackGreeting({ hour: 8, lang: 'ru' }), /^Доброе утро/);"
 },
 {
  "search": "assert.deepEqual(seen[0], { userId: 'user_1', tz: 'Asia/Tashkent', force: true });",
  "replace": "assert.deepEqual(seen[0], { userId: 'user_1', tz: 'Asia/Tashkent', lang: null, hint: null, force: true });"
 }
];
if (fs.existsSync('tests')) {
  for (const f of fs.readdirSync('tests').filter((n) => n.endsWith('.mjs'))) {
    const p = 'tests/' + f; let t = fs.readFileSync(p, 'utf8'), changed = false;
    for (const e of TEST_EDITS) { if (t.split(e.search).length - 1 === 1) { t = t.replace(e.search, () => e.replace); changed = true; } }
    if (changed) { fs.copyFileSync(p, p + '.bak-autolang'); fs.writeFileSync(p, t); console.log('updated test ' + p); }
  }
}
console.log(`done: ${EDITS.length} edits in ${out.size} files`);
