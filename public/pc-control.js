/* public/pc-control.js — "do it for me" in the desktop app. SHERZ wrote a goal (lib/screenAsk.js, CONTROL mark); this file only carries pictures to the server and suggested actions back.
 * The window picker, the approval panel, the rules and the Stop key belong to the app itself (apps/desktop/src/control.cjs): this page cannot approve anything. */
(function () {
  'use strict';
  const H = window.SherzNativeHost, B = () => window.__sherzVoiceBridge || {}, t = (k, v) => (window.SherzI18n ? window.SherzI18n.t(k, v) : String(k).replace(/\{(\d)\}/g, (_, i) => (v && v[+i]) ?? ''));
  const can = !!(H && H.controlStart && H.os === 'win32'); let running = false;
  const WHY = {
    off: 'Using the mouse and keyboard is switched off in the SHERZ tray menu.', busy: 'SHERZ is already working in a window.', private: 'That window looks private, so SHERZ does not work in it.', system: 'SHERZ does not work in command lines and system tools.', own: 'SHERZ does not work in its own window.',
    nostop: 'The Stop key (Ctrl+Alt+S) is used by another program, so SHERZ did not start.', gone: 'The window was closed, so SHERZ stopped.', hand: 'You moved the mouse, so SHERZ stopped.', stopped: 'Stopped.', time: 'SHERZ stopped because this took too long.', steps: 'SHERZ stopped after 40 actions. Ask again to go on.', failed: 'Something went wrong, so SHERZ stopped.', canceled: '',
  };
  const tell = (text) => { if (text && B().addAi) B().addAi().set(text); };
  const did = (a) => a.type + (a.text ? ` "${a.text.slice(0, 80)}"` : a.keys ? ' ' + a.keys.join('+') : '') + (a.label ? ` on "${a.label}"` : '');
  const post = (jpeg, fields) => { const fd = new FormData(); fd.append('image', new File([jpeg], 'screen.jpg', { type: 'image/jpeg' })); fd.append('mediaInfo', '{"kind":"screen"}'); for (const k of Object.keys(fields)) fd.append(k, fields[k]); return B().fetch(B().apiUrl('/api/control/step'), { method: 'POST', body: fd }); };
  /** aims again in an enlarged picture around each place → the names of things that are not where they should be */
  async function aim(goal, list) {
    const missing = []; if (!H.controlZoom) return missing;
    await Promise.all(list.filter((a) => /click$/.test(a.type) && a.label).map(async (a) => {
      try {
        const z = await H.controlZoom(a.x, a.y); if (!z || !z.ok) return; const x = await post(z.jpeg, { goal, find: a.label, say: a.say || '' }), p = x.ok ? await x.json() : null; if (!p) return;
        if (p.found === false) missing.push(a.label); else if (typeof p.x === 'number' && typeof p.y === 'number') { a.x = z.box.x + p.x / 1000 * z.box.width; a.y = z.box.y + p.y / 1000 * z.box.height; }
      } catch (e) { /* the first aim stays */ }
    }));
    return missing;
  }
  async function run(goal) {
    if (!can || running) return; running = true; const history = []; let again = 0;
    try {
      let r = await H.controlStart(goal);
      if (!r || !r.ok) { tell(t(WHY[(r && r.error) || 'failed'] || '')); return; }
      for (;;) {
        let list = null, limit = false; try { const x = await post(r.jpeg, { goal, history: JSON.stringify(history), lang: B().lang ? B().lang() : '' }); limit = x.status === 429; const j = x.ok ? await x.json() : null; list = j && (j.actions || (j.action && [j.action])); } catch (e) { list = null; }
        const a = list && list[0]; if (!a) { await H.controlEnd('failed'); tell(t(limit ? 'The hourly limit for working on the computer is reached. Try again later.' : 'SHERZ could not decide on the next step. Try again in a moment.')); return; }
        if (a.type === 'done' || a.type === 'stuck') { await H.controlEnd('finished'); tell(a.say); return; }
        const missing = await aim(goal, list);
        if (missing.length && again < 2) { again++; history.push({ did: `looked closer for "${missing.join('", "')}"`, result: 'it is not at that place: look again' }); continue; }
        again = 0; r = await H.controlAct(list);
        if (!r || !r.ok) { tell(t(WHY[(r && r.stopped) || 'failed'] || '')); return; }
        (r.results || [r.result]).forEach((x, i) => history.push({ did: list[i] ? did(list[i]) : 'next step', result: x }));
      }
    } catch (e) { console.warn('[control]', e && e.message); try { await H.controlEnd('failed'); } catch (x) { /* the app is closing */ } } finally { running = false; }
  }
  // ───────── the orb in the corner of the screen (the app draws it, see main.cjs): it is told what SHERZ is doing, and what is typed there is sent like a normal message ─────────
  if (H && H.orb) {
    let mode = 'idle', old = null, sent = '', timer = null;
    const live = () => !!(window.SherzVoice && window.SherzVoice.active), working = () => live() || running || ['thinking', 'responding', 'speaking'].includes(mode), last = () => Array.from(document.querySelectorAll('.bubble')).pop() || null;
    let was = false;
    const report = () => {
      const busy = working(), b = last(); if (busy && !was && mode !== 'speaking' && b && b._raw) old = b; was = busy;                                 // a new question does not start with the reply of an hour ago
      const text = b && b !== old && b.classList.contains('ai') ? String(b._raw || '').replace(/[*_`#>]+/g, '').trim() : '', d = { state: mode === 'responding' ? 'thinking' : mode, live: live(), busy, text }, s = JSON.stringify(d);
      if (s !== sent) { sent = s; H.orb(d); }
      if (busy && !timer) timer = setInterval(report, 350); else if (!busy && timer) { clearInterval(timer); timer = null; setTimeout(report, 600); }
    };
    const hook = () => { const f = window.__orbSetState; if (!f || f.sherzOrb) return; window.__orbSetState = (s) => { f(s); mode = s === 'transcribing' ? 'thinking' : String(s || 'idle'); report(); }; window.__orbSetState.sherzOrb = true; };
    hook(); window.addEventListener('load', () => { hook(); setInterval(report, 3000); });
    H.onOrbStop(() => { try { if (window.SherzVoice && window.SherzVoice.active) window.SherzVoice.end(); } catch (e) { /* closed already */ } if (window.__ttsStop) window.__ttsStop(); });
    H.onOrbSay((text) => {
      const box = document.getElementById('text'), send = document.getElementById('send'); if (!box || !send) return;
      const draft = box.value, put = (v) => { box.value = v; box.dispatchEvent(new Event('input', { bubbles: true })); }; put(text); send.click(); if (draft) setTimeout(() => { if (!box.value) put(draft); }, 400);      // an unfinished message in the main window stays there
    });
  }
  window.SherzControl = { can, run, get running() { return running; } };
})();
