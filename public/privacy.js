// public/privacy.js — "Privacy" section in the menu: one plain sentence + three one-tap controls (delete memories, delete my voice, export my data).
(function () {
  'use strict';
  const tr = (s) => (window.SherzI18n && window.SherzI18n.t ? window.SherzI18n.t(s) : s);
  const B = () => window.__sherzVoiceBridge;
  const base = () => ((B() && B().apiUrl ? B().apiUrl('') : '') || location.origin).replace(/\/$/, '');
  const headers = () => { const h = {}; const tok = B() && B().getToken && B().getToken(); if (tok) h.Authorization = 'Bearer ' + tok; return h; };
  let sec = null, note = null, voiceBtn = null;

  // the promise has to be TRUE for what is running: on-device wake word → audio leaves only after "SHERZ"; the browser stand-in uses the browser's speech service while waiting
  function sentence() {
    const W = window.SherzWake; const st = W && W.status ? W.status() : null;
    if (st && st.on && st.cloud) return tr('Wake word is on: in this browser, the browser’s own speech service hears the waiting audio. SHERZ receives your voice only after you say “SHERZ”.');
    if (st && st.on) return tr('SHERZ hears you only after you say “SHERZ” — until then, your voice stays on this device.');
    return tr('Your microphone is off. SHERZ hears you only when you start voice yourself or switch the wake word on, and nothing is sent before “SHERZ”.');
  }
  const say = (m, err) => { if (!note) return; note.textContent = m || ''; note.classList.toggle('err', !!err); };

  async function call(path, opts) {
    const r = await fetch(base() + path, Object.assign({}, opts || {}, { headers: Object.assign(headers(), (opts && opts.headers) || {}) }));
    return r;
  }
  async function wipeMemories(btn) {
    if (!window.confirm(tr('Delete everything SHERZ remembers about you? This cannot be undone.'))) return;
    btn.disabled = true;
    try {
      const r = await call('/api/privacy/memories', { method: 'DELETE' }); const j = await r.json().catch(() => ({}));
      if (r.ok && j.ok) { say(tr('All memories deleted.')); document.dispatchEvent(new CustomEvent('sherz:memories-cleared')); try { const l = document.getElementById('memList'), c = document.getElementById('memCount'); if (l) l.innerHTML = ''; if (c) c.textContent = '0'; } catch (e) { /* the memory panel refreshes on the next open */ } }
      else say(tr('Something went wrong. Please try again.'), true);
    } catch (e) { say(tr('Something went wrong. Please try again.'), true); }
    btn.disabled = false;
  }
  async function wipeVoice(btn) {
    if (!window.confirm(tr('Delete your custom voice? It is removed from our voice provider too.'))) return;
    btn.disabled = true;
    try {
      const r = await call('/api/voice-clone', { method: 'DELETE' }); const j = await r.json().catch(() => ({}));
      if (r.ok && j.ok) { say(tr('Your custom voice was deleted.')); if (window.SherzVoiceClone) window.SherzVoiceClone.refresh(); checkVoice(); }
      else say(tr('Something went wrong. Please try again.'), true);
    } catch (e) { say(tr('Something went wrong. Please try again.'), true); }
    btn.disabled = false;
  }
  async function exportData(btn) {
    btn.disabled = true;
    try {
      const r = await call('/api/privacy/export');
      if (!r.ok) throw new Error('bad');
      const blob = await r.blob(); const a = document.createElement('a');
      a.href = URL.createObjectURL(blob); a.download = 'sherz-my-data.json'; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000); say(tr('Your data was downloaded.'));
    } catch (e) { say(tr('Something went wrong. Please try again.'), true); }
    btn.disabled = false;
  }
  async function checkVoice() {                                   // the "delete my voice" button only shows when there is a voice to delete
    if (!voiceBtn) return;
    try { const r = await call('/api/voice-clone/status'); const j = await r.json(); voiceBtn.hidden = !(j && j.ok && j.has); } catch (e) { voiceBtn.hidden = true; }
  }

  function build() {
    if (sec || document.getElementById('hubPrivacySec')) return;
    const anchor = document.getElementById('hubCloneSec') || document.getElementById('hubWakeSec'); if (!anchor || !anchor.parentNode) return;
    sec = document.createElement('div'); sec.className = 'hub-sec'; sec.id = 'hubPrivacySec';
    sec.innerHTML = '<h4 class="hub-h"></h4><div class="hub-note" id="privSentence"></div>' +
      '<button type="button" class="btn" id="privWipeMem"></button><button type="button" class="btn" id="privWipeVoice" hidden></button><button type="button" class="btn" id="privExport"></button>' +
      '<div class="hub-note" id="privNote" role="status" aria-live="polite"></div>';
    anchor.parentNode.insertBefore(sec, anchor.nextSibling);
    sec.querySelector('h4').textContent = tr('Privacy');
    const mem = sec.querySelector('#privWipeMem'), exp = sec.querySelector('#privExport'); voiceBtn = sec.querySelector('#privWipeVoice'); note = sec.querySelector('#privNote');
    mem.textContent = tr('Delete all memories'); voiceBtn.textContent = tr('Delete my voice'); exp.textContent = tr('Export my data');
    mem.addEventListener('click', () => wipeMemories(mem)); voiceBtn.addEventListener('click', () => wipeVoice(voiceBtn)); exp.addEventListener('click', () => exportData(exp));
    const paint = () => { const s = sec.querySelector('#privSentence'); if (s) s.textContent = sentence(); };
    paint(); if (window.SherzWake && window.SherzWake.onChange) window.SherzWake.onChange(paint);
    checkVoice(); window.addEventListener('sherz:online', checkVoice);
  }
  function boot() { build(); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => setTimeout(boot, 700)); else setTimeout(boot, 700);
  setTimeout(boot, 2600);
  window.SherzPrivacy = { sentence };
})();
