// public/voice-clone.js — the "My voice" panel in the menu: upload a recording, SHERZ speaks in that voice in live voice mode.
// The server decides everything (limits, consent record); this file only collects the file + consent and shows the state.
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const tr = (s) => (window.SherzI18n && window.SherzI18n.t ? window.SherzI18n.t(s) : s);
  const MIN_S = 20, MAX_S = 300, MAX_BYTES = 12 * 1024 * 1024;
  const B = () => window.__sherzVoiceBridge;
  let st = null, busy = false;

  const MSG = {
    consent_required: 'Please confirm the permission statement first.',
    account_required: 'Sign in to create a custom voice.',
    ip_limit: 'Too many custom voices were created from this network. Try again from another network.',
    already_have: 'You already have a custom voice. Delete it to make a new one.',
    audio_too_short: 'The recording is too short. Please use at least 30 seconds of clear speech.',
    audio_too_long: 'The recording is too long. Please use under 5 minutes.',
    audio_too_large: 'The file is too big (12 MB maximum).',
    audio_invalid: 'That file is not a supported audio recording.',
    provider_rejected: 'The voice could not be created from this recording. Try a clearer one.',
    rate_limited: 'Too many tries. Please wait a while.',
    not_configured: 'Custom voices are not available right now.',
    unauthorized: 'Please sign in again.',
  };
  const say = (code) => tr(MSG[code] || 'Something went wrong. Please try again.');

  async function api(path, opts = {}) {
    const base = (B() && B().apiUrl ? B().apiUrl('') : '') || location.origin;
    const h = Object.assign({}, opts.headers || {}); const tok = B() && B().getToken && B().getToken(); if (tok) h.Authorization = 'Bearer ' + tok;
    const r = await fetch(base.replace(/\/$/, '') + '/api/voice-clone' + path, Object.assign({}, opts, { headers: h }));
    const j = await r.json().catch(() => ({ ok: false, error: 'server_error' }));
    return j;
  }

  function seconds(file) {                                    // best effort: the browser decodes it just to learn the length
    return new Promise((res) => {
      try {
        const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return res(null);
        const fr = new FileReader();
        fr.onload = () => { const c = new AC(); c.decodeAudioData(fr.result, (b) => { try { c.close(); } catch (e) { /* ok */ } res(b.duration); }, () => { try { c.close(); } catch (e) { /* ok */ } res(null); }); };
        fr.onerror = () => res(null); fr.readAsArrayBuffer(file);
      } catch (e) { res(null); }
    });
  }

  function paint(msg) {
    const sec = $('hubCloneSec'); if (!sec) return;
    const has = st && st.has;
    sec.hidden = !(st && st.available);
    $('cloneNew').hidden = !!has; $('cloneHave').hidden = !has;
    if (has) { $('cloneName').textContent = st.name || ''; $('cloneActive').checked = !!st.active; }
    $('cloneCreate').disabled = busy || !$('cloneConsent').checked || !$('cloneFile').files.length;
    $('cloneCreate').textContent = busy ? tr('Creating your voice…') : tr('Create my voice');
    $('cloneDelete').disabled = busy; $('cloneActive').disabled = busy;
    const n = $('cloneNote'); n.textContent = msg || ''; n.classList.toggle('err', !!msg && msg.error);
  }

  async function refresh() {
    try { const j = await api('/status'); if (j.ok) st = j; else if (j.error === 'account_required') st = { available: true, has: false, accountRequired: true }; else st = null; } catch (e) { st = null; }
    paint(st && st.accountRequired ? tr(MSG.account_required) : '');
  }

  async function create() {
    const f = $('cloneFile').files[0]; if (!f || busy) return;
    if (f.size > MAX_BYTES) return paint(Object.assign(new String(say('audio_too_large')), { error: 1 }));
    const s = await seconds(f);
    if (s != null && s < MIN_S) return paint(Object.assign(new String(say('audio_too_short')), { error: 1 }));
    if (s != null && s > MAX_S) return paint(Object.assign(new String(say('audio_too_long')), { error: 1 }));
    busy = true; paint(tr('This takes up to half a minute.'));
    const fd = new FormData();
    fd.append('name', ($('cloneNameIn').value || '').trim()); fd.append('consent', (st && st.consentVersion) || 'v1'); fd.append('audio', f, f.name || 'sample');   // the file goes last
    let j; try { j = await api('/create', { method: 'POST', body: fd }); } catch (e) { j = { ok: false, error: 'server_error' }; }
    busy = false;
    if (j.ok) { st = Object.assign({ available: true, consentVersion: st && st.consentVersion }, j); $('cloneFile').value = ''; $('cloneConsent').checked = false; paint(tr('Your voice is ready. It is used the next time you start a voice session.')); }
    else paint(Object.assign(new String(say(j.error)), { error: 1 }));
  }

  function boot() {
    if (!$('hubCloneSec') || boot.done) return; boot.done = true;
    $('cloneConsent').addEventListener('change', () => paint(''));
    $('cloneFile').addEventListener('change', () => paint(''));
    $('cloneCreate').addEventListener('click', create);
    $('cloneActive').addEventListener('change', async () => { busy = true; paint(''); const j = await api('/active', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ on: $('cloneActive').checked }) }).catch(() => ({ ok: false })); busy = false; if (j.ok) st = Object.assign({}, st, j); paint(j.ok ? '' : Object.assign(new String(say(j.error)), { error: 1 })); });
    $('cloneDelete').addEventListener('click', async () => {
      if (!window.confirm(tr('Delete your custom voice? It is removed from our voice provider too.'))) return;
      busy = true; paint(''); const j = await api('/', { method: 'DELETE' }).catch(() => ({ ok: false })); busy = false;
      if (j.ok) { st = Object.assign({}, st, j); paint(tr('Your custom voice was deleted.')); } else paint(Object.assign(new String(say(j.error)), { error: 1 }));
    });
    refresh();
    window.addEventListener('sherz:online', refresh);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => setTimeout(boot, 600)); else setTimeout(boot, 600);
  setTimeout(boot, 2500);
  window.SherzVoiceClone = { refresh };
})();
