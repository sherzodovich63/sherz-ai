// node apply_voice_aura.mjs
// 1) the classic microphone returns to the message bar (tap: record → SHERZ transcribes → it is sent as a normal message)
// 2) the colour aura: ambient light around the orb that follows SHERZ's mood (the colours are drawn by public/voice-mode.js)
// Edits public/sherz-modern.css only. Safe to run twice (a backup is written as sherz-modern.css.bak-aura).
import fs from 'node:fs';
const file = 'public/sherz-modern.css';
if (!fs.existsSync(file)) { console.error('✗ public/sherz-modern.css not found — run this in the project folder'); process.exit(1); }
let css = fs.readFileSync(file, 'utf8');
const eol = css.includes('\r\n') ? '\r\n' : '\n';
const orig = css;
let did = 0;

// 1) bring the message-bar mic back (the big hero mic and the old voice button stay hidden: the orb is the live-voice control)
const hide = /html\.vm-ok\s+#heroMic\s*,\s*html\.vm-ok\s+#voiceModeBtn\s*,\s*html\.vm-ok\s+#pillMic\s*\{\s*display\s*:\s*none\s*!important\s*;?\s*\}/;
if (hide.test(css)) { css = css.replace(hide, 'html.vm-ok #heroMic, html.vm-ok #voiceModeBtn{ display:none !important; }   /* the message-bar mic (#pillMic) stays: quick voice messages */'); did++; console.log('✓ the message-bar microphone is back'); }
else if (/html\.vm-ok\s+#heroMic\s*,\s*html\.vm-ok\s+#voiceModeBtn\s*\{/.test(css)) console.log('· message-bar microphone: already back');
else console.log('· message-bar microphone: the hiding rule was not found — the mic is probably already visible');

// 2) the aura
if (css.includes('/* sherz-aura */')) console.log('· colour aura: already there');
else {
  css = css.replace(/\s*$/, eol + eol) + [
    '/* sherz-aura */',
    '/* ambient light behind the orb: colour and strength are set from public/voice-mode.js (--vm-aura, --vm-aura-a) */',
    '.vm-screen::before{ content:""; position:absolute; inset:0; z-index:-1; pointer-events:none;',
    '  background:radial-gradient(75% 58% at 50% 40%, rgba(var(--vm-aura,96,165,250), var(--vm-aura-a,.22)) 0%, rgba(var(--vm-aura,96,165,250), 0) 72%),',
    '             radial-gradient(130% 40% at 50% 100%, rgba(var(--vm-aura,96,165,250), calc(var(--vm-aura-a,.22) * .6)) 0%, rgba(var(--vm-aura,96,165,250), 0) 70%); }',
    '@media (prefers-reduced-motion: reduce){ .vm-screen::before{ transition:none; } }',
    ''
  ].join(eol);
  did++; console.log('✓ colour aura added');
}
if (css !== orig) { fs.writeFileSync(file + '.bak-aura', orig); fs.writeFileSync(file, css); }
console.log(did ? '\nDone. Hard-refresh the page (Ctrl+Shift+R).' : '\nNothing to change.');
