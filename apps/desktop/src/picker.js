'use strict';
(async () => {
  const $ = (id) => document.getElementById(id), d = await window.Picker.list(); if (!d) return;
  document.documentElement.lang = d.lang; for (const k of ['title', 'text', 'no']) $(k).textContent = d.words[k]; $('keepText').textContent = d.words.keep; $('keepText').parentNode.style.visibility = d.work ? 'hidden' : 'visible'; if (d.hidden) $('note').textContent = d.words.hidden;
  for (const i of d.items) {
    const b = document.createElement('button'), p = document.createElement('img'), n = document.createElement('div'), s = document.createElement('span');
    b.className = 'w'; b.type = 'button'; p.className = 'p'; p.src = i.picture; p.alt = ''; n.className = 'n'; s.textContent = i.screen ? d.words.screen : i.name; b.title = s.textContent;
    if (i.icon) { const c = document.createElement('img'); c.src = i.icon; c.alt = ''; n.appendChild(c); }
    n.appendChild(s); b.append(p, n); b.addEventListener('click', () => window.Picker.choose(i.id, $('keep').checked)); $('list').appendChild(b);
  }
  $('no').addEventListener('click', () => window.Picker.choose(null));
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') window.Picker.choose(null); });
  const first = $('list').querySelector('button'); if (first) first.focus();
})();
