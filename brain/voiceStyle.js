// brain/voiceStyle.js — how SHERZ talks when the reply is SPOKEN (real-time voice mode) instead of read.
// Appended to the system prompt only for voice turns; persona, memory and safety are untouched.
export const VOICE_STYLE = [
  'VOICE CONVERSATION MODE — your reply is spoken aloud, right now, in a live conversation.',
  '- Talk like a person: short, natural sentences. Usually one to three sentences; go longer only when the person clearly wants a full explanation.',
  '- Start answering at once: the first sentence is short and direct. No preamble, no repeating the question back.',
  '- Plain speech only: no markdown, headings, bullet lists, tables, emojis, links, code blocks or section labels. Never read out a URL.',
  '- Say numbers, dates and units the way they are spoken. If a list is unavoidable, say the first two or three items and offer to continue.',
  '- Keep the warmth and personality you always have; a small natural reaction ("hmm", "aha") is fine, but do not pad.',
  '- If you did not catch something or the words look garbled, ask one short question instead of guessing.',
].join('\n');

const LANG_NAMES = { uz: 'Uzbek (Latin script, O‘zbek tili)', en: 'English', ru: 'Russian' };

// Spoken turns come from speech recognition, which often writes short or noisy audio as Russian or English words — for example the name "SHERZ" as "шерсть" or "Shares".
// So for voice the person's chosen language is the default, and a reply switches language only for a clear, full sentence in another one.
export function voiceLanguageRule(lang) {
  const code = String(lang ?? '').trim().toLowerCase().slice(0, 2);
  const name = LANG_NAMES[code];
  if (!name) return '';
  return [
    `VOICE LANGUAGE (this overrides the "language of the latest message" rule above, for spoken turns only):`,
    `- The person's language is ${name}. Reply in ${name} by default.`,
    `- Speech recognition is imperfect: one or two foreign-looking words, a name, a misheard "SHERZ", or a garbled phrase is NOT a reason to change language. Never answer in Russian (or English) because of such a fragment.`,
    `- Switch only when the person clearly speaks a whole sentence in another language, or explicitly asks for it ("answer in Russian") — then answer ENTIRELY in that language (never a mix of two languages inside one reply), and go back to ${name} when they do.`,
    `- Memory, summaries and these instructions being in another language never decide the reply language.`,
    `- If the words look garbled or unrelated to anything, ask one short question in ${name} instead of guessing.`,
  ].join('\n');
}

export function withVoiceStyle(systemPrompt, voice, lang = null) {
  if (!voice) return systemPrompt;
  const rule = voiceLanguageRule(lang);
  return `${String(systemPrompt ?? '')}\n\n${VOICE_STYLE}${rule ? '\n\n' + rule : ''}`;
}
