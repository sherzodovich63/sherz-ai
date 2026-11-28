// public/memory-used.js — a quiet line under SHERZ's reply when it used something it remembers about you:
//   🧠 Remembered: coffee: no sugar  ·  Check
// "Check" opens the Brain panel at "What SHERZ remembers", where every item can be changed or deleted. Nothing is shown when no memory was used.
(function () {
  'use strict';
  const t = (s) => (window.SherzI18n && typeof window.SherzI18n.t === 'function') ? window.SherzI18n.t(s) : s;
  function openMemory() {
    try {
      const btn = document.getElementById('btnBrainPanel');
      if (btn && btn.getAttribute('aria-expanded') !== 'true') btn.click();
      setTimeout(() => {
        const card = document.getElementById('memCard'); if (!card) return;
        const head = document.getElementById('memHead');
        if (head && head.getAttribute('aria-expanded') === 'false') head.click();
        card.scrollIntoView({ block: 'center', behavior: 'smooth' });
        card.classList.add('mem-flash'); setTimeout(() => card.classList.remove('mem-flash'), 1800);
      }, 260);
    } catch (e) { /* the line is a nicety */ }
  }
  /** wrap = the reply bubble, items = [{ id, label }] */
  window.__sherzMemUsed = function (wrap, items) {
    try {
      if (!wrap || !Array.isArray(items) || !items.length || wrap.querySelector('.mem-used')) return;
      const row = document.createElement('div'); row.className = 'mem-used';
      const txt = document.createElement('span'); txt.className = 'mem-used-text';
      txt.textContent = '🧠 ' + t('Remembered') + ': ' + items.slice(0, 2).map((i) => String(i.label || '')).filter(Boolean).join(' · ');
      const btn = document.createElement('button'); btn.type = 'button'; btn.className = 'mem-used-btn'; btn.textContent = t('Check');
      btn.setAttribute('aria-label', t('Check what SHERZ remembers')); btn.addEventListener('click', openMemory);
      row.appendChild(txt); row.appendChild(btn);
      const time = wrap.querySelector('.time');
      if (time && time.parentNode === wrap) wrap.insertBefore(row, time); else wrap.appendChild(row);
    } catch (e) { /* never break the chat because of this line */ }
  };
})();
