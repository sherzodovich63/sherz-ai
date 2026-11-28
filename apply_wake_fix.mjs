#!/usr/bin/env node
// apply_wake_fix.mjs — adds the new menu texts (uz/ru) to public/i18n.js. Run from the project root:  node apply_wake_fix.mjs   (idempotent, writes i18n.js.bak-wakefix)
import fs from 'node:fs';
const file = 'public/i18n.js';
if (!fs.existsSync(file)) { console.error('✗ public/i18n.js not found (run from the project root)'); process.exit(1); }
let s = fs.readFileSync(file, 'utf8'); const eol = s.includes('\r\n') ? '\r\n' : '\n';
const rows = [
  ['The browser’s speech service can’t be reached — check the internet connection. (Chrome works best.)', 'Brauzerning nutq xizmatiga ulanib bo‘lmadi — internetni tekshiring. (Chrome eng yaxshi ishlaydi.)', 'Не удаётся связаться с речевым сервисом браузера — проверьте интернет. (Лучше всего работает Chrome.)'],
  ['No microphone found.', 'Mikrofon topilmadi.', 'Микрофон не найден.'],
  ['Heard:', 'Eshitildi:', 'Услышано:'],
  ['SHERZ is listening to you now.', 'SHERZ hozir sizni tinglayapti.', 'SHERZ сейчас вас слушает.'],
  ['Waiting for “SHERZ”…', '“SHERZ” so‘zi kutilmoqda…', 'Жду слово «SHERZ»…'],
  ['Wake word listens in', 'Uyg‘otuvchi so‘z tili', 'Язык слова активации'],
  ['Tap anywhere once so the browser lets SHERZ use sound.', 'Brauzer ovozga ruxsat berishi uchun bir marta istalgan joyga bosing.', 'Нажмите в любом месте один раз, чтобы браузер разрешил звук.'],
];
const fresh = rows.filter((r) => !s.includes(`['${r[0].replace(/'/g, "\\'")}'`));
if (!fresh.length) { console.log('· public/i18n.js: texts — already applied'); process.exit(0); }
const m = s.match(/(\r?\n)([ \t]*)\['Close voice mode',[^\r\n]*/) || s.match(/(\r?\n)([ \t]*)\['Delete my voice',[^\r\n]*/);
if (!m) { console.error('✗ public/i18n.js: anchor not found — send me a few lines of the translation table'); process.exit(1); }
const add = fresh.map((r) => `${eol}${m[2]}[${r.map((x) => "'" + x.replace(/'/g, "\\'") + "'").join(', ')}],`).join('');
fs.writeFileSync(file + '.bak-wakefix', s);
fs.writeFileSync(file, s.replace(m[0], m[0] + add));
console.log(`✓ public/i18n.js: ${fresh.length} texts added`);
