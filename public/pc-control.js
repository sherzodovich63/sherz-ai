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
  async function run(goal) {
    if (!can || running) return; running = true; const history = [];
    try {
      let r = await H.controlStart(goal);
      if (!r || !r.ok) { tell(t(WHY[(r && r.error) || 'failed'] || '')); return; }
      for (;;) {
        const fd = new FormData(); fd.append('image', new File([r.jpeg], 'screen.jpg', { type: 'image/jpeg' })); fd.append('mediaInfo', '{"kind":"screen"}'); fd.append('goal', goal); fd.append('history', JSON.stringify(history)); fd.append('lang', B().lang ? B().lang() : '');
        let a = null, limit = false; try { const x = await B().fetch(B().apiUrl('/api/control/step'), { method: 'POST', body: fd }); limit = x.status === 429; a = x.ok ? (await x.json()).action : null; } catch (e) { a = null; }
        if (!a) { await H.controlEnd('failed'); tell(t(limit ? 'The hourly limit for working on the computer is reached. Try again later.' : 'SHERZ could not decide on the next step. Try again in a moment.')); return; }
        if (a.type === 'done' || a.type === 'stuck') { await H.controlEnd('finished'); tell(a.say); return; }
        r = await H.controlAct(a);
        if (!r || !r.ok) { tell(t(WHY[(r && r.stopped) || 'failed'] || '')); return; }
        history.push({ did: did(a), result: r.result });
      }
    } catch (e) { console.warn('[control]', e && e.message); try { await H.controlEnd('failed'); } catch (x) { /* the app is closing */ } } finally { running = false; }
  }
  window.SherzControl = { can, run, get running() { return running; } };
})();
