// apply-greeting-lang.mjs — run from the project root:  node apply-greeting-lang.mjs
// Makes the opening line follow the chosen language and sound personal instead of generic.
// Safe by design: every SEARCH must match exactly ONCE or NOTHING is written; each file is backed up as <file>.bak-greeting-lang first.
import fs from 'node:fs';

const EDITS = [
 {
  "file": "routes/greeting.js",
  "search": "import { Router } from 'express';",
  "replace": "import { Router } from 'express';\nimport { normalizeLang } from '../lib/locale.js';"
 },
 {
  "file": "routes/greeting.js",
  "search": "const out = await service.get({ userId, tz, force: req.query?.fresh === '1' });",
  "replace": "const out = await service.get({ userId, tz, lang: normalizeLang(req.query?.lang), force: req.query?.fresh === '1' });"
 },
 {
  "file": "lib/greeting.js",
  "search": "because that is the language of the user's last message.`",
  "replace": "because that is the language the user is using.`"
 },
 {
  "file": "lib/greeting.js",
  "search": "    'It must sound different from a template: let the time of day or the day of the week shape it when that is natural (do not announce the time like a clock).',",
  "replace": "    'It must sound different from a template: let the time of day or the day of the week shape it when that is natural (do not announce the time like a clock).',\n    'Make it about THEM, not about the world: never open with a general-knowledge, historical or philosophical question (for example how people measured time, or what time means). Prefer what you actually know about them (what they last talked about, something you remember), or simply their day.',"
 },
 {
  "file": "lib/greeting.js",
  "search": "export function buildGreetingPrompt(",
  "replace": "const PERSONAL_DIRECTIVE = 'Open like a friend who remembers: pick ONE concrete thing from what you know about them (what they were last talking about, or one remembered detail) and ask one easy, specific question about it, or follow up on it. Sound natural and light. If what you know is heavy or sensitive, skip it and just ask about their day. Do not use stock phrases.';\n\nexport function buildGreetingPrompt("
 },
 {
  "file": "lib/greeting.js",
  "search": "intent === 'support' ? SUPPORT_DIRECTIVE : CHECKIN_DIRECTIVE;",
  "replace": "intent === 'support' ? SUPPORT_DIRECTIVE : (lastHint || facts.length) ? PERSONAL_DIRECTIVE : CHECKIN_DIRECTIVE;"
 },
 {
  "file": "lib/greeting.js",
  "search": "async function get({ userId, tz = '', force = false } = {}) {",
  "replace": "async function get({ userId, tz = '', lang = null, force = false } = {}) {"
 },
 {
  "file": "lib/greeting.js",
  "search": "config: { curiosityRate: 0.85 }",
  "replace": "config: { curiosityRate: (c.lastHint || c.facts.length) ? 0.15 : 0.3 }"
 },
 {
  "file": "lib/greeting.js",
  "search": "lastHint: c.lastHint, lang: c.lang, facts: c.facts",
  "replace": "lastHint: c.lastHint, lang: lang || c.lang, facts: c.facts"
 },
 {
  "file": "public/index.html",
  "search": "    async function fetchFreshIntro(){",
  "replace": "    async function fetchFreshIntro(force){"
 },
 {
  "file": "public/index.html",
  "search": "        const r = await fetchWithAuth(apiUrl('/api/greeting?tz=' + encodeURIComponent(tz)), { signal: ctl.signal });",
  "replace": "        // an explicit language choice in Appearance decides the opening's language; \"Auto\" lets the server follow what the user last wrote\n        let pref = ''; try { const b = document.querySelector('[data-lang-pref][aria-checked=\"true\"]'); pref = (b && b.dataset.langPref) || ''; } catch(e){}\n        const gl = (pref === 'uz' || pref === 'en' || pref === 'ru') ? pref : '';\n        const r = await fetchWithAuth(apiUrl('/api/greeting?tz=' + encodeURIComponent(tz) + (gl ? '&lang=' + gl : '') + (force ? '&fresh=1' : '')), { signal: ctl.signal });"
 },
 {
  "file": "public/index.html",
  "search": "    async function runIntroIfEmpty(){",
  "replace": "    async function runIntroIfEmpty(force){"
 },
 {
  "file": "public/index.html",
  "search": "await Promise.all([fetchFreshIntro(), sleep(420 + Math.floor(Math.random()*260))]);",
  "replace": "await Promise.all([fetchFreshIntro(force), sleep(420 + Math.floor(Math.random()*260))]);"
 },
 {
  "file": "public/index.html",
  "search": "      // ✅ tabiiy chiplar (robot emas)",
  "replace": "      // offline fallbacks in the other two languages (used only when the server cannot write a fresh opening)\n      const gE = h < 11 ? \"Good morning\" : h < 18 ? \"Hey\" : \"Good evening\";\n      const INTROS_EN = [\n        `${gE} 🙂\\nI'm here. How's your day going so far?`,\n        `${gE}.\\nWhat's on your mind right now?`,\n        `${gE} 👋\\nAnything you want to talk through, or shall we just get something done?`,\n        `${gE}.\\nTell me one thing about today — good or bad.`,\n        `${gE} 🙂\\nWhat should we start with?`\n      ];\n      const gR = h < 11 ? \"Доброе утро\" : h < 18 ? \"Привет\" : \"Добрый вечер\";\n      const INTROS_RU = [\n        `${gR} 🙂\\nЯ здесь. Как проходит твой день?`,\n        `${gR}.\\nЧто у тебя сейчас на уме?`,\n        `${gR} 👋\\nПоговорим о чём-нибудь или займёмся делом?`,\n        `${gR}.\\nРасскажи одну вещь про сегодня — хорошую или не очень.`,\n        `${gR} 🙂\\nС чего начнём?`\n      ];\n\n      // ✅ tabiiy chiplar (robot emas)"
 },
 {
  "file": "public/index.html",
  "search": "      const introText = fresh || INTROS[Math.floor(Math.random() * INTROS.length)];",
  "replace": "      const uiL = (window.SherzI18n && window.SherzI18n.lang) || 'uz';\n      const pool = uiL === 'en' ? INTROS_EN : uiL === 'ru' ? INTROS_RU : INTROS;\n      const introText = fresh || pool[Math.floor(Math.random() * pool.length)];"
 },
 {
  "file": "public/index.html",
  "search": "      await addAiTypewriter(introText, { suggestions });",
  "replace": "      await addAiTypewriter(introText, { suggestions });\n      try { const bs = Array.from(feed.children).filter(el => el.classList && el.classList.contains('bubble')); if (bs.length === 1) bs[0].dataset.intro = '1'; } catch(e){}   // lets a language switch redo the opening while it is still the only thing in the chat"
 },
 {
  "file": "public/index.html",
  "search": "    // =========================\n    // ✅ TTS playback (hands-free Step 1)",
  "replace": "    // ✅ Switching the language in Appearance redoes the opening while it is still the only thing in an empty chat\n    let _introLangTimer = null;\n    document.addEventListener('click', (e) => {\n      try {\n        if (!e.target || !e.target.closest || !e.target.closest('[data-lang-pref]')) return;\n        clearTimeout(_introLangTimer);\n        _introLangTimer = setTimeout(() => {\n          const bs = Array.from(feed.children).filter(el => el.classList && el.classList.contains('bubble'));\n          if (bs.length !== 1 || bs[0].dataset.intro !== '1') return;\n          bs[0].remove();\n          runIntroIfEmpty(true);\n        }, 350);\n      } catch(_) {}\n    });\n\n    // =========================\n    // ✅ TTS playback (hands-free Step 1)"
 }
];

const byFile = new Map();
for (const e of EDITS) { if (!byFile.has(e.file)) byFile.set(e.file, []); byFile.get(e.file).push(e); }

const out = new Map();
let bad = 0;
for (const [file, list] of byFile) {
  if (!fs.existsSync(file)) { console.error('MISSING FILE: ' + file); bad++; continue; }
  let txt = fs.readFileSync(file, 'utf8');
  const crlf = txt.includes('\r\n');
  const eol = (s) => (crlf ? s.replace(/\r?\n/g, '\r\n') : s);
  for (const e of list) {
    const s = eol(e.search), r = eol(e.replace);
    const n = txt.split(s).length - 1;
    if (n !== 1) { console.error(`NOT APPLIED (${n} matches, need exactly 1) in ${file}:\n  ${e.search.split('\n')[0].slice(0, 110)}`); bad++; continue; }
    txt = txt.replace(s, () => r);
  }
  out.set(file, txt);
}
if (bad) { console.error(`\n${bad} problem(s) — NOTHING was written. Send me this output.`); process.exit(1); }
for (const [file, txt] of out) { fs.copyFileSync(file, file + '.bak-greeting-lang'); fs.writeFileSync(file, txt); console.log('patched ' + file); }
console.log(`done: ${EDITS.length} edits in ${out.size} files`);
