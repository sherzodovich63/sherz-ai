// lib/codeSwitch.js — how THIS person mixes languages. Real people drop English or Russian words into Uzbek sentences because the word is easier or more natural
// ("deadline", "meeting", "ladno"). This reads the person's own recent messages and finds the foreign words they keep using, so SHERZ can mirror their style —
// and, just as important, stay clean when they never mix. Pure functions, no model call, no storage: the profile is rebuilt from the conversation each turn.
import { detectLanguage, WORDS } from './langDetect.js';

const norm = (s) => String(s || '').toLowerCase().replace(/[’‘ʻʼ`]/g, "'");
const tokens = (s) => norm(s).match(/[\p{L}][\p{L}'-]*/gu) || [];

// English words Uzbek speakers commonly drop into a sentence (not function words: those mark a whole English sentence, not a borrowed term)
const EN_LOAN = new Set(`project meeting deadline plan call team office laptop phone online offline update feedback task budget sorry thanks ok okay bro wow cool nice please friend
shopping weekend party stress problem idea level free busy sure really actually anyway like love boring fun chat message link email post story video photo selfie trend brand
marketing business startup salary bonus ticket hotel taxi delivery cashback discount sale order account password login download upload share follow subscribe content design
code bug fix release server app site website internet wifi game player live stream channel group admin mood vibe lifestyle gym coach training diet fitness smart premium
support service client customer partner contract report presentation slide document file folder note reminder schedule calendar event ticket coffee lunch dinner break
hobby music movie series show concert festival trip travel visa flight hostel mobile screen battery charger camera model version test result score level rank team manager`.split(/\s+/)
  .filter((w) => !['manager'].includes(w)));
// Russian words typed in Latin letters, common in Uzbek chat
const RU_TRANSLIT = new Set(`spasibo pozhaluysta pojaluysta ladno nu vot kstati davay davai normalno horosho xorosho ponyatno konechno vobshe voobshe prosto seychas sejchas tolko zachem ochen
nichego blin ну ладно`.split(/\s+/));
const SUFFIXES = ['larning', 'larni', 'larga', 'lardan', 'lari', 'lar', 'ning', 'dagi', 'ga', 'da', 'dan', 'ni', 'ing', 'im', 'si', 'ki', 'siz', 'miz', 'ni', 'ka', 'qa', 'ya', 'yu'];
const EN_ORTHO = /(?:^w|w[aeiouy]|th|ck|ph|tion$|ght|oo|ee|ough)/;                   // letter patterns Uzbek Latin does not use
const EN_ENDING = /(?:ing|ment|ness|ship|able|ity)$/;

function stems(w) {                                                                    // "meetingga" → ["meetingga", "meeting"]; "deadline-ga" → ["deadline"]
  const out = [w.split('-')[0]]; let cur = out[0];
  for (let i = 0; i < 2; i++) { const suf = SUFFIXES.find((x) => cur.length - x.length >= 3 && cur.endsWith(x)); if (!suf) break; cur = cur.slice(0, -suf.length); out.push(cur); }
  return out;
}
/** 'en' | 'ru' | null — what kind of borrowed word this token is, given the language of the sentence around it */
export function foreignKind(token, base) {
  const w = norm(token);
  if (w.length < 3) return null;
  const isCyr = /[Ѐ-ӿ]/.test(w);
  if (isCyr) {
    if (base === 'uz' && !/[ўқғҳ]/.test(w) && (WORDS.RU_WORDS.has(w) || /[ыэёщъ]/.test(w))) return WORDS.UZ_CYR_WORDS.has(w) ? null : 'ru';
    return null;
  }
  for (const st of stems(w)) {
    if (WORDS.UZ_LATIN_WORDS.has(st)) return null;
    if (base === 'uz' && RU_TRANSLIT.has(st)) return 'ru';
    if (EN_LOAN.has(st) && !(base === 'en')) return 'en';
  }
  if (base === 'en') return null;
  const stem = stems(w).at(-1);
  if (stem.length >= 5 && (EN_ORTHO.test(stem) || EN_ENDING.test(stem)) && !WORDS.UZ_LATIN_WORDS.has(stem) && !/(?:yapman|yapti|moqchi|lardi|ldim)$/.test(stem) && !/[qx]|o'|g'/.test(stem)) return 'en';
  return null;
}
const stemOf = (w) => { const s = stems(norm(w)); for (const st of s) if (EN_LOAN.has(st) || RU_TRANSLIT.has(st)) return st; return s.at(-1) && foreignKind(w, 'uz') ? s.at(-1) : s[0]; };

/**
 * texts = the person's recent messages (oldest first). → { base, messages, mixed, rate, words: [{ word, kind, count }], level: 'none'|'light'|'heavy' }
 *  level 'none'  = they write clean (enough messages seen, almost no borrowed words)   'light' = some   'heavy' = most messages mix   (too little to judge → 'none' with messages < 3)
 */
export function mixingProfile(texts, { max = 40 } = {}) {
  const list = (texts || []).map((t) => String(t || '')).filter((t) => t.trim()).slice(-max);
  const counts = new Map(); let judged = 0, mixed = 0; const bases = {}; const recent = new Map();
  for (const [idx, t] of list.entries()) {
    const d = detectLanguage(t);
    if (!d.lang || d.confidence < 0.5 || d.lang === 'en') continue;                    // only sentences whose main language is Uzbek or Russian can "borrow"
    judged++; bases[d.lang] = (bases[d.lang] || 0) + 1;
    const here = new Set();
    for (const tok of tokens(t)) { const k = foreignKind(tok, d.lang); if (!k || (d.lang === 'ru' && k === 'ru')) continue; const w = stemOf(tok); here.add(w); const e = counts.get(w) || { word: w, kind: k, count: 0 }; e.count++; counts.set(w, e); if (idx >= list.length - 2) recent.set(w, e); }
    if (here.size) mixed++;
  }
  const base = Object.entries(bases).sort((a, b) => b[1] - a[1])[0]?.[0] || null;
  const rate = judged ? mixed / judged : 0;
  const words = [...counts.values()].filter((w) => w.count >= 2).sort((a, b) => b.count - a.count || a.word.localeCompare(b.word)).slice(0, 8);
  const level = judged < 3 ? 'none' : !mixed ? 'none' : rate >= 0.5 && words.length ? 'heavy' : words.length || rate >= 0.25 ? 'light' : 'none';
  const fresh = [...recent.values()].filter((w) => w.count < 2).map((w) => ({ word: w.word, kind: w.kind, count: w.count })).slice(0, 4);   // used just now, once: fine to echo in this reply, not yet a habit
  return { base, messages: judged, mixed, rate: Number(rate.toFixed(2)), words, fresh, level };
}
