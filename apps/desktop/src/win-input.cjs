'use strict';
// Mouse and keyboard on Windows, in plain words. All coordinates are physical screen pixels. No decisions are made here: control.cjs decides.
const VK = { enter: 0x0d, tab: 9, escape: 0x1b, backspace: 8, delete: 0x2e, insert: 0x2d, space: 0x20, home: 0x24, end: 0x23, pageup: 0x21, pagedown: 0x22, left: 0x25, up: 0x26, right: 0x27, down: 0x28, ctrl: 0x11, shift: 0x10, alt: 0x12 };
for (let i = 1; i <= 12; i++) VK['f' + i] = 0x6f + i;
for (const c of 'abcdefghijklmnopqrstuvwxyz0123456789') VK[c] = c.toUpperCase().charCodeAt(0);
const EXTENDED = new Set(['delete', 'insert', 'home', 'end', 'pageup', 'pagedown', 'left', 'up', 'right', 'down']);
const BUTTON = { left: [2, 4], right: [8, 16] };
const KEYS = new Set(Object.keys(VK));

function createInput(file) {
  const n = require(file); const sure = (ok) => { if (!ok) throw new Error('Windows did not accept the input'); };
  const flag = (k, up) => (EXTENDED.has(k) ? 1 : 0) | (up ? 2 : 0);
  return {
    cursor: () => n.cursor(),
    move: (x, y) => { sure(n.move(Math.round(x), Math.round(y))); },
    button(which, times = 1) { const [d, u] = BUTTON[which], l = []; for (let i = 0; i < times; i++) l.push(d, 0, u, 0); sure(n.mouse(l)); },
    wheel: (notches) => sure(n.mouse([0x0800, Math.round(notches) * 120])),
    /** one character, whatever the keyboard layout is */
    char(c) { const l = []; for (let i = 0; i < c.length; i++) l.push(0, c.charCodeAt(i), 4, 0, c.charCodeAt(i), 6); sure(n.keys(l)); },
    press(list) { const l = []; for (const k of list) l.push(VK[k], 0, flag(k, false)); for (const k of [...list].reverse()) l.push(VK[k], 0, flag(k, true)); sure(n.keys(l)); },
    /** nothing may stay pressed after a stop */
    releaseAll() { try { n.keys(['ctrl', 'shift', 'alt'].flatMap((k) => [VK[k], 0, 2])); } catch { /* best effort */ } },
    window(h) { const w = n.window(h); return w.exists ? w : null; },
    foreground: () => n.foreground(), focus: (h) => n.focus(h), at: (x, y) => n.at(Math.round(x), Math.round(y)),
  };
}
module.exports = { createInput, KEYS };
