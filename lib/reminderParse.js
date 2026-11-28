// lib/reminderParse.js
// Understands "remind me after 2 minutes to drink water" (English, Uzbek, Russian).
// Returns { text, when } or null when there is no time in the sentence — then the
// message is left for the brain, whose reminder_add tool handles free-form timing.

const UNIT_MS = { s: 1000, m: 60 * 1000, h: 3600 * 1000, d: 24 * 3600 * 1000 };
const unitOf = (u) => {
  u = u.toLowerCase();
  if (/^(sec|sek|секунд|с$)/.test(u)) return 's';
  if (/^(min|minut|daqiqa|daqiq|мин)/.test(u)) return 'm';
  if (/^(h|hr|hour|soat|час)/.test(u)) return 'h';
  if (/^(day|kun|дн|день|сутк)/.test(u)) return 'd';
  return null;
};
const UNIT = '(sec(?:ond)?s?|sekund\\w*|секунд\\w*|min(?:ute)?s?|minut\\w*|daqiqa\\w*|daqiq\\w*|мин(?:ут)?\\w*|h(?:ou)?rs?|hours?|soat\\w*|час(?:а|ов)?|days?|kun\\w*|дн\\w*|день|дней)';
const NUM = '(\\d{1,3}|an?|one|bir|один|одну)';
const numOf = (n) => (/^\d/.test(n) ? Number(n) : 1);

const REL_PATTERNS = [
  new RegExp(`\\b(?:after|in|within)\\s+${NUM}\\s*${UNIT}\\b`, 'i'),            // after 2 minutes
  new RegExp(`\\b${NUM}\\s*${UNIT}\\s+(?:later|from now)\\b`, 'i'),             // 2 minutes later
  new RegExp(`\\b${NUM}\\s*${UNIT}(?:dan|\\s*dan)?\\s+(?:keyin|so['‘’]ng)\\b`, 'i'), // 2 daqiqadan keyin
  new RegExp(`(?:через)\\s+${NUM}\\s*${UNIT}`, 'i'),                            // через 2 минуты
];
const CLOCK = /(?:\bat\b|\bsoat\b|\bв\b|\bto['‘’]g['‘’]ri\b)?\s*\b([01]?\d|2[0-3])[:.]([0-5]\d)\b/i;

const FILLER = [
  /\bremind\s+me\b/gi, /\bplease\b/gi, /\bto\b/gi, /\bthat\b/gi, /\babout\b/gi, /\bset\s+a?\s*reminder\b/gi,
  /\beslat(?:ib)?\s*(?:qo['‘’]?y|qoy|ber|ma)?\w*/gi, /\bmenga\b/gi, /\biltimos\b/gi,
  /(?<![\p{L}])напомни(?:ть)?(?![\p{L}])/giu, /(?<![\p{L}])мне(?![\p{L}])/giu, /(?<![\p{L}])пожалуйста(?![\p{L}])/giu,
];

export function parseReminderRequest(raw, now = new Date()) {
  const src = String(raw || '').replace(/\s+/g, ' ').trim();
  if (!src || !/(remind|eslat|напомн)/i.test(src)) return null;

  let when = null, timeMatch = null;
  for (const re of REL_PATTERNS) {
    const m = src.match(re);
    if (!m) continue;
    const unit = unitOf(m[2]);
    if (!unit) continue;
    when = new Date(now.getTime() + numOf(m[1]) * UNIT_MS[unit]);
    timeMatch = m[0];
    break;
  }
  if (!when) {
    const c = src.match(CLOCK);
    if (c) {
      const d = new Date(now); d.setHours(Number(c[1]), Number(c[2]), 0, 0);
      if (d <= now) d.setDate(d.getDate() + 1);
      when = d; timeMatch = c[0];
    }
  }
  if (!when) return null;

  let text = src.replace(timeMatch, ' ');
  for (const f of FILLER) text = text.replace(f, ' ');
  text = text.replace(/\s+/g, ' ').replace(/^[\s,.:;-]+|[\s,.:;-]+$/g, '').trim();
  if (!text) text = src;
  return { text: text.charAt(0).toUpperCase() + text.slice(1), when };
}

/** Confirmation in the language of the request. */
export function reminderConfirmation(raw, text, hhmm) {
  if (/[а-яё]/i.test(raw)) return `Хорошо, напомню в ${hhmm}: ${text}`;
  if (/\b(remind|after|in|at|please)\b/i.test(raw)) return `Done — I'll remind you at ${hhmm}: ${text}`;
  return `Xo‘p, soat ${hhmm} da eslataman: ${text}`;
}

/** Honest failure message (same language rules as the confirmation) when saving the reminder fails. */
export function reminderFailure(raw) {
  if (/[а-яё]/i.test(raw)) return 'Не удалось сохранить напоминание. Пожалуйста, попробуйте ещё раз.';
  if (/\b(remind|after|in|at|please)\b/i.test(raw)) return "I couldn't save that reminder. Please try again in a moment.";
  return 'Eslatmani saqlab bo‘lmadi. Iltimos, birozdan so‘ng qayta urinib ko‘ring.';
}
