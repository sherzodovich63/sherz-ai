// lib/audioId.js — sound inside videos: what SHERZ can and cannot do, said honestly.
// Today the server only receives picture frames (and an optional browser transcript) of a video, never its audio.
// So a question like "what music is in this video?" gets a plain answer — no guessing, no list of other apps.
// When AUDD_API_KEY is set AND an audio clip (<= ~10 s, mp3/wav/m4a/webm) is passed to identifySong(), the song is identified through AudD (audd.io).
// The browser does not send a clip yet; that part is a separate step, so identifySong() is simply not called until then.

const SOUND_WORDS = /(?<![\p{L}])(?:musiqa\w*|muzika\w*|qo['’ʻ]?shiq\w*|kuy\w*|ohang\w*|melod\w*|sound\s?track\w*|ovoz\w*|tovush\w*|audio\w*|nima\s+chal\w*|music|song\w*|track|tune|soundtrack|sound|мелоди\w*|музык\w*|песн\w*|трек\w*|звук\w*|что\s+играет)/iu;
const ASK_WORDS = /(?<![\p{L}])(?:nima|qaysi|kim|nom\w*|qidir\w*|izla\w*|top\b|topib|aniqla\w*|bil\w*|what|which|who|name|identify|find|search|look\s?up|recogni[sz]e|что|какая|какой|кто|назван\w*|найд\w*|найти|ищи|узна\w*|определи\w*)/iu;

/** The user asks about the music / sound of an attached video (and did not type a title in quotes themselves). */
export function asksAboutVideoSound(text) {
  const t = String(text || '');
  if (!SOUND_WORDS.test(t) || !ASK_WORDS.test(t)) return false;
  if (/["“”«»„]\s*[^"“”«»„]{3,}\s*["“”«»„]/u.test(t)) return false;   // a quoted title / lyric → they gave us something to search
  return true;
}

const NO_AUDIO = {
  uz: "Hozircha videolar ichidagi ovoz va musiqani eshita olmayman — faqat undagi kadrlarni ko'raman. Shuning uchun bu videodagi musiqa nomini aniq ayta olmayman. Agar qo'shiqning nomini, ijrochisini yoki bir-ikki qator so'zlarini yozsangiz, uni qidirib, haqida ma'lumot topib beraman. Videoda ko'ringan narsalarni tasvirlab berishim ham mumkin.",
  ru: 'Пока я не могу слушать звук и музыку внутри видео — я вижу только кадры. Поэтому не могу точно назвать музыку из этого ролика. Если напишете название, исполнителя или пару строк текста, я поищу и расскажу о песне. Также могу описать то, что видно на кадрах.',
  en: "I can't hear sound or music inside videos yet — I only see the frames. So I can't tell you for sure what music is in this one. If you type the song title, the artist, or a line or two of the lyrics, I'll search for it and tell you about the song. I can also describe what's visible in the video.",
};
export function noAudioReply(lang) { return NO_AUDIO[lang] || NO_AUDIO.en; }

export function audioIdConfigured() { return !!process.env.AUDD_API_KEY; }

/** Identify a song from a short audio clip through AudD. Returns { title, artist, album, year, link } or null (nothing recognised / not configured / any error). Never throws. */
export async function identifySong(buffer, mime = 'audio/mpeg') {
  try {
    if (!audioIdConfigured() || !buffer || !buffer.length || buffer.length > 4 * 1024 * 1024) return null;
    const fd = new FormData();
    fd.append('api_token', process.env.AUDD_API_KEY);
    fd.append('return', 'apple_music,spotify');
    fd.append('file', new Blob([buffer], { type: mime }), 'clip');
    const r = await fetch('https://api.audd.io/', { method: 'POST', body: fd, signal: AbortSignal.timeout(12000) });
    if (!r.ok) return null;
    const j = await r.json();
    const x = j && j.status === 'success' ? j.result : null;
    if (!x || !x.title) return null;
    return { title: String(x.title).slice(0, 160), artist: String(x.artist || '').slice(0, 160), album: String(x.album || '').slice(0, 160), year: String(x.release_date || '').slice(0, 4), link: String(x.song_link || '') };
  } catch (e) { console.warn('[audio-id] skipped:', e?.message || e); return null; }
}
// ═══ SONG FROM A VIDEO'S SOUND (audio-id) ═══════════════════════════════════════════════
export function songReply(song, lang) {
  const t = String(song.title || '').trim(), a = String(song.artist || '').trim();
  const who = a ? `"${t}" — ${a}` : `"${t}"`;
  const extra = [song.album, song.year].filter(Boolean).join(', ');
  if (lang === 'ru') return `Музыка в этом видео, судя по распознаванию звука: ${who}${extra ? ` (${extra})` : ''}. Распознавание может ошибаться на шумной записи. Хотите узнать о песне больше — скажите, поищу.`;
  if (lang === 'en') return `By audio recognition, the music in this video is ${who}${extra ? ` (${extra})` : ''}. Recognition can be wrong on a noisy recording. If you'd like to know more about the song, just say so and I'll look it up.`;
  return `Ovozni tanib olish bo'yicha, bu videodagi musiqa: ${who}${extra ? ` (${extra})` : ''}. Shovqinli yozuvda tanish xato bo'lishi mumkin. Qo'shiq haqida ko'proq bilmoqchi bo'lsangiz, ayting — qidirib beraman.`;
}
