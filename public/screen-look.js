/* public/screen-look.js — "look at my screen" in the chat (desktop app). "/screen what does this error mean?" or simply "look at my screen".
 * The app opens its own picker (apps/desktop/src/screen.cjs); the person clicks one window; one picture goes out with the question, like a photo they attached. */
(function () {
  'use strict';
  const H = window.SherzNativeHost, t = (k) => (window.SherzI18n ? window.SherzI18n.t(k) : k);
  const can = !!(H && H.screenLook), hint = (s) => { const b = window.__sherzVoiceBridge; if (b && b.hint) { b.hint(t(s)); setTimeout(() => b.hint(''), 7000); } };
  const WANTS = [
    /\b(look at|see|read|check|view|explain|what(?:['’]?s| is| do you see)(?: on)?)\b[^.?!]{0,40}\b(?:my|this) (?:screen|window)\b/i,
    /\bekran(?:im)?(?:ga|ni|da|imda|imdagi|dagi)?\b[^.?!]{0,30}(?:\bqara|\bko[‘’'ʻ`]?r|\bo[‘’'ʻ`]?qi|\btekshir|\bnima)/i,
    /(?:посмотри|глянь|взгляни|прочитай|проверь|видишь|что)(?!\p{L})[^.?!]{0,40}(?<!\p{L})(?:экран(?:е|а)?|(?:это|моё|мое) окно|(?:этом|моём|моем) окне)(?!\p{L})/iu,
  ];
  const wants = (s) => String(s || '').length < 400 && WANTS.some((r) => r.test(s));
  const SAY = { off: 'Looking at windows is switched off in the SHERZ tray menu.', none: 'There is no window to show. Open one and try again.', gone: 'That window was closed. Try again.', private: 'That window looks private, so SHERZ did not look at it.', failed: 'The picture could not be taken. Try again.' };
  async function look() {
    let r; try { r = await H.screenLook(); } catch (e) { r = { ok: false, error: 'failed' }; }
    if (r && r.ok) { const f = new File([r.jpeg], 'screen.jpg', { type: 'image/jpeg' }); f.sherzScreen = true; return { file: f }; }
    if (r && SAY[r.error]) hint(SAY[r.error]);
    return { file: null, error: (r && r.error) || 'failed' };
  }
  window.SherzScreen = {
    wants, can, look,                                              // look(): SHERZ itself asked to see something (no trigger words)
    /** before a typed message goes out → { msg, file } or { stop:true } (nothing is sent, the text stays in the box) */
    async typed(msg) {
      const m = /^\/screen\b\s*/i.exec(msg), rest = m ? msg.slice(m[0].length).trim() : msg;
      if (m && !can) { hint('SHERZ can look at a window only in the desktop app.'); return { stop: true }; }
      if (!can || (!m && !wants(msg))) return { msg, file: null };
      const r = await look();
      if (r.file) return { msg: rest, file: r.file };
      return m || r.error !== 'canceled' ? { stop: true } : { msg, file: null, declined: true };       // the message still goes out, and SHERZ does not ask a second time
    },
    async spoken(text) { if (!can || !wants(text)) return { file: null }; const r = await look(); return { file: r.file, declined: !r.file }; },
  };
})();
