// public/wake-match.js — pure text logic for the wake word: "did they say SHERZ?" and "cut the wake word off the front".
// No browser APIs here, so it is unit-tested in Node. Loaded as a classic script (window.SherzWakeMatch).
(function (root, factory) { root.SherzWakeMatch = factory(); })(typeof window !== 'undefined' ? window : globalThis, function () {
  // how speech recognizers tend to write the word (Latin / Cyrillic). Plain words that mean something else ("shares", "chairs") are NOT here on purpose.
  const WAKE = ['sherz', 'sherzh', 'sherzz', 'sherrz', 'shers', 'sherc', 'sherts', 'shirz', 'shearz', 'cherz', 'sherzi',
    'şeys', 'şerz', 'şers', 'sheys', 'seyz', 'cheys', 'шерз', 'шерс', 'шэрз', 'ширз', 'шерц', 'шерзь', 'шерзх'];
  // mishearings of "SHERZ" that are also real words (seen in practice: "Shares", "шерсть"). They wake SHERZ only when they are (nearly) the whole utterance — "shares" / "hey shares" — never inside a sentence like "I bought shares today".
  const LOOSE = ['shares', 'share', 'shears', 'sheers', 'шерсть', 'шерст', 'шэрс', 'шарс', 'шарз'];
  const HEY = ['hey', 'hay', 'hei', 'ey', 'hi', 'hello', 'эй', 'хей', 'хэй', 'хай', 'привет'];
  const wakeSet = new Set(WAKE), heySet = new Set(HEY), looseSet = new Set(LOOSE);

  // Recognizers write "SHERZ" in endless ways, so besides the list we compare how the word SOUNDS: letters of any script are turned into Latin, then
  // compared with "sherz" / "shers" / "sherts". Latin spellings must be within ONE letter (so "shirt", "shore", "share" are not it); Cyrillic / Turkish spellings
  // within TWO (those scripts have no ordinary English words to collide with).
  const CYR = { а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'j', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sh', ъ: '', ы: 'i', ь: '', э: 'e', ю: 'yu', я: 'ya', ş: 'sh', ç: 'ch', ğ: 'g', ı: 'i', ö: 'o', ü: 'u', ў: 'u', қ: 'q', ғ: 'g', ҳ: 'h' };
  const SOUNDS = ['sherz', 'shers', 'sherts', 'sherzh'];
  const toLatin = (w) => [...w].map((c) => (c in CYR ? CYR[c] : c)).join('').replace(/[^a-z]/g, '');
  function dist(a, b) {
    const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
    for (let j = 1; j <= b.length; j++) d[0][j] = j;
    for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    return d[a.length][b.length];
  }
  function soundsLike(word) {
    if (wakeSet.has(word)) return true;
    const foreign = /[^\u0000-\u007f]/.test(word);                      // not plain ASCII → Cyrillic / Turkish letters
    const l = toLatin(word);
    if (l.length < 4 || l.length > 8 || !(l.startsWith('sh') || l.startsWith('ch') || l.startsWith('s'))) return false;
    const limit = foreign && l.length <= 5 ? 2 : 1;                    // longer words ('Шерзод' = the name Sherzod) must be nearly exact
    return SOUNDS.some((x) => dist(l, x) <= limit);
  }

  const words = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}\s'’-]/gu, ' ').split(/\s+/).filter(Boolean);

  // mode 'plain': "SHERZ" (or "Hey SHERZ") — the word must be at the start or end of a short utterance, so a long sentence that merely mentions it does not wake SHERZ.
  // mode 'hey'  : only "Hey SHERZ" — fewer false triggers in noisy rooms.
  function matchWake(alternatives, mode) {
    const list = Array.isArray(alternatives) ? alternatives : [alternatives];
    for (const alt of list) {
      const w = words(alt);
      if (!w.length || w.length > 6) continue;
      if (w.length <= 2 && w.some((x) => looseSet.has(x)) && (w.length === 1 || heySet.has(w[0]))) return true;   // the whole utterance is a known mishearing
      const at = w.findIndex((x) => wakeSet.has(x) || soundsLike(x));
      if (at < 0) continue;
      if (mode === 'hey') { if (at > 0 && heySet.has(w[at - 1]) && at <= 2) return true; continue; }
      if (at <= 1 || at >= w.length - 2) return true;
    }
    return false;
  }

  // "Hey SHERZ, what's the weather" → "what's the weather".  Only the very start is cut.
  function stripWake(text) {
    const s = String(text || '');
    const m = s.match(/^\s*(?:(?:hey|hay|hei|ey|hi|hello|эй|хей|хэй|хай|привет)[\s,]+)?([\p{L}\p{N}]+)[\s,.!?:;–—-]*/iu);
    if (!m || !(wakeSet.has(m[1].toLowerCase()) || looseSet.has(m[1].toLowerCase()))) return s.trim();   // only ever used on the first words of a session the wake word opened
    return s.slice(m[0].length).trim();
  }

  return { matchWake, stripWake, soundsLike, WAKE, LOOSE, HEY };
});
