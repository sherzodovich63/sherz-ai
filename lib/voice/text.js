// lib/voice/text.js — turns a streaming reply into sentences that are good to SPEAK.
//   createSpeechSplitter().push(delta) → complete sentences as soon as they exist (the FIRST one is allowed to be short so audio starts early)
//   cleanForSpeech(text)               → no markdown, no links, no phase labels: what a person would actually say out loud
import { detectLanguage } from '../langDetect.js';
import { foreignKind } from '../codeSwitch.js';

const LABELS = /^[ \t]*(LISTEN|CAUSE|ANALYZE|HELP|COMFORT)[ \t]*:[ \t]*/gim;

export function cleanForSpeech(text) {
  let t = String(text ?? '');
  t = t.replace(LABELS, '')
    .replace(/```[\s\S]*?```/g, ' ')                      // code blocks are never read out
    .replace(/`([^`]*)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')                // images
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')              // [text](url) → text
    .replace(/https?:\/\/\S+/g, ' ')                      // bare links
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')                   // headings
    .replace(/^\s*[-*•]\s+/gm, '')                         // bullets
    .replace(/^\s*\d+[.)]\s+/gm, '')                       // numbered list markers
    .replace(/[*_~]{1,3}/g, '')                           // **bold** _italic_ ~strike~
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, '')   // emoji
    .replace(/\s+/g, ' ')
    .trim();
  return /[\p{L}\p{N}]/u.test(t) ? t : '';
}

// index just after the first usable sentence end in buf, or -1
function findCut(buf, need, max, force) {
  for (let i = 0; i < buf.length; i++) {
    const ch = buf[i];
    let cut = -1;
    if (ch === '\n') cut = i + 1;
    else if (/[.!?…]/.test(ch)) {
      let j = i + 1;
      while (j < buf.length && /[.!?…"'”’)\]]/.test(buf[j])) j++;
      if (j < buf.length && /\s/.test(buf[j])) cut = j + 1;       // only when followed by white space: "3.5" and "e.g." stay whole
      else if (j >= buf.length && force) cut = j;
      i = Math.max(i, j - 1);
    }
    if (cut !== -1 && cut >= need) return cut;
  }
  if (buf.length >= max) {                                       // a very long run with no full stop → cut at a comma / space so audio can start
    let k = buf.lastIndexOf(',', max); if (k < 40) k = buf.lastIndexOf(' ', max); if (k < 20) k = max;
    return k + 1;
  }
  return force && buf.trim() ? buf.length : -1;
}

export function createSpeechSplitter({ firstMin = 6, min = 28, max = 180 } = {}) {
  let buf = '', n = 0;
  const take = (force) => {
    const out = [];
    for (;;) {
      const cut = findCut(buf, n === 0 ? firstMin : min, max, force);
      if (cut < 0) break;
      const seg = cleanForSpeech(buf.slice(0, cut));
      buf = buf.slice(cut);
      if (seg) { out.push(seg); n++; }
    }
    return out;
  };
  return {
    push(delta) { buf += String(delta ?? ''); return take(false); },
    flush() { const out = take(true); buf = ''; return out; },
    get spoken() { return n; },
  };
}

// The wake word that opened a hands-free session is not part of what the person asked: "Hey SHERZ, what's the weather" → "what's the weather".
// (Same word list as public/wake-match.js.) Returns '' when only the wake word was said.
const WAKE_WORDS = new Set(['sherz', 'sherzh', 'sherzz', 'sherrz', 'shers', 'sherc', 'sherts', 'shirz', 'shearz', 'cherz', 'sherzi',
  'şeys', 'şerz', 'şers', 'sheys', 'seyz', 'cheys', 'шерз', 'шерс', 'шэрз', 'ширз', 'шерц', 'шерзь', 'шерзх',
  'shares', 'share', 'shears', 'sheers', 'шерсть', 'шерст', 'шэрс', 'шарс', 'шарз']);   // + real words the recognizers write for it (only cut from the first words of a session the wake word opened)
export function stripWakeWord(text) {
  const s = String(text || '');
  const m = s.match(/^\s*(?:(?:hey|hay|hei|ey|hi|hello|эй|хей|хэй|хай|привет)[\s,]+)?([\p{L}\p{N}]+)[\s,.!?:;–—-]*/iu);
  if (!m || !WAKE_WORDS.has(m[1].toLowerCase())) return s.trim();
  return s.slice(m[0].length).trim();
}

// ───────── hands-free greeting stage ─────────
// A recognizer rarely writes "SHERZ" the same way twice ("Sherz", "Shares", "Эй, шерсть", "Sharz"…). For the FIRST thing heard in a session the wake word opened,
// anything of one to three words that is only "hey" + something that SOUNDS like SHERZ is the wake word itself — it must not be answered as a question.
const CYR = { а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'j', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sh', ъ: '', ы: 'i', ь: '', э: 'e', ю: 'yu', я: 'ya', ş: 'sh', ç: 'ch', ğ: 'g', ı: 'i', ö: 'o', ü: 'u' };
const HEY_WORDS = new Set(['hey', 'hay', 'hei', 'ey', 'hi', 'hello', 'эй', 'хей', 'хэй', 'хай', 'привет']);
const latin = (w) => [...String(w).toLowerCase()].map((c) => (c in CYR ? CYR[c] : c)).join('').replace(/[^a-z]/g, '');
function editDistance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}
export function soundsLikeWake(word) {
  if (WAKE_WORDS.has(String(word).toLowerCase())) return true;
  const l = latin(word);
  if (l.length < 3 || l.length > 8) return false;
  return ['sherz', 'shers'].some((w) => editDistance(l, w) <= 2) && l.startsWith('s');
}
/** true when the whole utterance is just the wake word (optionally with "hey"): "Sherz", "Hey Shares", "Эй, шерсть", "sharz" */
export function isWakeOnly(text) {
  const w = String(text || '').toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
  if (!w.length || w.length > 3) return false;
  const rest = HEY_WORDS.has(w[0]) && w.length > 1 ? w.slice(1) : w;
  return rest.length >= 1 && rest.length <= 2 && rest.every(soundsLikeWake);
}

// the short spoken acknowledgement that follows the wake word (then SHERZ waits for the actual request)
const ACKS = {
  uz: ['Eshitayapman.', 'Eshitaman, ayt.', 'Men shu yerdaman.', 'Ha, eshitaman.'],
  en: ["I'm listening.", 'Yes, go ahead.', "I'm here."],
  ru: ['Слушаю.', 'Я здесь, говори.', 'Да, слушаю тебя.'],
};
export function ackPhrase(lang, rnd = Math.random) {
  const list = ACKS[String(lang || '').slice(0, 2).toLowerCase()] || ACKS.uz;
  return list[Math.floor(rnd() * list.length) % list.length];
}

/** is `heard` just the recognizer picking up SHERZ's own words `said` (its voice coming back through the microphone)? */
export function similarSpeech(heard, said) {
  const a = latin(heard), b = latin(said);
  if (!a || !b) return false;
  return b.includes(a) || editDistance(a, b) <= Math.max(2, Math.round(b.length * 0.25));
}

// ───────── the person's own words (names, places, brands) ─────────
// Speech engines spell names by ear: "Dilnoza" → "Dilnoz a", "Sherzod" → "Sherzot", "Samarqand" → "Samarkand". The names are in the person's memory, so the transcript is
// checked against them (by sound, not by exact letters) and the canonical spelling wins. The same words also go to the engine as `keyterms`, so it listens for them in the first place.
const CYR_TO_LAT = { а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'yo', ж: 'j', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 's', ч: 'ch', ш: 'sh', щ: 'sh', ъ: '', ы: 'i', ь: '', э: 'e', ю: 'yu', я: 'ya', ў: 'o', қ: 'k', ғ: 'g', ҳ: 'h' };
// letters that sound alike in Uzbek / Russian / English spellings are folded together, so "Sherzod / Шерзод / Sherzot" and "Samarqand / Samarkand" meet
export function soundKey(word) {
  let s = String(word || '').toLowerCase().replace(/[’‘ʻʼ`´']/g, '');
  s = [...s].map((c) => (c in CYR_TO_LAT ? CYR_TO_LAT[c] : c)).join('');
  return s.replace(/sh/g, 'S').replace(/ch/g, 'C').replace(/ng/g, 'N').replace(/gh/g, 'g').replace(/q/g, 'k').replace(/x/g, 'h').replace(/w/g, 'v')
    .replace(/[dt]$/g, 'T').replace(/[bp]$/g, 'P').replace(/(.)\1+/g, '$1').replace(/[^a-zA-Z]/g, '');
}
function lev(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}

/** terms: names / places / brands (array, or one comma-separated string). → { terms, singles } */
export function buildLexicon(input, { extra = ['SHERZ'], max = 40 } = {}) {
  const raw = Array.isArray(input) ? input : String(input || '').split(/[,;\n]/);
  const seen = new Set(), terms = [];
  for (const t of [...extra, ...raw]) {
    const v = String(t || '').trim().replace(/^["'«“]+|["'»”.]+$/g, '');
    if (v.length < 2 || v.length > 40 || seen.has(v.toLowerCase())) continue;
    seen.add(v.toLowerCase()); terms.push(v);
    if (terms.length >= max) break;
  }
  const brand = new Set(extra.map((x) => x.toLowerCase()));          // brand words go to the engine as keyterms only — correcting by sound would rewrite ordinary words ("shersiz")
  const singles = terms.filter((t) => !brand.has(t.toLowerCase()) && !/\s/.test(t) && soundKey(t).length >= 4).map((t) => ({ word: t, key: soundKey(t), lower: t.toLowerCase() }));
  return { terms, singles };
}

/** Rewrites words in `text` that sound like one of the person's own words. Never touches a word that already matches exactly. */
export function correctTranscript(text, lex) {
  const src = String(text || '');
  if (!lex || !lex.singles || !lex.singles.length || !src) return src;
  const exact = new Map(lex.singles.map((s) => [s.lower, s.word]));
  const scriptOf = (w) => (/[\u0400-\u04ff]/.test(w) ? 'cyr' : 'lat');
  const best = (token, capital, allowExact = false) => {
    const k = soundKey(token); if (k.length < 4) return null;
    const lower = token.toLowerCase();
    if (exact.has(lower)) return allowExact ? exact.get(lower) : null;
    let hit = null;
    for (const s of lex.singles) {
      if (scriptOf(s.word) !== scriptOf(token)) continue;                 // a Latin sentence never gets a Cyrillic spelling (and the other way round)
      if (s.key[0] !== k[0] || Math.abs(s.key.length - k.length) > 1 || Math.abs(s.word.length - token.length) > 1) continue;   // (raw length too: a longer word is a name + ending → handled below)
      const limit = s.key.length >= 8 ? 2 : 1;
      const d = k === s.key ? 0 : lev(k, s.key);
      if (d > limit) continue;
      if (!capital && s.word.length < 6 && d > 0) continue;               // a lowercase word is only trusted when it is long and distinctive (short names collide with ordinary words)
      if (!hit || d < hit.d) hit = { d, word: s.word };
    }
    return hit ? hit.word : null;
  };
  const parts = src.split(/(\s+)/);                                        // words and the spaces between them (kept)
  const isWord = (p) => /^[\p{L}][\p{L}'’ʻ‘-]*$/u.test(p);
  for (let i = 0; i < parts.length; i++) {
    if (!isWord(parts[i])) continue;
    const cap = /^\p{Lu}/u.test(parts[i]);
    if (i + 2 < parts.length && /^\s+$/.test(parts[i + 1]) && isWord(parts[i + 2])) {      // a name split in two ("Sher zod")
      const joined = best(parts[i] + parts[i + 2], cap, true);
      if (joined && parts[i].length >= 3 && parts[i + 2].length >= 1) { parts[i] = joined; parts[i + 1] = ''; parts[i + 2] = ''; i += 2; continue; }
    }
    const one = best(parts[i], cap);
    if (one) { parts[i] = one; continue; }
    // a name with an Uzbek ending ("Samarkandda", "Sherzotning"): fix the name, keep the ending
    for (let pl = parts[i].length - 2; pl >= 4; pl--) {
      const rest = parts[i].slice(pl); if (rest.length > 7) break;
      if (exact.has(parts[i].slice(0, pl).toLowerCase())) break;          // already spelled right
      const stem = best(parts[i].slice(0, pl), cap);
      if (stem) { parts[i] = stem + rest; break; }
    }
  }
  return parts.join('');
}

// ── reply guard: last line of defence before a sentence is SPOKEN ──────────────────────────────────────────────────────────────────────
// The prompt asks SHERZ to stay in one language and never open with robotic disclaimers; a prompt can drift, so the same two rules are
// enforced here, sentence by sentence, in code. Pure function of (what the person said, the sentence): no model call, no state but a counter.
const DISCLAIMER = [
  /^(?:as an? (?:ai|a\.i\.|language model|artificial intelligence)\b)/i,
  /^i(?:'|’)?m (?:just |only |simply )?(?:an? )?(?:ai|a\.i\.|language model|chat ?bot|bot|virtual assistant|digital (?:buddy|assistant|friend|companion))\b/i,
  /^i(?:'|’)?m your (?:digital|virtual|ai|robot|artificial)\b/i,
  /^i am (?:just |only |simply )?(?:an? )?(?:ai|language model|chat ?bot|bot|virtual assistant|digital (?:buddy|assistant|friend|companion))\b/i,
  /^i (?:do not|don(?:'|’)t) (?:really |actually )?have (?:a |any )?(?:personal life|body|feelings|emotions|favou?rites?|preferences|opinions?|experiences)\b/i,
  /^i (?:can(?:'|’)?t|cannot) (?:really )?(?:feel|have (?:feelings|emotions|opinions))\b/i,
  /^(?:men|biz) (?:shunchaki |faqat )?sun(?:'|’|ʻ|‘)?iy intellekt/i, /^men (?:shunchaki |faqat )?(?:bot|til modeli|dastur)man/i, /^menda (?:shaxsiy hayot|tana|his-?tuyg|sevimli|fikr)/i,
  /^я (?:всего лишь |просто |только )?(?:искусственный интеллект|языковая модель|бот|виртуальный помощник)/i, /^у меня нет (?:личной жизни|тела|чувств|эмоций|предпочтений|мнения)/i,
];
// the person really asked about it, or asked for another language: then the honest answer / the other language is the right one
const ASKED_ABOUT_SELF = /\b(?:are you (?:an? )?(?:ai|bot|human|robot|real|alive|a person|conscious)|do you (?:have|feel|eat|sleep|dream|get)|can you (?:feel|eat)|sen (?:odamsan|botmisan|robotmisan|AImisan|his qilasanmi)|his(?:-| )?tuyg|ты (?:бот|человек|робот|ии|живой|настоящий)|у тебя есть|ты чувству)/i;
const ASKED_LANGUAGE = /\b(?:in (?:english|russian|uzbek)|translate|translation|how do you say|inglizcha|ruscha|o(?:'|’|ʻ)zbekcha|tarjima|по-русски|по-английски|по-узбекски|перев[её]д|на (?:русском|английском|узбекском))/i;

const LANG_NAMES_SAID = { uz: /o['‘’ʻʼ`]?zbek|uzbek|узбекск/i, ru: /\brus(?:cha|\s?tili)|russian|русск|po[- ]?russki/i, en: /ingliz|english|английск|po[- ]?angli/i };
/** "ruscha gapir", "answer in English", "говори по-узбекски" → 'ru' | 'en' | 'uz'; a translation or a "don't" is not a switch → null */
export function askedToSwitch(text) {
  const t = String(text || ''); if ((t.match(/[\p{L}][\p{L}'‘’ʻʼ-]*/gu) || []).length > 12 || /translat|tarjima|перев[её]?[дс]|how do you say|qanday (?:deyil|aytil)|как (?:будет|сказать)/i.test(t)) return null;
  if (/\b(?:don['’]?t|do not|stop|never)\b|gapirma|gaplashma|javob berma|(?<!\p{L})не(?!\p{L})/iu.test(t) || !/gapir|gaplash|javob ber|so['‘’ʻʼ`]?zla|davom et|\bo['‘’ʻʼ`]?t(?:ing|aylik)?\b|\b(?:speak|talk|answer|reply|respond|switch|continue)\b|говор|отвеча|ответь|перейд|переключ|продолж|давай|govor/iu.test(t)) return null;
  const hit = Object.keys(LANG_NAMES_SAID).filter((l) => LANG_NAMES_SAID[l].test(t)); return hit.length === 1 ? hit[0] : null;
}

/** createReplyGuard({ userText, lang }) → { check(sentence) → { ok, reason? } } — never throws; any doubt means "ok" */
export function createReplyGuard({ userText = '', lang = null, lock = false } = {}) {
  const said = String(userText || '');
  const askedSelf = ASKED_ABOUT_SELF.test(said), askedLang = ASKED_LANGUAGE.test(said);
  let expected = null;                                              // the one language this reply must be in (null = do not judge)
  try {
    const d = detectLanguage(said); const words = (said.match(/[\p{L}][\p{L}'’-]*/gu) || []).length;
    const base = String(lang || '').slice(0, 2).toLowerCase();
    const mixesItself = d.lang === 'uz' && (said.match(/[\p{L}][\p{L}'’-]*/gu) || []).some((w) => foreignKind(w, 'uz'));   // "meeting uchun deadline kerak": they borrow words themselves
    if (lock && !askedLang && ['uz', 'en', 'ru'].includes(base)) return guardFor(base, askedSelf);
    if (askedLang || d.mixed || mixesItself) expected = null;                      // asked for another language, or they mix languages themselves: no judging
    else if (d.lang === 'en' && d.confidence >= 0.8 && words >= 3) expected = 'en';
    else if (['uz', 'en', 'ru'].includes(base)) expected = base;
    if (expected === 'uz' && d.lang === 'ru' && d.confidence >= 0.9 && words >= 5) expected = null;   // speech recognition writes Uzbek as Russian words: when unsure, do not judge
  } catch { expected = null; }
  return guardFor(expected, askedSelf);
}
function guardFor(expected, askedSelf) {
  return {
    expected,
    check(sentence) {
      try {
        const t = String(sentence || '').trim();
        if (!t) return { ok: true };
        if (!askedSelf && DISCLAIMER.some((rx) => rx.test(t))) return { ok: false, reason: 'disclaimer' };
        if (expected) {
          const words = (t.match(/[\p{L}][\p{L}'’-]*/gu) || []).length;
          if (words >= 3) {
            const d = detectLanguage(t);
            if (d.lang && d.lang !== expected && d.confidence >= 0.8 && ['uz', 'en', 'ru'].includes(d.lang)) return { ok: false, reason: `language:${d.lang}!=${expected}` };
          }
        }
        return { ok: true };
      } catch { return { ok: true }; }
    },
  };
}
