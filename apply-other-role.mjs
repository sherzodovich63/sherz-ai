// apply-other-role.mjs — run from the project root:  node apply-other-role.mjs
// Adds an "Other" (custom role) card at the END of the Work Space role grid (always visible, through search and field filters).
// Clicking it opens an inline form: role / profession title + what you do. "Build my role" uses the existing /api/spaces/generate
// route to draft the role, then fills the normal Name / Role / Instructions / Work style fields so you review before creating.
// If AI is unavailable it falls back to your own words. No server or database change.
// Files: public/index.html (6 edits), public/i18n.js (1 edit), public/sherz-modern.css (1 appended block).
// Safe by design: every SEARCH must match exactly ONCE (and the CSS block must not exist yet) or NOTHING is written;
// each file is backed up as <file>.bak-otherrole first. To undo: copy the .bak-otherrole files back.
import fs from 'node:fs';

const EDITS = [
 {
  "kind": "replace",
  "file": "public/index.html",
  "search": "        <div id=\"spRolesHint\" class=\"rp-hint\" role=\"status\" aria-live=\"polite\"></div>\n",
  "replace": "        <div id=\"spRolesHint\" class=\"rp-hint\" role=\"status\" aria-live=\"polite\"></div>\n        <section id=\"spOther\" class=\"sp-other-box\" hidden aria-labelledby=\"spOtherHead\">\n          <div id=\"spOtherHead\" class=\"sp-label\">Your own role</div>\n          <label class=\"sp-label\" for=\"spOtherTitle\">Role / profession title</label>\n          <input id=\"spOtherTitle\" class=\"pf-input\" maxlength=\"60\" placeholder=\"e.g. Customs broker, Amazon seller, Architect\" autocomplete=\"off\" spellcheck=\"false\">\n          <label class=\"sp-label\" for=\"spOtherDo\">What do you do? <span class=\"pf-opt\">responsibilities, tools, rules</span></label>\n          <textarea id=\"spOtherDo\" class=\"pf-input sp-ta\" maxlength=\"235\" rows=\"3\" placeholder=\"Your daily tasks, tools you use, rules you follow, who you work with…\"></textarea>\n          <div class=\"sp-other-actions\"><button id=\"spOtherBuild\" class=\"sp-gen-btn\" type=\"button\">✨ Build my role</button></div>\n          <div id=\"spOtherNote\" class=\"sp-note\" role=\"status\" aria-live=\"polite\"></div>\n        </section>\n"
 },
 {
  "kind": "replace",
  "file": "public/index.html",
  "search": "let spDraft = { preset: 'blank', icon: 'briefcase', color: 'violet' }, spCat = null;",
  "replace": "let spDraft = { preset: 'blank', icon: 'briefcase', color: 'violet' }, spCat = null, spOtherOpen = false;"
 },
 {
  "kind": "replace",
  "file": "public/index.html",
  "search": "      const hint = $('spRolesHint');\n      if (hint) hint.textContent = !list.length ? 'No matching role. Describe your role above and SHERZ will build it for you.' : (!q && spCat === 'all') ? 'Featured roles. Search, or choose a field, to see more. You can also describe any role above.' : '';",
  "replace": "      // \"Other\": always the LAST card, whatever the search or field filter shows, so a profession that is not listed is never a dead end.\n      if (!SP_SVG.other) SP_SVG.other = '<path d=\"M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z\"/><path d=\"M20 3v4\"/><path d=\"M22 5h-4\"/><path d=\"M4 17v2\"/><path d=\"M5 18H3\"/>';\n      {\n        const ob = document.createElement('button'); ob.type = 'button'; ob.id = 'spOtherCard'; ob.className = 'sp-role sp-other sp-violet' + (spOtherOpen ? ' on' : ''); ob.dataset.role = '__other';\n        ob.setAttribute('role', 'option'); ob.setAttribute('aria-selected', spOtherOpen ? 'true' : 'false'); ob.setAttribute('aria-controls', 'spOther');\n        const oi = document.createElement('span'); oi.className = 'sp-role-ico'; setSpIco(oi, 'other');\n        const ot = document.createElement('span'); ot.className = 'sp-role-txt'; const ol = document.createElement('b'); ol.textContent = 'Other'; const oh = document.createElement('small'); oh.textContent = 'Custom role & workflow'; ot.append(ol, oh);\n        ob.append(oi, ot); ob.addEventListener('click', () => spOtherShow(!spOtherOpen)); box.appendChild(ob);\n      }\n      const hint = $('spRolesHint');\n      if (hint) hint.textContent = !list.length ? 'No matching role. Pick “Other” to describe yours, or describe it above.' : (!q && spCat === 'all') ? 'Featured roles. Search, or choose a field, to see more. Not listed? Pick “Other”.' : '';"
 },
 {
  "kind": "replace",
  "file": "public/index.html",
  "search": "          $('spGenNote').textContent = ''; spRenderCats(); $('spName').focus();",
  "replace": "          spOtherOpen = false; { const o = $('spOther'); if (o) o.hidden = true; }\n          $('spGenNote').textContent = ''; spRenderCats(); $('spName').focus();"
 },
 {
  "kind": "replace",
  "file": "public/index.html",
  "search": "    $('spSearch')?.addEventListener('input', () => spRenderCats());",
  "replace": "    // ── \"Other\": the person names their own profession; SHERZ drafts the role, the person reviews it in the normal fields below ──\n    function spOtherShow(on){\n      spOtherOpen = !!on; const p = $('spOther'); p.hidden = !on; spRenderCats();\n      if (!on) return;\n      const t = $('spOtherTitle'), q = (($('spSearch') || {}).value || '').trim();\n      if (!t.value.trim() && q) t.value = q.charAt(0).toUpperCase() + q.slice(1, 60);                  // what they searched for is probably their job\n      try{ p.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }catch(e){}\n      setTimeout(() => t.focus(), 40);\n    }\n    async function spOtherBuild(){\n      const title = $('spOtherTitle').value.replace(/\\s+/g, ' ').trim(), what = $('spOtherDo').value.replace(/\\s+/g, ' ').trim();\n      const note = $('spOtherNote'), btn = $('spOtherBuild'); note.className = 'sp-note';\n      if (title.length < 2){ note.textContent = 'Enter your role or profession title.'; note.classList.add('err'); $('spOtherTitle').focus(); return; }\n      btn.disabled = true; btn.textContent = 'Building…'; note.textContent = '';\n      let space = null, ai = false;\n      try{\n        const r = await convFetch('/api/spaces/generate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ description: (title + (what ? '. ' + what : '')).slice(0, 300), userId: GUEST_ID }) });\n        const d = await r.json().catch(() => null);\n        if (r.ok && d && d.ok && d.space){ space = d.space; ai = d.source === 'ai'; }\n      }catch(e){}\n      if (!space) space = { name: title, role: title, style: 'general', icon: 'briefcase', color: 'violet', instructions: 'Work as a ' + title + '.' + (what ? ' My responsibilities and context: ' + what : '') };\n      spDraft = { preset: 'blank', icon: space.icon || 'briefcase', color: space.color || 'violet' };\n      $('spName').dataset.auto = '1'; spFill(space);\n      note.textContent = ai ? 'Built for “' + title + '”. Review and edit the fields below, then create.' : 'AI isn’t available right now, so I used your own words. Review and edit below.';\n      note.classList.add('ok'); btn.disabled = false; btn.textContent = '✨ Build my role';\n      try{ $('spName').scrollIntoView({ block: 'center', behavior: 'smooth' }); }catch(e){}\n    }\n    $('spOtherBuild')?.addEventListener('click', spOtherBuild);\n    $('spOtherTitle')?.addEventListener('keydown', (e) => { if (e.key === 'Enter'){ e.preventDefault(); spOtherBuild(); } });\n    $('spSearch')?.addEventListener('input', () => spRenderCats());"
 },
 {
  "kind": "replace",
  "file": "public/index.html",
  "search": "      spDraft = { preset: 'blank', icon: 'briefcase', color: 'violet' };\n      spRenderStyles();",
  "replace": "      spDraft = { preset: 'blank', icon: 'briefcase', color: 'violet' };\n      spOtherOpen = false; { const o = $('spOther'); if (o) o.hidden = true; for (const id of ['spOtherTitle', 'spOtherDo']){ const f = $(id); if (f) f.value = ''; } const on = $('spOtherNote'); if (on){ on.textContent = ''; on.className = 'sp-note'; } }\n      spRenderStyles();"
 },
 {
  "kind": "append",
  "file": "public/sherz-modern.css",
  "marker": "CUSTOM ROLE — the \"Other\" card",
  "text": "\n\n/* ═══ CUSTOM ROLE — the \"Other\" card and its inline form (Work Space role picker) ═══ */\n.rp-grid .sp-other{ border-style:dashed; }\n.rp-grid .sp-other .sp-role-ico{ color:#c4b5fd; }\n.sp-other-box{ margin:6px 0 4px; padding:12px; display:flex; flex-direction:column; gap:6px; border-radius:14px; border:1px solid rgba(167,139,250,.35); background:linear-gradient(150deg, rgba(124,58,237,.14), rgba(47,123,255,.05)); }\n.sp-other-box[hidden]{ display:none; }\n.sp-other-box > .sp-label:first-child{ margin-top:0; font-size:11.5px; letter-spacing:.08em; text-transform:uppercase; color:var(--sp-muted); }\n.sp-other-box .sp-ta{ min-height:76px; }\n.sp-other-actions{ display:flex; margin-top:4px; }\n.sp-other-box .sp-note{ min-height:0; margin-top:2px; }\n@media (max-width:520px){ .sp-other-actions .sp-gen-btn{ width:100%; } }\n"
 },
 {
  "kind": "replace",
  "file": "public/i18n.js",
  "search": "    ['Search roles…', 'Rollarni qidirish…', 'Поиск ролей…'],\n",
  "replace": "    ['Custom role & workflow', 'Maxsus rol va ish tartibi', 'Своя роль и процессы'],\n    ['Your own role', 'O‘zingizning rolingiz', 'Ваша собственная роль'],\n    ['Role / profession title', 'Rol / kasb nomi', 'Роль / название профессии'],\n    ['e.g. Customs broker, Amazon seller, Architect', 'masalan, bojxona brokeri, Amazon sotuvchisi, arxitektor', 'например, таможенный брокер, продавец на Amazon, архитектор'],\n    ['What do you do?', 'Nima ish qilasiz?', 'Чем вы занимаетесь?'],\n    ['responsibilities, tools, rules', 'vazifalar, vositalar, qoidalar', 'обязанности, инструменты, правила'],\n    ['Your daily tasks, tools you use, rules you follow, who you work with…', 'Kundalik vazifalaringiz, ishlatadigan vositalaringiz, amal qiladigan qoidalaringiz, kim bilan ishlashingiz…', 'Ваши ежедневные задачи, инструменты, правила, с кем вы работаете…'],\n    ['✨ Build my role', '✨ Rolimni yaratish', '✨ Создать мою роль'],\n    ['Building…', 'Yaratilmoqda…', 'Создаю…'],\n    ['Enter your role or profession title.', 'Rolingiz yoki kasbingiz nomini kiriting.', 'Введите название роли или профессии.'],\n    ['Built for “{0}”. Review and edit the fields below, then create.', '“{0}” uchun tayyorlandi. Quyidagi maydonlarni ko‘rib chiqing, tahrirlang, so‘ng yarating.', 'Создано для «{0}». Проверьте и измените поля ниже, затем создайте.'],\n    ['AI isn’t available right now, so I used your own words. Review and edit below.', 'AI hozir mavjud emas, shuning uchun o‘zingiz yozgan so‘zlardan foydalandim. Quyida ko‘rib chiqing va tahrirlang.', 'ИИ сейчас недоступен, поэтому я использовал ваши слова. Проверьте и измените ниже.'],\n    ['No matching role. Pick “Other” to describe yours, or describe it above.', 'Mos rol topilmadi. “Boshqa” ni tanlab o‘zingiznikini yozing yoki yuqorida tasvirlang.', 'Подходящей роли нет. Выберите «Другое», чтобы описать свою, или опишите её выше.'],\n    ['Featured roles. Search, or choose a field, to see more. Not listed? Pick “Other”.', 'Tanlangan rollar. Ko‘proq ko‘rish uchun qidiring yoki sohani tanlang. Ro‘yxatda yo‘qmi? “Boshqa” ni tanlang.', 'Избранные роли. Найдите роль или выберите сферу, чтобы увидеть больше. Нет в списке? Выберите «Другое».'],\n    ['Search roles…', 'Rollarni qidirish…', 'Поиск ролей…'],\n"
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
for (const [file, txt] of out) { fs.copyFileSync(file, file + '.bak-otherrole'); fs.writeFileSync(file, txt); console.log('patched ' + file); }
console.log(`done: ${EDITS.length} edits in ${out.size} files`);
