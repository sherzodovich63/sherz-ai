// brain/langReminder.js — one short instruction placed LAST in the message list, right before the model answers.
// Why: a model follows the language of the history, the memory block and the conversation summary (Uzbek here) unless it is told again at the very end.
// Short utterances ("I'm tired.") are too short to detect, so in voice the person's language from their last clear turn is kept (30 min).
import { detectLang } from '../lib/voice/heal.js';

const NAME = { en: 'English', uz: 'Uzbek', ru: 'Russian' };
const last = new Map();     // userKey → { lang, at }
const KEEP_MS = 30 * 60_000;
// one- or two-word utterances are too short to detect, but these are unmistakable ("Hey." must not be answered in Uzbek)
const SHORT = {
  en: new Set(['hey', 'hi', 'hello', 'hey there', 'hi there', 'yeah', 'yep', 'thanks', 'thank you', 'sure', 'please', 'bye', 'goodbye', 'cool', 'great', 'really', 'what', 'why', 'how', 'good morning', 'good night', 'good evening']),
  uz: new Set(['salom', 'assalomu alaykum', "assalomu alaykum", 'rahmat', 'katta rahmat', "xo'p", 'mayli', 'yaxshi', "zo'r", 'nima', 'qanday', 'nega', 'xayr', "yo'q", 'hop']),
};
const quickLang = (t) => {
  const k = String(t || '').toLowerCase().replace(/[’ʻ‘`]/g, "'").replace(/[^a-z' ]+/g, ' ').replace(/\s+/g, ' ').trim();
  return SHORT.en.has(k) ? 'en' : SHORT.uz.has(k) ? 'uz' : null;
};

export function languageReminder(userText, { voice = false, userKey = null, log = (m) => console.log(m) } = {}) {
  const text = String(userText || '');
  const d = detectLang(text);
  let lang = null, kept = false;
  if (!(d.lang && d.conf >= 0.6) && voice) { const q = quickLang(text); if (q) d.lang = q, d.conf = 1; }
  if (d.lang && d.conf >= 0.6) {
    lang = d.lang;
    if (userKey && !(voice && lang === 'ru')) { last.delete(userKey); last.set(userKey, { lang, at: Date.now() }); if (last.size > 500) last.delete(last.keys().next().value); }
  } else if (voice && userKey) {
    const m = last.get(userKey);
    if (m && Date.now() - m.at < KEEP_MS) { lang = m.lang; kept = true; }
  }
  if (!lang) { if (voice && process.env.LANG_REMINDER_LOG !== '0') log(`[lang] no reminder (unclear: "${text.slice(0, 40)}")`); return ''; }
  if (voice && lang === 'ru') return '';                  // spoken Uzbek is often transcribed with Russian words: never flip on that
  if (process.env.LANG_REMINDER_LOG !== '0') log(`[lang] reminder → ${NAME[lang]}${kept ? ' (kept from earlier turns)' : ''}`);
  const n = NAME[lang];
  return `LANGUAGE (final check): the person's last message is in ${n}. Reply ONLY in ${n}, with no words or sentences from another language, even if earlier messages, memory or summaries are in another language. Exception: if they explicitly ask for another language or a translation, do that.`;
}
