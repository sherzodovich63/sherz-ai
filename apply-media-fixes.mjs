// apply-media-fixes.mjs — run from the project root AFTER apply-media-viewer.mjs:  node apply-media-fixes.mjs
// 1) Language: a link in the message no longer decides the reply language. lib/linkLang.js (new) judges the language from the person's own words around the link;
//    brain.js imports it instead of langDetect's function (same name, call sites untouched); locale.js gets one line: limits/refusals are said in the user's language too.
// 2) Paste: listener now on window in the capture phase; also reads pictures that sit on the clipboard only as HTML (<img>) and files with no MIME type; shows a note when it cannot read the picture.
// Every non-create SEARCH must match exactly ONCE or NOTHING is written. Backups: <file>.bak-fixes. Refuses to run twice.
import fs from 'node:fs';

const EDITS = [
 {
  "kind": "replace",
  "file": "public/script.js",
  "search": "// Paste (Ctrl+V / long-press → Paste): a copied picture or video lands in the composer exactly like a picked file.\ndocument.addEventListener('paste', (ev) => {\n    const t = ev.target;\n    const field = t && t.closest ? t.closest('input, textarea, [contenteditable=\"true\"]') : null;\n    if (field && field.id !== 'text') return;                 // other inputs keep their normal paste\n    const cd = ev.clipboardData;\n    if (!cd) return;\n    let files = Array.from(cd.files || []);\n    if (!files.length && cd.items) files = Array.from(cd.items).filter((i) => i.kind === 'file').map((i) => i.getAsFile()).filter(Boolean);\n    files = files.filter((f) => /^(image|video)\\//i.test(f.type || ''));\n    if (!files.length) return;                                 // plain text paste: untouched\n    ev.preventDefault();\n    const stamp = Date.now();\n    files = files.map((f, i) => {                              // clipboard pictures are all called \"image.png\" — give each a real name\n        if (f.name && !/^image\\.\\w+$/i.test(f.name)) return f;\n        const ext = (f.type.split('/')[1] || 'png').split(';')[0].replace('jpeg', 'jpg');\n        return new File([f], (/^video/i.test(f.type) ? 'pasted-video-' : 'pasted-picture-') + stamp + '-' + (i + 1) + '.' + ext, { type: f.type, lastModified: stamp });\n    });\n    const current = getAllAttachments();\n    if (!current.length) return void setAttachmentFiles(files);\n    if (current.some(isVideoFile) || files.some(isVideoFile)) return attachmentNotice('Choose one video, or up to ' + ATTACH_MAX_PHOTOS + ' pictures — not both.');\n    if (current.length + files.length > ATTACH_MAX_PHOTOS) return attachmentNotice('You can attach up to ' + ATTACH_MAX_PHOTOS + ' pictures at once.');\n    setAttachmentFiles(current.concat(files));\n});",
  "replace": "// Paste (Ctrl+V / long-press → Paste): a copied picture or video lands in the composer exactly like a picked file.\nconst PASTE_TYPES = { png:'image/png', jpg:'image/jpeg', jpeg:'image/jpeg', webp:'image/webp', gif:'image/gif', bmp:'image/bmp', heic:'image/heic', heif:'image/heif', mp4:'video/mp4', mov:'video/quicktime', webm:'video/webm', m4v:'video/mp4' };\nfunction addPastedFiles(files) {\n    const stamp = Date.now();\n    files = files.map((f, i) => {                              // clipboard pictures are all called \"image.png\" — give each a real name\n        if (f.name && !/^image\\.\\w+$/i.test(f.name)) return f;\n        const ext = (f.type.split('/')[1] || 'png').split(';')[0].replace('jpeg', 'jpg');\n        return new File([f], (/^video/i.test(f.type) ? 'pasted-video-' : 'pasted-picture-') + stamp + '-' + (i + 1) + '.' + ext, { type: f.type, lastModified: stamp });\n    });\n    const current = getAllAttachments();\n    if (!current.length) return void setAttachmentFiles(files);\n    if (current.some(isVideoFile) || files.some(isVideoFile)) return attachmentNotice('Choose one video, or up to ' + ATTACH_MAX_PHOTOS + ' pictures — not both.');\n    if (current.length + files.length > ATTACH_MAX_PHOTOS) return attachmentNotice('You can attach up to ' + ATTACH_MAX_PHOTOS + ' pictures at once.');\n    setAttachmentFiles(current.concat(files));\n}\n// Some apps / pages put a copied picture on the clipboard only as HTML (<img src=\"…\">), with no image data. Read those too.\nasync function picturesFromPastedHtml(html) {\n    const out = [];\n    let srcs = [];\n    try { srcs = Array.from(new DOMParser().parseFromString(html, 'text/html').images).map((im) => im.getAttribute('src')).filter(Boolean); } catch (e) {}\n    for (const src of srcs.slice(0, ATTACH_MAX_PHOTOS)) {\n        if (!/^(data:image\\/|blob:|https?:\\/\\/|\\/)/i.test(src)) continue;\n        try {\n            const r = await fetch(src);\n            if (!r.ok) continue;\n            const b = await r.blob();\n            if (/^image\\//i.test(b.type)) out.push(new File([b], 'image.' + (b.type.split('/')[1] || 'png').split(';')[0].replace('jpeg', 'jpg'), { type: b.type }));\n        } catch (e) { /* blocked by the other site (CORS) — handled below */ }\n    }\n    return out;\n}\n// Registered on window in the CAPTURE phase, so no other handler on the page can swallow it first.\nwindow.addEventListener('paste', (ev) => {\n    if (ev.__sherzPaste) return;\n    ev.__sherzPaste = true;\n    const t = ev.target;\n    const field = t && t.closest ? t.closest('input, textarea, [contenteditable=\"true\"]') : null;\n    if (field && field.id !== 'text') return;                 // other inputs keep their normal paste\n    const cd = ev.clipboardData;\n    if (!cd) return;\n    let files = Array.from(cd.files || []);\n    if (!files.length && cd.items) files = Array.from(cd.items).filter((i) => i.kind === 'file').map((i) => i.getAsFile()).filter(Boolean);\n    files = files.map((f) => {                                // a file with no type (some apps) — go by its extension\n        if (f.type) return f;\n        const ext = (String(f.name).split('.').pop() || '').toLowerCase();\n        return PASTE_TYPES[ext] ? new File([f], f.name, { type: PASTE_TYPES[ext], lastModified: f.lastModified }) : f;\n    }).filter((f) => /^(image|video)\\//i.test(f.type || ''));\n    if (files.length) { ev.preventDefault(); return addPastedFiles(files); }\n    // no files: maybe a picture that travels as HTML only (and no text of its own)\n    let html = '', plain = '';\n    try { html = cd.getData('text/html') || ''; plain = (cd.getData('text/plain') || '').trim(); } catch (e) {}\n    if (html && /<img\\b/i.test(html) && !plain) {\n        ev.preventDefault();\n        picturesFromPastedHtml(html).then((got) => {\n            if (got.length) addPastedFiles(got);\n            else attachmentNotice('I could not read that picture from the clipboard. Save it and attach it with +.');\n        });\n    }\n}, true);"
 },
 {
  "kind": "replace",
  "file": "brain/brain.js",
  "search": "import { languageFactForMessages } from '../lib/langDetect.js';",
  "replace": "import { languageFactForMessages } from '../lib/linkLang.js';   // same function, but a link in the message no longer hides the person's own words"
 },
 {
  "kind": "replace",
  "file": "lib/locale.js",
  "search": "    '- Stay technically exact:",
  "replace": "    '- This includes limits and refusals: when you cannot open a link, watch a video, read a file or do something, say so in the user\\'s language too — never switch to English just because the message contained a link or a URL, and never decide the language from a URL.',\n    '- Stay technically exact:"
 },
 {
  "kind": "create",
  "file": "lib/linkLang.js",
  "content": "// lib/linkLang.js — language fact for a chat turn that ignores links.\n// A message such as \"https://youtu.be/xyz  manabu videoni ko'ra olasanmi\" is mostly a URL; judged as a whole it looked language-less,\n// so the reply fell back to the interface language (English). Here the links are cut out first and the person's own words decide.\nimport { languageFactForMessages as baseFact, languageFactForChat } from './langDetect.js';\n\nconst LINK_RE = /(?:https?:\\/\\/|www\\.)[^\\s<>\"')]+|\\b(?:[a-z0-9-]+\\.)+(?:com|org|net|io|uz|ru|be|tv|me|co|app|ly|dev)\\/[^\\s<>\"')]*/gi;\n\nfunction lastUserText(messages) {\n  const last = [...(messages || [])].reverse().find((m) => m && m.role === 'user');\n  let text = last?.content;\n  if (Array.isArray(text)) text = text.filter((p) => p?.type === 'text').map((p) => p.text).join(' ');\n  return typeof text === 'string' ? text : '';\n}\n\n/** the message without its links, whitespace collapsed */\nexport function stripLinks(text) {\n  return String(text || '').replace(LINK_RE, ' ').replace(/\\s+/g, ' ').trim();\n}\n\n/** same contract as langDetect's languageFactForMessages: '' or a one-paragraph instruction for the model */\nexport function languageFactForMessages(messages) {\n  const text = lastUserText(messages);\n  const stripped = stripLinks(text);\n  if (!text || stripped === text.replace(/\\s+/g, ' ').trim()) return baseFact(messages);   // no link → exactly the old behaviour\n  if (!/\\p{L}{2,}/u.test(stripped)) return baseFact(messages);                              // only a link, no words → old behaviour\n  const fact = languageFactForChat(stripped);\n  if (fact) return fact;\n  const words = stripped.replace(/[\"“”‘’]/g, '').slice(0, 240);\n  return 'LANGUAGE NOTE: the latest message contains a link. Do not use the link or its address to decide the language. '\n    + `The person\\'s own words are: \"${words}\". Reply in the language of those words — also when you have to say that you cannot open, watch or read the link, or that something is not possible. Never fall back to English for such a limitation.`;\n}\n"
 }
];

const creates = EDITS.filter((e) => e.kind === 'create'), edits = EDITS.filter((e) => e.kind !== 'create');
let bad = 0; const skipped = [];
for (const c of creates) { if (fs.existsSync(c.file)) { console.error('ALREADY EXISTS (not overwritten): ' + c.file); bad++; } }
const byFile = new Map();
for (const e of edits) { if (!byFile.has(e.file)) byFile.set(e.file, []); byFile.get(e.file).push(e); }
const out = new Map();
for (const [file, list] of byFile) {
  if (!fs.existsSync(file)) { if (list.every((x) => x.optional)) { skipped.push(list[0]); continue; } console.error('MISSING FILE: ' + file); bad++; continue; }
  let txt = fs.readFileSync(file, 'utf8'); const txt0 = txt, sk0 = skipped.length;
  const crlf = txt.includes('\r\n');
  const eol = (s) => (crlf ? s.replace(/\r?\n/g, '\r\n') : s);
  for (const e of list) {
    if (e.kind === 'append') {
      if (txt.includes(e.marker)) { if (e.optional) { skipped.push(e); continue; } console.error(`ALREADY APPLIED in ${file}: ${e.marker.slice(0, 60)}`); bad++; continue; }
      txt = txt.replace(/\s*$/, '') + eol(e.text);
      continue;
    }
    const s = eol(e.search), r = eol(e.replace);
    const n = txt.split(s).length - 1;
    if (n !== 1 && e.optional) { skipped.push(e); continue; }
    if (n !== 1) { console.error(`NOT APPLIED (${n} matches, need exactly 1) in ${file}:\n  ${e.search.split('\n')[0].slice(0, 120)}`); bad++; continue; }
    txt = txt.replace(s, () => r);
  }
  if (list.every((x) => x.optional) && skipped.length > sk0) { for (const x of list) if (!skipped.includes(x)) skipped.push(x); continue; }   // all-or-nothing per optional file
  out.set(file, txt);
}
if (bad) { console.error(`\n${bad} problem(s) — NOTHING was written. Send me this output.`); process.exit(1); }
for (const [file, txt] of out) { fs.copyFileSync(file, file + '.bak-fixes'); fs.writeFileSync(file, txt); console.log('patched ' + file); }
for (const c of creates) { fs.mkdirSync(c.file.replace(/[\\/][^\\/]*$/, '') || '.', { recursive: true }); fs.writeFileSync(c.file, c.content); console.log('created ' + c.file); }
if (skipped.length) { console.log('\nSKIPPED (did not match — the feature needs these done by hand):'); for (const m of new Set(skipped.map((x) => x.file + ' → ' + x.manual))) console.log(' - ' + m); }
console.log(`done: ${edits.length} edits in ${out.size} files, ${creates.length} new files`);
