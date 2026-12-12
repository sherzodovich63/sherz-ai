/* account-security.js
 * SHERZ — age (13+), this device's sign-in, and the "Security & data" screen:
 *   • birth month + year (never the exact day); under 13 → the app is closed
 *   • the device registers itself after sign-in, so "sign out this device" works and a new device raises an alert
 *   • Security & data: alerts, devices, recent activity, download my data, delete my account
 * Needs: window.__sherzAuth (index.html), window.apiUrl, optional window.SherzI18n / window.SherzNative.
 * Everything here fails quietly: a problem in this file never stops the chat.
 */
(function () {
  'use strict';

  const MIN_AGE = 13;
  const LS = {
    get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch (e) {} },
    del(k) { try { localStorage.removeItem(k); } catch (e) {} },
  };
  const t = (s, a) => (window.SherzI18n && typeof window.SherzI18n.t === 'function') ? window.SherzI18n.t(s, a) : String(s).replace(/\{(\d)\}/g, (_, i) => (a && a[+i] != null ? a[+i] : ''));
  const lang = () => String((window.SherzI18n && window.SherzI18n.lang) || document.documentElement.lang || 'en').slice(0, 2);
  const api = (p) => (typeof window.apiUrl === 'function' ? window.apiUrl(p) : p);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const $ = (id) => document.getElementById(id);
  const A = () => window.__sherzAuth || null;
  const payload = (tok) => { try { return JSON.parse(atob(String(tok).split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))); } catch (e) { return null; } };

  /* ───────────── age ───────────── */
  function monthNames() {
    let f; try { f = new Intl.DateTimeFormat(lang(), { month: 'long' }); } catch (e) { f = new Intl.DateTimeFormat('en', { month: 'long' }); }
    return Array.from({ length: 12 }, (_, i) => { const s = f.format(new Date(2020, i, 1)); return s.charAt(0).toUpperCase() + s.slice(1); });
  }
  function oldEnough(y, m, now) {                                       // same rule as the server: the whole birth month must be behind the person
    now = now || new Date();
    return now.getFullYear() * 12 + (now.getMonth() + 1) > (y + MIN_AGE) * 12 + m;
  }
  function validBirth(y, m, now) {
    now = now || new Date();
    if (!Number.isInteger(y) || !Number.isInteger(m) || m < 1 || m > 12 || y < 1900) return false;
    return !(y > now.getFullYear() || (y === now.getFullYear() && m > now.getMonth() + 1));
  }
  function fillAgeSelects(mSel, ySel) {
    if (!mSel || !ySel) return;
    const names = monthNames(), cy = new Date().getFullYear();
    mSel.innerHTML = '<option value="">' + esc(t('Month')) + '</option>' + names.map((n, i) => '<option value="' + (i + 1) + '">' + esc(n) + '</option>').join('');
    let ys = '<option value="">' + esc(t('Year')) + '</option>';
    for (let y = cy; y >= cy - 100; y--) ys += '<option value="' + y + '">' + y + '</option>';
    ySel.innerHTML = ys;
  }
  function readAge(mSel, ySel) {
    const m = parseInt(mSel && mSel.value, 10), y = parseInt(ySel && ySel.value, 10);
    return validBirth(y, m) ? { year: y, month: m } : null;
  }
  const storedBirth = () => { const v = LS.get('sherz_dob'); const m = /^(\d{4})-(\d{1,2})$/.exec(v || ''); return m ? { year: +m[1], month: +m[2] } : null; };
  const storeBirth = (b) => LS.set('sherz_dob', b.year + '-' + b.month);

  function wipeLocal(keepFlags) {                                        // forget everything this device kept for the person
    try {
      const keys = []; for (let i = 0; i < localStorage.length; i++) keys.push(localStorage.key(i));
      keys.forEach((k) => { if (k && k.indexOf('sherz_') === 0 && k !== 'sherz_device_id' && !(keepFlags && k === 'sherz_age_block')) LS.del(k); });
    } catch (e) {}
  }
  function showBlock() {
    if ($('ageBlock')) return;
    const d = document.createElement('div');
    d.id = 'ageBlock'; d.className = 'sec-overlay sec-block'; d.setAttribute('role', 'alertdialog'); d.setAttribute('aria-modal', 'true');
    d.innerHTML = '<div class="sec-card"><div class="sec-ico" aria-hidden="true">13+</div><h2 class="sec-h">' + esc(t('SHERZ is for people aged 13 and over')) + '</h2>' +
      '<p class="sec-p">' + esc(t('Please come back when you are 13. Nothing about you has been saved.')) + '</p></div>';
    document.body.appendChild(d);
    document.documentElement.classList.add('sec-locked');
  }
  function blockAndForget() { LS.set('sherz_age_block', '1'); wipeLocal(true); showBlock(); }

  /* ask for the birth month + year (blocking, no way to dismiss) */
  function askAge(opts) {
    return new Promise((resolve) => {
      if ($('ageAsk')) return resolve(null);
      const d = document.createElement('div');
      d.id = 'ageAsk'; d.className = 'sec-overlay'; d.setAttribute('role', 'dialog'); d.setAttribute('aria-modal', 'true'); d.setAttribute('aria-labelledby', 'ageAskT');
      d.innerHTML = '<div class="sec-card"><h2 class="sec-h" id="ageAskT">' + esc(t('One quick thing')) + '</h2>' +
        '<p class="sec-p">' + esc(t('Your birth month and year. SHERZ is for people aged 13 and over. We never ask for the exact day.')) + '</p>' +
        '<div class="sec-age"><select id="ageAskM" class="sec-input" aria-label="' + esc(t('Month')) + '"></select><select id="ageAskY" class="sec-input" aria-label="' + esc(t('Year')) + '"></select></div>' +
        '<p id="ageAskErr" class="sec-err" hidden></p>' +
        '<button id="ageAskGo" class="sec-btn sec-primary" type="button" disabled>' + esc(t('Continue')) + '</button></div>';
      document.body.appendChild(d);
      const m = $('ageAskM'), y = $('ageAskY'), go = $('ageAskGo'), err = $('ageAskErr');
      fillAgeSelects(m, y);
      const sync = () => { go.disabled = !readAge(m, y); };
      m.addEventListener('change', sync); y.addEventListener('change', sync);
      go.addEventListener('click', async () => {
        const b = readAge(m, y); if (!b) return;
        if (!oldEnough(b.year, b.month)) { d.remove(); blockAndForget(); return resolve({ underage: true }); }
        go.disabled = true; err.hidden = true;
        try { const r = opts && opts.save ? await opts.save(b) : { ok: true }; if (r && r.underage) { d.remove(); blockAndForget(); return resolve(r); } if (r && r.ok === false) throw new Error('save'); }
        catch (e) { err.textContent = t('Could not save. Check the connection and try again.'); err.hidden = false; go.disabled = false; return; }
        storeBirth(b); d.remove(); resolve({ ok: true, birth: b });
      });
      setTimeout(() => m.focus(), 50);
    });
  }

  /* ───────────── talking to the server ───────────── */
  async function authed(path, opts) {
    const a = A(); const tok = a && a.getToken && a.getToken(); if (!tok) throw new Error('no token');
    const o = Object.assign({ method: 'GET' }, opts || {});
    o.headers = Object.assign({ Authorization: 'Bearer ' + tok }, o.body ? { 'Content-Type': 'application/json' } : {}, o.headers || {});
    if (o.body && typeof o.body !== 'string') o.body = JSON.stringify(o.body);
    const r = await fetch(api(path), o);
    const j = await r.json().catch(() => ({}));
    return { status: r.status, ok: r.ok && j.ok !== false, json: j };
  }

  let memId = null;
  function deviceId() {
    let id = LS.get('sherz_device_id') || memId;
    if (!id || !/^[A-Za-z0-9_-]{16,64}$/.test(id)) {
      try { id = window.crypto.randomUUID().replace(/-/g, ''); }
      catch (e) { id = Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join(''); }
      LS.set('sherz_device_id', id);
    }
    memId = id; return id;
  }
  function platform() { const p = window.SherzNative && window.SherzNative.platform; return (p === 'android' || p === 'ios' || p === 'desktop') ? p : 'web'; }
  function deviceLabel() {
    const p = platform(), ua = navigator.userAgent || '';
    if (p === 'android') { const m = /Android [\d.]+; ([^;)]+?)(?: Build|\)|;)/.exec(ua); return 'Android' + (m ? ' (' + m[1].trim() + ')' : '') + ' · SHERZ app'; }
    if (p === 'ios') return 'iPhone / iPad · SHERZ app';
    if (p === 'desktop') return 'Computer · SHERZ app';
    return '';                                                            // the server describes browsers from the user agent
  }

  /* after sign-in: tell the server which device this is, and keep the token it returns (it names the device) */
  async function ensureSession() {
    const a = A(); const tok = a && a.getToken && a.getToken(); const p = payload(tok);
    if (!p || p.sid || String(p.id || '').indexOf('guest_') === 0) return;
    try {
      const r = await authed('/api/account/session', { method: 'POST', body: { deviceId: deviceId(), platform: platform(), label: deviceLabel() || undefined } });
      if (r.ok && r.json.token && a.setToken) a.setToken(r.json.token);
    } catch (e) { /* offline: tried again at the next start */ }
  }

  /* ───────────── Security & data screen ───────────── */
  const EVENT_TEXT = {
    signup: 'Account created', login: 'Signed in', google_login: 'Signed in with Google', login_failed: 'Wrong password attempt',
    login_locked: 'Sign-in paused after wrong passwords', login_after_failures: 'Signed in after wrong passwords', new_device: 'New device',
    device_signed_out: 'Device signed out', data_export: 'Data downloaded', age_confirmed: 'Age confirmed',
  };
  function alertText(e) {
    if (e.kind === 'new_device') return t('A new device signed in to your account: {0}', [e.device || t('Unknown device')]);
    if (e.kind === 'login_locked') return t('Several wrong passwords were tried on your account. Sign-in was paused for 15 minutes.');
    if (e.kind === 'login_after_failures') return t('Someone tried a wrong password {0} times before a successful sign-in.', [(e.meta && e.meta.failed) || 'several']);
    return t(EVENT_TEXT[e.kind] || e.kind);
  }
  function ago(iso) {
    const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
    let rtf; try { rtf = new Intl.RelativeTimeFormat(lang(), { numeric: 'auto' }); } catch (e) { rtf = null; }
    const pick = s < 90 ? [0, 'second'] : s < 3600 ? [Math.round(s / 60), 'minute'] : s < 86400 ? [Math.round(s / 3600), 'hour'] : [Math.round(s / 86400), 'day'];
    if (!rtf) return pick[0] + ' ' + pick[1] + ' ago';
    return pick[0] === 0 ? rtf.format(0, 'second') : rtf.format(-pick[0], pick[1]);
  }

  let summary = null, sheet = null;
  function setBadge(n) {
    ['btnLeftPanel', 'menuAvatar'].forEach((id) => { const el = $(id); if (el) el.classList.toggle('has-alert', n > 0); });
    const row = $('secHubBtn'); if (row) row.classList.toggle('has-alert', n > 0);
  }
  async function loadSummary() {
    const r = await authed('/api/account/security');
    if (r.status === 401 || r.status === 403) { if (r.json && r.json.code === 'session_revoked' && window.__signOut) window.__signOut(); return null; }
    if (!r.ok) return null;
    summary = r.json; setBadge(summary.unseenAlerts || 0); return summary;
  }

  function closeSheet() { if (!sheet) return; sheet.remove(); sheet = null; document.removeEventListener('keydown', onKey, true); document.documentElement.classList.remove('sec-locked'); }
  function onKey(e) { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeSheet(); } }

  function renderSheet() {
    if (!sheet || !summary) return;
    const s = summary, alerts = (s.events || []).filter((e) => e.alert && !e.seen);
    const devices = s.devices || [];
    const others = devices.filter((d) => !d.current).length;
    const b = s.birth ? new Date(s.birth.year, s.birth.month - 1, 1) : null;
    let birth = ''; if (b) { try { birth = new Intl.DateTimeFormat(lang(), { month: 'long', year: 'numeric' }).format(b); } catch (e) { birth = s.birth.month + '/' + s.birth.year; } }
    sheet.querySelector('.sec-body').innerHTML =
      (alerts.length ? '<section class="sec-sec sec-alerts"><h3 class="sec-h3">' + esc(t('Needs your attention')) + '</h3>' +
        alerts.map((e) => '<div class="sec-alert"><span class="sec-warn" aria-hidden="true">!</span><div><div>' + esc(alertText(e)) + '</div><div class="sec-sub">' + esc(ago(e.at)) + '</div></div></div>').join('') +
        '<p class="sec-sub">' + esc(t('If this was not you, sign out the other devices below.')) + '</p></section>' : '') +
      '<section class="sec-sec"><h3 class="sec-h3">' + esc(t('Your devices')) + '</h3>' +
        (devices.length ? devices.map((d) => '<div class="sec-row"><div class="sec-grow"><div class="sec-t">' + esc(d.label) + (d.current ? ' <span class="sec-pill">' + esc(t('This device')) + '</span>' : '') + '</div>' +
          '<div class="sec-sub">' + esc(t('Last active {0}', [ago(d.lastSeenAt)])) + '</div></div>' +
          (d.current ? '' : '<button class="sec-btn sec-small" type="button" data-act="signout" data-id="' + esc(d.id) + '">' + esc(t('Sign out')) + '</button>') + '</div>').join('')
          : '<p class="sec-sub">' + esc(t('No devices yet.')) + '</p>') +
        (others > 0 ? '<button class="sec-btn" type="button" data-act="signout-others">' + esc(t('Sign out all other devices')) + '</button>' : '') +
      '</section>' +
      '<section class="sec-sec"><h3 class="sec-h3">' + esc(t('Recent activity')) + '</h3>' +
        ((s.events || []).slice(0, 10).map((e) => '<div class="sec-row sec-ev"><div class="sec-grow"><div class="sec-t">' + esc(t(EVENT_TEXT[e.kind] || e.kind)) + '</div>' +
          '<div class="sec-sub">' + esc([e.device, ago(e.at)].filter(Boolean).join(' · ')) + '</div></div></div>').join('') || '<p class="sec-sub">' + esc(t('Nothing yet.')) + '</p>') +
      '</section>' +
      '<section class="sec-sec"><h3 class="sec-h3">' + esc(t('Your data')) + '</h3>' +
        (birth ? '<p class="sec-sub">' + esc(t('Born {0}', [birth])) + '</p>' : '') +
        '<button class="sec-btn" type="button" data-act="export">' + esc(t('Download my data')) + '</button>' +
        '<p class="sec-sub">' + esc(t('A file with everything SHERZ keeps about you: chats, memory, Work Spaces and settings.')) + '</p>' +
        '<div id="secDelBox"><button class="sec-btn sec-danger" type="button" data-act="delete-open">' + esc(t('Delete my account')) + '</button></div>' +
      '</section>';
  }

  async function openSheet() {
    if (sheet) return;
    document.documentElement.classList.add('sec-locked');
    sheet = document.createElement('div'); sheet.id = 'secSheet'; sheet.className = 'sec-overlay'; sheet.setAttribute('role', 'dialog'); sheet.setAttribute('aria-modal', 'true'); sheet.setAttribute('aria-labelledby', 'secT');
    sheet.innerHTML = '<div class="sec-card sec-wide"><div class="sec-head"><h2 class="sec-h" id="secT">' + esc(t('Security & data')) + '</h2>' +
      '<button class="sec-x" type="button" data-act="close" aria-label="' + esc(t('Close')) + '">✕</button></div><div class="sec-body"><p class="sec-sub">' + esc(t('Loading…')) + '</p></div></div>';
    document.body.appendChild(sheet);
    document.addEventListener('keydown', onKey, true);
    sheet.addEventListener('click', onSheetClick);
    const s = await loadSummary().catch(() => null);
    if (!sheet) return;
    if (!s) { sheet.querySelector('.sec-body').innerHTML = '<p class="sec-sub">' + esc(t('Could not load this. Check the connection and try again.')) + '</p>'; return; }
    renderSheet();
    if ((s.unseenAlerts || 0) > 0) authed('/api/account/security/seen', { method: 'POST' }).then(() => setBadge(0)).catch(() => {});   // seen once it has been shown
  }

  const armed = new Map();                                              // two-tap confirmation without pop-up dialogs
  function twoTap(btn, key, confirmText) {
    if (armed.get(key)) { clearTimeout(armed.get(key).timer); armed.delete(key); return true; }
    const original = btn.textContent; btn.textContent = confirmText; btn.classList.add('sec-armed');
    armed.set(key, { timer: setTimeout(() => { armed.delete(key); btn.textContent = original; btn.classList.remove('sec-armed'); }, 4500) });
    return false;
  }

  async function onSheetClick(e) {
    const btn = e.target.closest('[data-act]');
    if (!btn) { if (e.target === sheet) closeSheet(); return; }
    const act = btn.getAttribute('data-act');
    try {
      if (act === 'close') return closeSheet();
      if (act === 'signout') {
        if (!twoTap(btn, 'so' + btn.dataset.id, t('Tap again to confirm'))) return;
        btn.disabled = true; await authed('/api/account/devices/' + encodeURIComponent(btn.dataset.id) + '/signout', { method: 'POST' });
        await loadSummary(); renderSheet(); return;
      }
      if (act === 'signout-others') {
        if (!twoTap(btn, 'soo', t('Tap again to confirm'))) return;
        btn.disabled = true; await authed('/api/account/devices/signout-others', { method: 'POST' });
        await loadSummary(); renderSheet(); return;
      }
      if (act === 'export') {
        btn.disabled = true; const label = btn.textContent; btn.textContent = t('Preparing…');
        const r = await authed('/api/account/export-link');
        btn.disabled = false; btn.textContent = label;
        if (!r.ok || !r.json.path) throw new Error('link');
        const url = api(r.json.path);
        if (window.SherzNative && window.SherzNative.isNative && window.SherzNative.openExternal) window.SherzNative.openExternal(url);   // the phone's browser saves the file
        else { const a = document.createElement('a'); a.href = url; a.download = ''; document.body.appendChild(a); a.click(); a.remove(); }
        return;
      }
      if (act === 'delete-open') {
        $('secDelBox').innerHTML =
          '<p class="sec-warnp">' + esc(t('This permanently deletes your account, chats, memory, Work Spaces and files. It cannot be undone.')) + '</p>' +
          '<input id="secDelWord" class="sec-input" type="text" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="' + esc(t('Type DELETE to confirm')) + '">' +
          (summary && summary.hasPassword ? '<input id="secDelPw" class="sec-input" type="password" autocomplete="current-password" placeholder="' + esc(t('Password')) + '">' : '') +
          '<p id="secDelErr" class="sec-err" hidden></p>' +
          '<div class="sec-two"><button class="sec-btn" type="button" data-act="delete-cancel">' + esc(t('Cancel')) + '</button>' +
          '<button class="sec-btn sec-danger" type="button" data-act="delete-go">' + esc(t('Delete everything')) + '</button></div>';
        $('secDelWord').focus(); return;
      }
      if (act === 'delete-cancel') { $('secDelBox').innerHTML = '<button class="sec-btn sec-danger" type="button" data-act="delete-open">' + esc(t('Delete my account')) + '</button>'; return; }
      if (act === 'delete-go') {
        const err = $('secDelErr'); err.hidden = true;
        const word = ($('secDelWord').value || '').trim(), pw = $('secDelPw') ? $('secDelPw').value : undefined;
        if (word !== 'DELETE') { err.textContent = t('Type DELETE exactly as shown.'); err.hidden = false; return; }
        btn.disabled = true;
        const r = await authed('/api/account/delete', { method: 'POST', body: { confirm: word, password: pw } });
        if (r.ok) { wipeLocal(false); location.reload(); return; }
        btn.disabled = false;
        err.textContent = r.json && r.json.code === 'password' ? t('That password is not correct.') : t('Could not delete. Try again.'); err.hidden = false;
      }
    } catch (e) {
      btn.disabled = false;
      const body = sheet && sheet.querySelector('.sec-body');
      if (body && !body.querySelector('.sec-toast')) { const n = document.createElement('p'); n.className = 'sec-err sec-toast'; n.textContent = t('Something went wrong. Check the connection and try again.'); body.prepend(n); setTimeout(() => n.remove(), 4000); }
    }
  }

  /* a row in the account panel of the side menu */
  function installHubRow() {
    const hub = $('menuHub'); if (!hub || $('secHubSec')) return;
    const sec = document.createElement('div'); sec.className = 'hub-sec'; sec.id = 'secHubSec';
    sec.innerHTML = '<h4 class="hub-h">' + esc(t('Security & data')) + '</h4>' +
      '<button id="secHubBtn" class="btn sec-hubbtn" type="button">' + esc(t('Devices, alerts, download or delete my data')) + '</button>';
    hub.appendChild(sec);
    $('secHubBtn').addEventListener('click', openSheet);
  }

  /* ───────────── start ───────────── */
  let pollTimer = null;
  function startPolling() {
    if (pollTimer) return;
    const tick = () => { if (!document.hidden && A() && A().isAuthenticated()) loadSummary().catch(() => {}); };
    pollTimer = setInterval(tick, 90000);
    window.addEventListener('sherz:resume', tick); window.addEventListener('sherz:online', tick);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) tick(); });
  }

  // The welcome step (name + birth month/year) is the one place a new account is asked. While it is on its way or open, wait for it,
  // so the person never gets two age questions on top of each other; its answer is then saved to the server just below.
  const welcomePending = () => LS.get('sherz_onboarded') !== '1' && !storedBirth() && !!$('obOverlay');
  async function waitForWelcome() {
    const t0 = Date.now();
    while (welcomePending()) {
      const ov = $('obOverlay');
      if (ov && ov.hidden && Date.now() - t0 > 6000) return;                // it never opened: do not leave the account without an age
      await new Promise((r) => setTimeout(r, 300));
    }
  }
  async function resolveAccountAge() {
    await waitForWelcome();
    if (LS.get('sherz_age_block') === '1') return;
    const local = storedBirth();
    const save = async (b) => {
      const r = await authed('/api/account/profile', { method: 'POST', body: { birthYear: b.year, birthMonth: b.month } });
      if (r.status === 403 && r.json && r.json.code === 'underage') return { underage: true };
      return { ok: r.ok };
    };
    if (local) { try { const r = await save(local); if (r.underage) return blockAndForget(); if (r.ok) return; } catch (e) { return; } }
    await askAge({ save });
  }

  async function start() {
    if (LS.get('sherz_age_block') === '1') return showBlock();
    const a = A(); if (!a || !a.ready) return;
    try { await a.ready; } catch (e) {}
    if (!a.isAuthenticated()) {                                           // a guest who finished the welcome but never gave an age (older install)
      /* guests are never asked anything here: the age question belongs to sign-up (the welcome step after sign-in) */
      return;
    }
    await ensureSession();
    const s = await loadSummary().catch(() => null);
    installHubRow();
    if (s && s.needsAge && LS.get('sherz_age_block') !== '1') { await resolveAccountAge(); await loadSummary().catch(() => {}); }
    startPolling();
  }

  window.SherzAge = { fill: fillAgeSelects, read: readAge, oldEnough, store: storeBirth, stored: storedBirth, block: blockAndForget, isBlocked: () => LS.get('sherz_age_block') === '1' };
  window.SherzSecurity = { open: openSheet, refresh: loadSummary, ensureSession };

  if (LS.get('sherz_age_block') === '1') { if (document.body) showBlock(); else document.addEventListener('DOMContentLoaded', showBlock); }
  const go = () => { start().catch((e) => console.warn('[security] not started:', e && e.message)); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', go); else go();
})();
