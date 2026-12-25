'use strict';
(() => {
  const $ = (id) => document.getElementById(id); let now = null, armed = false;
  if (location.hash === '#orb') {                                                 // the small orb in the corner of the screen
    document.documentElement.className = 'orb';
    window.Panel.onOrb((d) => { document.documentElement.lang = d.lang; document.body.className = d.state; if ($('mark').src !== d.mark) $('mark').src = d.mark; $('ball').title = d.title; });
    $('ball').addEventListener('click', () => window.Panel.orbDo('open')); $('ball').addEventListener('contextmenu', (e) => { e.preventDefault(); window.Panel.orbDo('menu'); });
    window.Panel.orbReady(); return;
  }
  window.Panel.onShow((d) => {
    now = d; armed = false; document.documentElement.lang = d.lang; if ($('logo').src !== d.mark) $('logo').src = d.mark; $('box').className = d.risky ? 'danger' : ''; const w = d.words;
    $('name').textContent = d.name; $('stop').textContent = w.stop; $('what').textContent = d.what; $('why').textContent = d.why || ''; $('text').hidden = !d.text; $('text').textContent = d.text || ''; $('why').hidden = !d.why || !!(d.steps && d.steps.length);
    $('steps').hidden = !(d.steps && d.steps.length); $('steps').textContent = ''; (d.steps || []).forEach((s, i) => { const li = document.createElement('li'), n = document.createElement('b'), x = document.createElement('div'); n.textContent = i + 1; x.textContent = s.what; if (s.text) { const q = document.createElement('q'); q.textContent = s.text; x.appendChild(q); } li.append(n, x); $('steps').appendChild(li); }); $('steps').scrollTop = 0;
    $('risk').hidden = !(d.risky || d.once); $('risk').className = d.once ? '' : 'danger'; $('risk').textContent = w.risk; $('row').hidden = !d.ask; $('yes').textContent = w.yes; $('yes').className = ''; $('no').textContent = w.no; $('wrong').textContent = w.wrong; $('wrong').hidden = !d.place;
    if (d.ask) window.Panel.size($('box').offsetHeight + 28);      // the window fits the card
  });
  const say = (a) => { if (now && now.ask) { const id = now.id; now = { ...now, ask: false }; $('row').hidden = true; window.Panel.answer(id, a); } };
  $('yes').addEventListener('click', () => { if (now && now.risky && !armed) { armed = true; $('yes').textContent = now.words.sure; $('yes').className = 'sure'; return; } say('yes'); });
  $('no').addEventListener('click', () => say('no')); $('wrong').addEventListener('click', () => say('wrong')); $('stop').addEventListener('click', () => window.Panel.answer(now ? now.id : 0, 'stop'));
  window.Panel.ready();
})();
