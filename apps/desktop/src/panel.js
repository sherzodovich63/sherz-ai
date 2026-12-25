'use strict';
(() => {
  const $ = (id) => document.getElementById(id); let now = null, armed = false;
  if (location.hash === '#orb') {                                                 // the small orb in the corner of the screen
    document.documentElement.className = 'orb';
    window.Panel.onOrb((d) => {
      const said = $('said'), low = said.scrollHeight - said.scrollTop - said.clientHeight < 40; document.documentElement.lang = d.lang; $('orb').className = d.busy ? d.state : ''; if ($('mark').src !== d.mark) $('mark').src = d.mark;
      $('card').hidden = !d.card; $('state').textContent = d.busy ? d.words.state : 'SHERZ'; $('hush').hidden = !(d.live || d.state === 'speaking'); $('hush').textContent = d.words.stop; $('open').textContent = d.words.open; $('hide').title = d.words.close; $('ball').title = d.busy ? d.words.state : 'SHERZ'; $('words').placeholder = d.words.say; $('send').textContent = d.words.send;
      if (said.textContent !== d.text) { said.textContent = d.text; if (low) said.scrollTop = said.scrollHeight; }
    });
    $('ball').addEventListener('click', () => window.Panel.orbDo('card')); $('open').addEventListener('click', () => window.Panel.orbDo('open')); $('hide').addEventListener('click', () => window.Panel.orbDo('close')); $('hush').addEventListener('click', () => window.Panel.orbDo('stop'));
    $('words').addEventListener('mousedown', () => window.Panel.orbDo('type'));
    $('ask').addEventListener('submit', (e) => { e.preventDefault(); const v = $('words').value.trim(); if (v) { $('words').value = ''; window.Panel.orbDo('say', v); } });
    window.Panel.orbReady(); return;
  }
  window.Panel.onShow((d) => {
    now = d; armed = false; document.documentElement.lang = d.lang; const w = d.words;
    $('name').textContent = d.name; $('stop').textContent = w.stop; $('what').textContent = d.what; $('why').textContent = d.why || ''; $('text').hidden = !d.text; $('text').textContent = d.text || ''; $('why').hidden = !!d.text || !!(d.steps && d.steps.length);
    $('steps').hidden = !(d.steps && d.steps.length); $('steps').textContent = ''; (d.steps || []).forEach((s, i) => { const li = document.createElement('li'), n = document.createElement('b'), x = document.createElement('div'); n.textContent = i + 1; x.textContent = s.what; if (s.text) { const q = document.createElement('q'); q.textContent = s.text; x.appendChild(q); } li.append(n, x); $('steps').appendChild(li); }); $('steps').scrollTop = 0;
    $('risk').hidden = !d.risky; $('risk').textContent = w.risk; $('row').hidden = !d.ask; $('yes').textContent = w.yes; $('yes').className = ''; $('no').textContent = w.no; $('wrong').textContent = w.wrong; $('wrong').hidden = !d.place;
  });
  const say = (a) => { if (now && now.ask) { const id = now.id; now = { ...now, ask: false }; $('row').hidden = true; window.Panel.answer(id, a); } };
  $('yes').addEventListener('click', () => { if (now && now.risky && !armed) { armed = true; $('yes').textContent = now.words.sure; $('yes').className = 'sure'; return; } say('yes'); });
  $('no').addEventListener('click', () => say('no')); $('wrong').addEventListener('click', () => say('wrong')); $('stop').addEventListener('click', () => window.Panel.answer(now ? now.id : 0, 'stop'));
  window.Panel.ready();
})();
