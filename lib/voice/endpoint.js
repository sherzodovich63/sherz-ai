// lib/voice/endpoint.js — "did the person finish their thought, or just pause?"
// The speech engine commits a turn after a short silence. A pause in the middle of a sentence looks the same as a finished sentence at that moment,
// so we read the WORDS: a sentence that ends on "and", "but", "because", "uchun", "и", "ну", a comma or "…" is clearly unfinished → wait longer for the rest;
// a clear question or statement → answer at once. Pure function (no model call, no network), so it adds no time of its own.
//   returns { kind: 'complete' | 'uncertain' | 'incomplete', holdMs }   (holdMs = extra waiting on top of the normal grace delay)

// words a sentence cannot end on (it is still going): conjunctions, prepositions/postpositions, determiners, fillers
const HANGING = {
  uz: 'va lekin ammo yoki chunki agar ham bilan uchun deb ya\'ni yani demak shunda keyin yana hamda balki garchi bo\'lsa basharti kabi qadar uchun haqida orqali tomonidan nima qanday qaysi qancha kim nega nimaga qachon qayerda men sen bu shu o\'sha ana mana yaxshi xo\'sh mayli aytmoqchi masalan'
    .split(/\s+/),
  ru: 'и а но или что чтобы потому если как когда где куда который которая которые в на с к у о об про для от до по за из над под при без через это этот эта эти мой моя мои ну типа значит вот короче ещё еще тоже также либо да нет же ли бы нужно надо можно должен должна хочу хотел хотела буду мне меня тебе'.split(/\s+/),
  en: 'and but or so because if that which when where while the a an to of with for in on at by about from into like my your his her our their this these those um uh er hmm well then also i i\'m i\'ll i\'d could would should can will might must may shall have has had be been not do does did am'.split(/\s+/),
};
const FILLERS = /^(?:umm+|uhh*|err*|hmm+|mm+|eee+|ээ+|эм+|ммм*|ну|aa+|ee+)$/i;
// words that are a full answer on their own ("ha", "yo'q", "da", "ok") — never wait on these
const COMPLETE_SHORT = /^(?:ha|yo'?q|yoq|xo'?p|mayli|bo'?ladi|to'?xta|rahmat|salom|yaxshi|ok|okay|yes|no|yeah|nope|thanks|hello|hi|hey|да|нет|ладно|хорошо|спасибо|привет|окей|ага|угу|stop|хватит|стоп)[.!?]*$/i;

export const HOLD_DEFAULTS = { uncertainMs: 450, incompleteMs: 1400, maxMs: 2500 };

// Uzbek is verb-final: a last word with a finished verb / question ending closes the sentence even without punctuation
const UZ_FINISHED = /(?:man|san|miz|siz|aman|asan|adi|ydi|dim|dik|ding|di|ti|gan|mi|moqda|yapti|yapman|yapsan|yapmiz|ayin|aylik|gin|sin|chi)$/;
const fold = (t) => String(t || '').replace(/[’‘ʻʼ`]/g, "'");
const words = (t) => (String(t).toLowerCase().replace(/[’‘ʻʼ`]/g, "'").match(/[\p{L}\p{N}][\p{L}\p{N}'-]*/gu) || []);

export function endpointHold(text, { lang = null, uncertainMs = HOLD_DEFAULTS.uncertainMs, incompleteMs = HOLD_DEFAULTS.incompleteMs, maxMs = HOLD_DEFAULTS.maxMs } = {}) {
  const raw = fold(text).trim();
  const w = words(raw);
  const cap = (ms) => Math.min(ms, maxMs);
  if (!w.length) return { kind: 'uncertain', holdMs: cap(uncertainMs) };

  const tail = raw.replace(/["'»”)\]\s]+$/u, '');
  if (/[,;:\-–—]$/.test(tail) || /(?:\.{2,}|…)$/.test(tail)) return { kind: 'incomplete', holdMs: cap(incompleteMs) };   // a trailing comma / dash / ellipsis = "…and then?"
  const last = w[w.length - 1];
  if (FILLERS.test(last)) return { kind: 'incomplete', holdMs: cap(incompleteMs) };
  if (/[?!]$/.test(tail) && w.length >= 2) return { kind: 'complete', holdMs: 0 };                                      // a question or exclamation
  if (w.length <= 2 && COMPLETE_SHORT.test(raw.replace(/\s+/g, ' ').trim().split(' ').slice(-1)[0] || '') && !/[,]$/.test(tail)) return { kind: 'complete', holdMs: 0 };

  const sets = lang && HANGING[lang] ? [HANGING[lang]] : Object.values(HANGING);                                      // unknown language: any of the three
  const hanging = sets.some((s) => s.includes(last));
  if (hanging) return { kind: 'incomplete', holdMs: cap(incompleteMs) };
  if ((lang === 'uz' || !lang) && w.length >= 3 && UZ_FINISHED.test(last)) return { kind: 'complete', holdMs: 0 };

  if (/[.!?]$/.test(tail) && w.length >= 3) return { kind: 'complete', holdMs: 0 };                                     // punctuated full sentence
  if (w.length >= 5) return { kind: 'complete', holdMs: 0 };                                                            // a long thought that does not end on a hanging word
  return { kind: 'uncertain', holdMs: cap(uncertainMs) };                                                               // short and unclear: a short wait
}
