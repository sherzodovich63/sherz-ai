// apply-profile-menu-down.mjs — run from the project root:  node apply-profile-menu-down.mjs
// CSS only: the profile menu opens BELOW the profile card (the card moves up) instead of overlapping upward.
// Needs the settings redesign applied first. Backup: public/sherz-modern.css.bak-pmdown. Runs once (refuses if already applied).
import fs from 'node:fs';
const file = 'public/sherz-modern.css';
const MARK = 'PROFILE MENU OPENS DOWNWARD';
const CSS = "\n\n/* \u2550\u2550\u2550 PROFILE MENU OPENS DOWNWARD (card moves up, items sit below it; no overlap with Companion / WORK) \u2550\u2550\u2550 */\n.menu-foot:has(> .pm:not([hidden])){ display:flex; flex-direction:column; }\n.menu-foot:has(> .pm:not([hidden])) > *{ order:0; }\n.menu-foot:has(> .pm:not([hidden])) > .menu-profile{ order:1; }\n.menu-foot:has(> .pm:not([hidden])) > .pm{ order:2; }\n.menu-foot > .pm{ position:static; left:auto; right:auto; bottom:auto; margin:8px 0 0; box-shadow:none; background:var(--glass); animation:pmDrop .16s var(--ease) both; }\n@keyframes pmDrop{ from{ opacity:0; transform:translateY(-6px); } to{ opacity:1; transform:none; } }\nhtml[data-theme=\"light\"] .menu-foot > .pm{ background:rgba(255,255,255,.7); box-shadow:none; }\n/* END profile menu downward */\n";
if (!fs.existsSync(file)) { console.error('MISSING FILE: ' + file); process.exit(1); }
let txt = fs.readFileSync(file, 'utf8');
if (!txt.includes('SETTINGS REDESIGN')) { console.error('Apply apply-settings-redesign.mjs first — nothing written.'); process.exit(1); }
if (txt.includes(MARK)) { console.error('ALREADY APPLIED — nothing written.'); process.exit(1); }
const crlf = txt.includes('\r\n');
fs.copyFileSync(file, file + '.bak-pmdown');
fs.writeFileSync(file, txt.replace(/\s*$/, '') + (crlf ? CSS.replace(/\n/g, '\r\n') : CSS));
console.log('patched ' + file);
