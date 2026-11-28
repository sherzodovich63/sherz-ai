// lib/voice/filler.js — the tiny sound SHERZ makes while it is still thinking ("Mm.").
// The text-to-speech call for it runs IN PARALLEL with the brain, so the first sound arrives long before the answer would (the brain needs ~2.5 s, speech ~1 s more).
// It fires only for turns that genuinely need a moment (needsFiller) AND only when no real sentence is ready yet — greetings, "yes", "got it", "thanks" and other
// short turns are answered instantly with no filler. VOICE_FILLER=0 turns it off, VOICE_FILLER_AFTER_MS (default 500) is the wait before it fires.
const F = { en: ['Mm.', 'Hmm.'], ru: ['Мм.', 'Хм.'], uz: ['Mm.', 'Hmm.'] };

export function fillerFor(lang, n = 0) {
  const l = String(lang || '').slice(0, 2).toLowerCase();
  const a = F[l] || F.en;
  return a[Math.abs(Number(n) || 0) % a.length];
}

const norm = (s) => String(s || '').toLowerCase().replace(/[’ʻ‘`]/g, "'");
// greetings, acknowledgements, thanks, yes/no, goodbyes — never worth a filler, whatever their length
const QUICK = new RegExp('^(?:' + [
  'hey(?: there)?', 'hi(?: there)?', 'hello', 'yo', 'good (?:morning|afternoon|evening|night)', 'yes', 'yeah', 'yep', 'yup', 'no', 'nope', 'ok(?:ay)?', 'okey', 'sure', 'alright', 'right', 'got it', 'i see', 'i got it', 'understood',
  'thanks?(?: a lot| so much| very much)?', 'thank you(?: so much| very much)?', 'cool', 'great', 'nice', 'awesome', 'perfect', 'fine', 'good', 'wow', 'really', 'bye(?: bye)?', 'goodbye', 'see you(?: later| soon)?', 'good night', 'sounds good', 'go on', 'continue', 'and', 'what', 'sorry', 'never mind', 'nothing',
  'salom', 'assalomu alaykum', 'ha', "yo'q", 'yoq', "xo'p", 'xop', 'mayli', 'yaxshi', "zo'r", 'tushundim', 'rahmat', 'katta rahmat', 'rahmat katta', 'xayr', "ko'rishguncha", 'hop', 'albatta', 'bo\'ladi', 'tamom', 'davom et', 'nima', 'kechir', 'hechqisi yo\'q',
  'привет', 'здравствуй(?:те)?', 'добрый (?:день|вечер|утро)', 'да', 'нет', 'ага', 'угу', 'ладно', 'хорошо', 'понял(?:а)?', 'ясно', 'спасибо(?: большое)?', 'круто', 'отлично', 'пока', 'до свидания', 'ок', 'окей', 'конечно', 'продолжай', 'что', 'извини', 'ничего',
].join('|') + ')$', 'iu');
// signs that the answer needs real thought or a memory lookup
const THINK = /\b(?:why|how (?:do|does|did|can|could|would|should|come)|explain|compare|difference|plan|plans|advice|suggest|recommend|opinion|what do you think|what should|should i|tell me about|describe|summar|remember|recall|what did i|do you know|help me|decide|meaning|nega|qanday|qanaqa|tushuntir|solishtir|maslahat|fikring|fikringcha|eslay|eslab|eslaysan|yodingda|haqida|bilasan|yordam ber|farqi|rejalash|почему|как (?:мне|можно|лучше|это)|объясни|сравни|разница|посоветуй|совет|что думаешь|что ты думаешь|расскажи|помнишь|вспомни|помоги|реши|значит|план)/iu;

export function needsFiller(text, lang = null) {
  const t = norm(text).replace(/[^\p{L}\p{N}' ?]+/gu, ' ').replace(/\s+/g, ' ').trim();
  if (!t) return false;
  const words = t.replace(/\?/g, '').split(' ').filter(Boolean).length;
  if (QUICK.test(t.replace(/\?/g, '').trim())) return false;       // "Hey.", "Got it", "Rahmat", "Спасибо"
  if (words <= 3) return false;                                    // short turns are answered instantly
  if (THINK.test(t)) return words >= 4;                            // a real question / reasoning / memory cue
  return words >= 9 || (words >= 6 && t.includes('?'));            // long or question-shaped statements
}
