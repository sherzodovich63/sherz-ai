'use strict';
(() => {
  const $ = (id) => document.getElementById(id); let now = null, armed = false;
  window.Panel.onShow((d) => {
    now = d; armed = false; document.documentElement.lang = d.lang; const w = d.words;
    $('name').textContent = d.name; $('stop').textContent = w.stop; $('what').textContent = d.what; $('why').textContent = d.why || ''; $('text').hidden = !d.text; $('text').textContent = d.text || ''; $('why').hidden = !!d.text;
    $('risk').hidden = !d.risky; $('risk').textContent = w.risk; $('row').hidden = !d.ask; $('yes').textContent = w.yes; $('yes').className = ''; $('no').textContent = w.no; $('wrong').textContent = w.wrong; $('wrong').hidden = !d.place;
  });
  const say = (a) => { if (now && now.ask) { const id = now.id; now = { ...now, ask: false }; $('row').hidden = true; window.Panel.answer(id, a); } };
  $('yes').addEventListener('click', () => { if (now && now.risky && !armed) { armed = true; $('yes').textContent = now.words.sure; $('yes').className = 'sure'; return; } say('yes'); });
  $('no').addEventListener('click', () => say('no')); $('wrong').addEventListener('click', () => say('wrong')); $('stop').addEventListener('click', () => window.Panel.answer(now ? now.id : 0, 'stop'));
  window.Panel.ready();
})();
