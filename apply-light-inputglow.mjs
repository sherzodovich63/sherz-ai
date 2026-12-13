// apply-light-inputglow.mjs — run from the project root:  node apply-light-inputglow.mjs
// CSS only (public/sherz-modern.css): tones down the purple glow around the chat input bar in LIGHT mode. Dark mode is untouched.
// Appends one block; refuses to run twice. Backup: public/sherz-modern.css.bak-inputglow
import fs from 'node:fs';
const file = 'public/sherz-modern.css', MARK = 'LIGHT MODE: calmer chat input bar';
if (!fs.existsSync(file)) { console.error('MISSING FILE: ' + file); process.exit(1); }
let txt = fs.readFileSync(file, 'utf8');
if (txt.includes(MARK)) { console.error('ALREADY APPLIED — nothing written.'); process.exit(1); }
const nl = txt.includes('\r\n') ? '\r\n' : '\n';
const css = `
/* ═══ ${MARK} (soft neutral shadow; focus = thin accent border, no purple halo) ═══ */
html[data-theme="light"] .input-pill,
html[data-theme="light"][data-accent] .input-pill{ box-shadow:0 4px 14px rgba(40,44,100,.08); }
html[data-theme="light"] .input-pill:focus-within,
html[data-theme="light"] body.mode-work .input-pill:focus-within,
html[data-theme="light"][data-accent] .input-pill:focus-within{ border-color:rgba(var(--acc-rgb,124,58,237),.42); box-shadow:0 4px 14px rgba(40,44,100,.10); background:#fff; }
html[data-theme="light"] #send.send{ box-shadow:0 3px 10px rgba(var(--acc-rgb,124,58,237),.22); }
/* END light input bar */
`.replace(/\n/g, nl);
fs.copyFileSync(file, file + '.bak-inputglow');
fs.writeFileSync(file, txt + (txt.endsWith('\n') ? '' : nl) + css);
console.log('patched ' + file);
