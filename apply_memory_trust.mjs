// node apply_memory_trust.mjs
// "What did SHERZ remember for this answer?" — a quiet line under a text reply:  🧠 Remembered: coffee: no sugar · Check
// "Check" opens the Brain panel at "What SHERZ remembers", where every item can be changed or deleted.
// Small edits in: brain/systemContext.js, brain/brain.js, server.js, public/index.html, public/i18n.js, public/sherz-modern.css.
// (New files from the zip: lib/memoryUsed.js, public/memory-used.js.)  Safe to run twice; backups: *.bak-memtrust.
import fs from 'node:fs';
let bad = 0;
function patch(file, steps) {
  if (!fs.existsSync(file)) { console.error('✗ ' + file + ' not found — run this in the project folder'); bad++; return; }
  let src = fs.readFileSync(file, 'utf8'); const orig = src;
  for (const st of steps) {
    if (st.done(src)) { console.log('· ' + file + ': ' + st.label + ' — already done'); continue; }
    if (!st.from.test(src)) { console.error('✗ ' + file + ': ' + st.label + ' — the line to change was not found (send me that part of the file)'); bad++; continue; }
    src = src.replace(st.from, st.to); console.log('✓ ' + file + ': ' + st.label);
  }
  if (src !== orig) { fs.writeFileSync(file + '.bak-memtrust', orig); fs.writeFileSync(file, src); }
}

patch('brain/systemContext.js', [
  { label: 'import', done: (s) => s.includes("from '../lib/memoryUsed.js'"), from: /(import \{ composeSystemPrompt \} from '\.\/workMode\.js';[^\r\n]*)(\r?\n)/, to: "$1$2import { summarizeUsedFacts } from '../lib/memoryUsed.js';   // which memories this answer used$2" },
  { label: 'used list', done: (s) => s.includes('let faza5Used'), from: /^([ \t]*)let faza5MemoryBlock = '';([^\r\n]*)/m, to: "$1let faza5MemoryBlock = '';$2\n$1let faza5Used = [];" },
  { label: 'collect used facts', done: (s) => s.includes('faza5Used = summarizeUsedFacts('), from: /^([ \t]*)(const ragFactsText = formatFactsForPrompt\(relevantFacts\);)/m, to: "$1$2\n$1faza5Used = summarizeUsedFacts(relevantFacts);" },
  { label: 'return used facts', done: (s) => s.includes('memoryUsed: faza5MemoryBlock'), from: /memoryInjected: !!faza5MemoryBlock \}/, to: 'memoryInjected: !!faza5MemoryBlock, memoryUsed: faza5MemoryBlock ? faza5Used : [] }' },
]);
patch('brain/brain.js', [
  { label: 'read used facts', done: (s) => /emotionSummary, memoryInjected, memoryUsed \} = fullContext/.test(s), from: /emotionSummary, memoryInjected \} = fullContext;/, to: 'emotionSummary, memoryInjected, memoryUsed } = fullContext;' },
  { label: 'put them in meta', done: (s) => s.includes('used: memoryUsed || []'), from: /^([ \t]*)injected: memoryInjected,/m, to: '$1injected: memoryInjected,\n$1used: memoryUsed || [],' },
]);
patch('server.js', [
  { label: 'runBrainFlow returns them', done: (s) => s.includes('memory: brainResult?.meta?.faza5?.used'), from: /return \{ said, plans: brainResult\?\.plans \|\| \[\], consents: brainResult\?\.consents \|\| \[\] \};/, to: 'return { said, plans: brainResult?.plans || [], consents: brainResult?.consents || [], memory: brainResult?.meta?.faza5?.used || [] };' },
  { label: 'chat-stream reads them', done: (s) => s.includes('const { said, plans, consents, memory } = await withFallbackTimeout('), from: /const \{ said, plans, consents \} = await withFallbackTimeout\(/, to: 'const { said, plans, consents, memory } = await withFallbackTimeout(' },
  { label: 'chat-stream sends them', done: (s) => s.includes("send('done', { text: said, conversationId, memory: memory || [] })"), from: /if \(!closed\) send\('done', \{ text: said, conversationId \}\);/, to: "if (!closed) send('done', { text: said, conversationId, memory: memory || [] });" },
]);
patch('public/index.html', [
  { label: 'script tag', done: (s) => s.includes('/memory-used.js'), from: /(<script src="\/voice-mode\.js" defer><\/script>)/, to: '$1\n  <script src="/memory-used.js" defer></script>' },
  { label: 'memory list', done: (s) => s.includes('let memUsed = [];'), from: /^([ \t]*)let finalText = null;[ \t]*$/m, to: '$1let finalText = null;\n$1let memUsed = [];' },
  { label: 'read it from "done"', done: (s) => s.includes('memUsed = payload.memory'), from: /^([ \t]*)(finalText = payload\.text \?\? liveText;)/m, to: '$1$2\n$1if (Array.isArray(payload.memory)) memUsed = payload.memory;' },
  { label: 'show the line', done: (s) => s.includes('window.__sherzMemUsed(wrap, memUsed)'), from: /^([ \t]*)(if \(html !== lastHtml\) contentEl\.innerHTML = html;[^\r\n]*\r?\n[ \t]*\}\r?\n)([ \t]*feed\.scrollTop = feed\.scrollHeight;)/m, to: '$1$2$3\n$1if (window.__sherzMemUsed) window.__sherzMemUsed(wrap, memUsed);' },
]);
patch('public/i18n.js', [
  { label: 'texts', done: (s) => s.includes("['Remembered',"), from: /^([ \t]*)(\[\s*'(?:Close|End) voice mode'[^\r\n]*\],)/m,
    to: "$1$2\n$1['Remembered', 'Eslab qolganim', 'Помню'],\n$1['Check', 'Tekshirish', 'Проверить'],\n$1['Check what SHERZ remembers', 'SHERZ nimalarni eslab qolganini tekshirish', 'Проверить, что помнит SHERZ']," },
]);
{
  const f = 'public/sherz-modern.css';
  if (!fs.existsSync(f)) { console.error('✗ ' + f + ' not found'); bad++; }
  else {
    const css = fs.readFileSync(f, 'utf8');
    if (css.includes('/* sherz-mem-used */')) console.log('· ' + f + ': style — already done');
    else {
      const eol = css.includes('\r\n') ? '\r\n' : '\n';
      fs.writeFileSync(f + '.bak-memtrust', css);
      fs.writeFileSync(f, css.replace(/\s*$/, eol + eol) + [
        '/* sherz-mem-used */',
        '.mem-used{ display:flex; align-items:center; gap:8px; margin-top:6px; font-size:12px; opacity:.62; flex-wrap:wrap; }',
        '.mem-used-text{ min-width:0; overflow:hidden; text-overflow:ellipsis; }',
        '.mem-used-btn{ background:none; border:0; padding:2px 6px; border-radius:8px; color:var(--accent); font:inherit; font-weight:600; cursor:pointer; }',
        '.mem-used-btn:hover{ background:rgba(var(--acc-rgb,124,58,237),.14); }',
        '#memCard.mem-flash{ box-shadow:0 0 0 2px var(--accent); transition:box-shadow .3s; }',
        ''].join(eol));
      console.log('✓ ' + f + ': style');
    }
  }
}
console.log(bad ? '\n' + bad + ' problem(s) above.' : '\nDone. Restart the server, then hard-refresh the page (Ctrl+Shift+R).');
process.exit(bad ? 1 : 0);
