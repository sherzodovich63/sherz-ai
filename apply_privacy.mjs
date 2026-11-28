#!/usr/bin/env node
// apply_privacy.mjs — privacy section (one plain sentence, delete memories, delete my voice, export my data). Run from the project root:  node apply_privacy.mjs
// Adds routes/privacy.js to server.js (needs the voice-clone patch for the voice button; the rest works without it), a script tag and translations. Idempotent, keeps line endings, .bak-privacy backups.
import fs from 'node:fs';
let failed = 0;
const eolOf = (s) => (s.includes('\r\n') ? '\r\n' : '\n');
function patch(file, steps) {
  if (!fs.existsSync(file)) { console.error(`✗ ${file} not found (run from the project root)`); failed++; return; }
  let src = fs.readFileSync(file, 'utf8'); const eol = eolOf(src); let changed = 0;
  for (const st of steps) {
    if (st.done(src)) { console.log(`· ${file}: ${st.name} — already applied`); continue; }
    let out = null; try { out = st.apply(src, eol); } catch { out = null; }
    if (!out || out === src) { console.error(`✗ ${file}: ${st.name} — anchor not found, this step skipped`); failed++; continue; }
    src = out; changed++; console.log(`✓ ${file}: ${st.name}`);
  }
  if (changed) { fs.writeFileSync(file + '.bak-privacy', fs.readFileSync(file)); fs.writeFileSync(file, src); }
}
patch('server.js', [
  { name: 'import', done: (s) => s.includes("routes/privacy.js"),
    apply: (s, eol) => { const add = `${eol}import { privacyRouter } from './routes/privacy.js';   // privacy`; const a = /(import \{ voiceCloneRouter \} from '\.\/routes\/voiceClone\.js';[^\r\n]*)/, b = /(import express from [^\r\n]*)/; return a.test(s) ? s.replace(a, `$1${add}`) : s.replace(b, `$1${add}`); } },
  { name: '/api/privacy routes', done: (s) => s.includes("app.use('/api/privacy'"),
    apply: (s, eol) => { const line = `app.use('/api/privacy', privacyRouter({ prisma, verifyToken: voiceVerifyToken }));   // privacy`; const a = /(app\.use\('\/api\/voice-clone'[^\r\n]*)/, b = /(\/\/ ─+ 404 & error handler ─+)/; return a.test(s) ? s.replace(a, `$1${eol}${line}`) : s.replace(b, `${line}${eol}${eol}$1`); } },
]);
patch('public/index.html', [
  { name: 'script tag', done: (s) => s.includes('/privacy.js'),
    apply: (s, eol) => s.replace(/(\s*)(<script src="\/voice-clone\.js" defer><\/script>)/, `$1$2$1<script src="/privacy.js" defer></script>`) },
]);
const T = [
  ['Privacy', 'Maxfiylik', 'Конфиденциальность'],
  ['Delete all memories', 'Barcha xotiralarni o‘chirish', 'Удалить все воспоминания'],
  ['Export my data', 'Ma’lumotlarimni yuklab olish', 'Экспортировать мои данные'],
  ['Delete everything SHERZ remembers about you? This cannot be undone.', 'SHERZ siz haqingizda eslab qolgan hamma narsa o‘chirilsinmi? Buni qaytarib bo‘lmaydi.', 'Удалить всё, что SHERZ помнит о вас? Это нельзя отменить.'],
  ['All memories deleted.', 'Barcha xotiralar o‘chirildi.', 'Все воспоминания удалены.'],
  ['Your data was downloaded.', 'Ma’lumotlaringiz yuklab olindi.', 'Ваши данные скачаны.'],
  ['SHERZ hears you only after you say “SHERZ” — until then, your voice stays on this device.', 'SHERZ sizni faqat “SHERZ” deganingizdan keyin eshitadi — shu paytgacha ovozingiz shu qurilmada qoladi.', 'SHERZ слышит вас только после слова «SHERZ» — до этого ваш голос остаётся на устройстве.'],
  ['Wake word is on: in this browser, the browser’s own speech service hears the waiting audio. SHERZ receives your voice only after you say “SHERZ”.', 'Uyg‘otuvchi so‘z yoqilgan: bu brauzerda kutish paytidagi ovozni brauzerning o‘z nutq xizmati eshitadi. SHERZ ovozingizni faqat “SHERZ” deganingizdan keyin oladi.', 'Слово активации включено: в этом браузере звук в режиме ожидания слышит речевой сервис самого браузера. SHERZ получает ваш голос только после слова «SHERZ».'],
  ['Your microphone is off. SHERZ hears you only when you start voice yourself or switch the wake word on, and nothing is sent before “SHERZ”.', 'Mikrofon o‘chiq. SHERZ sizni faqat o‘zingiz ovozni boshlaganingizda yoki uyg‘otuvchi so‘zni yoqqaningizda eshitadi; “SHERZ”dan oldin hech narsa yuborilmaydi.', 'Микрофон выключен. SHERZ слышит вас, только когда вы сами запускаете голос или включаете слово активации; до «SHERZ» ничего не отправляется.'],
];
patch('public/i18n.js', [
  { name: 'translations', done: (s) => s.includes("['Delete all memories'"),
    apply: (s, eol) => s.replace(/(\s*)(\['Delete my voice',[^\r\n]*)/, (m, ws, line) => `${ws}${line}` + T.map((r) => `${ws}${JSON.stringify(r).replace(/"/g, "'")},`).join('')) },
]);
if (failed) { console.error(`\n${failed} step(s) failed — send me the lines above.`); process.exit(1); }
console.log('\nDone. Restart the server and hard-refresh (Ctrl+Shift+R).');
