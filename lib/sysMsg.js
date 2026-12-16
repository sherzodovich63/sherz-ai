// lib/sysMsg.js — the short messages SHERZ shows when something goes wrong, in the language the person is writing in
// (uz / ru / en; English when unsure). One place, so no raw error text and no single-language message ever reaches a user.
const MSG = {
  slow:  { uz: "Javob kechikdi. Iltimos, bir oz kutib, qayta urinib ko'ring.", ru: 'Ответ задержался. Пожалуйста, попробуйте ещё раз через минуту.', en: 'That took too long. Please try again in a moment.' },
  busy:  { uz: "Hozir so'rovlar juda ko'p. Iltimos, birozdan so'ng qayta urinib ko'ring.", ru: 'Сейчас слишком много запросов. Попробуйте чуть позже.', en: "I'm very busy right now. Please try again in a little while." },
  error: { uz: "Kechirasiz, hozir javob bera olmadim. Iltimos, qayta urinib ko'ring.", ru: 'Извините, сейчас не получилось ответить. Попробуйте ещё раз.', en: "Sorry, I couldn't answer just now. Please try again." },
  empty: { uz: "Hmm, bir oz qiyin bo'ldi. Iltimos, qayta urinib ko'ring.", ru: 'Хм, не получилось. Попробуйте ещё раз.', en: 'Hmm, that was tricky. Could you try again?' },
  login: { uz: 'Seans tugadi. Iltimos, qaytadan kiring.', ru: 'Сессия истекла. Пожалуйста, войдите снова.', en: 'Your session expired. Please sign in again.' },
};

/** 'uz' | 'ru' | 'en' from the person's own words (Cyrillic → ru, Uzbek markers → uz, otherwise en) */
export function guessLang(text) {
  const s = String(text || '').slice(0, 400);
  const cyr = (s.match(/[Ѐ-ӿ]/g) || []).length;
  const lat = (s.match(/[A-Za-z]/g) || []).length;
  if (cyr > lat && cyr > 0) return 'ru';
  if (/[oOgG][ʻ'’‘`]|\b(salom|assalom|qalay|qanday|nima|nega|qayer|bugun|ertaga|menga|mening|bilan|uchun|haqida|kerak|iltimos|rahmat|yaxshi|yo'q|yoq|bor|bo'l|qil|ber|ko'r|qidir|ayt|yoz|qancha|qaysi|nechi|qani|kurs|toshkent|samarqand|buxoro|o'zbek)\w*/i.test(s)) return 'uz';
  if (/\w+(dagi|ning|lari|larni|lardan|imiz|ingiz|mizda|ingizda)\b/i.test(s)) return 'uz';
  return 'en';
}

export function sysMsg(key, userText = '', lang = null) {
  const row = MSG[key] || MSG.error;
  const l = lang && row[lang] ? lang : guessLang(userText);
  return row[l] || row.en;
}
