// brain/tone.js — emotion + tone adapter. Reads the person's mood from their words (and, in voice, how fast they spoke) and shapes HOW SHERZ answers:
// length, pace and delivery (confident · humorous · empathetic · concise). Identity never moves: every directive ends with the identity lock.
//
//   const tracker = createToneTracker();                       // one per conversation / voice session (smooths the mood across turns)
//   const profile = tracker.update(userText, { lang, speech }); // speech: { wps } words per second, optional
//   systemPrompt += '\n\n' + toneDirective(profile, { voice });
//   const plan = deliveryPlan(profile, { voice });              // { style, maxSentences, maxWords, speed (TTS speed 0.9–1.1), humor }
//   reply = capReply(reply, plan)                               // voice: never longer than the plan
// No model call, no network — a few microseconds per turn.

const L = {
  sad: ["sad", "depressed", "lonely", "heartbroken", "crying", "hopeless", "miss him", "miss her", "hurts", "lost my", "xafa", "qayg'u", "yolg'iz", "yig'layapman", "afsus", "ko'nglim", "og'ir kun", "грустно", "печально", "одинок", "плачу", "больно", "тяжело", "тоскую"],
  tired: ["tired", "exhausted", "sleepy", "burned out", "burnt out", "charchadim", "charchoq", "uyqum", "устал", "устала", "хочу спать", "выгорел"],
  anxious: ["worried", "anxious", "scared", "afraid", "nervous", "panic", "stressed", "stress", "xavotir", "qo'rqaman", "qo'rqyapman", "tashvish", "asabiy", "bezovta", "волнуюсь", "боюсь", "тревож", "паник", "страшно"],
  angry: ["angry", "furious", "hate", "annoying", "stupid", "useless", "wtf", "damn", "jahlim", "g'azab", "ahmoq", "bezor", "nafrat", "jinni", "бесит", "злой", "злюсь", "ненавижу", "достал", "тупой", "тупо"],
  happy: ["great", "awesome", "amazing", "love it", "yay", "haha", "lol", "congrats", "thank you so much", "ajoyib", "zo'r", "mazza", "xursand", "baxtli", "tabrik", "hahaha", "круто", "отлично", "супер", "ура", "класс", "ахах", "рад"],
  confused: ["confused", "don't understand", "do not understand", "what do you mean", "huh", "tushunmadim", "tushunmayapman", "nima degani", "не понял", "не понимаю", "что значит", "в смысле"],
  urgent: ["asap", "hurry", "right now", "quickly", "urgent", "emergency", "tezroq", "shoshilinch", "hoziroq", "срочно", "быстрее", "немедленно"],
  jokey: ["joke", "funny", "haha", "lol", "hazil", "kulgili", "шутк", "смешно", "ахах"],
};
const EMOJI = { sad: /[😢😭😞☹🙁💔]/u, angry: /[😡🤬😤]/u, happy: /[😂😄😊😁🎉🥳😍]/u, anxious: /[😰😨😟😱]/u, tired: /[😴🥱]/u };
const norm = (s) => String(s || '').toLowerCase().replace(/[’ʻ‘`]/g, "'");
const MOODS = ['sad', 'tired', 'anxious', 'angry', 'happy', 'confused'];

export function detectTone(text, { speech } = {}) {
  const raw = String(text || ''), t = norm(raw);
  const scores = { sad: 0, tired: 0, anxious: 0, angry: 0, happy: 0, confused: 0, urgent: 0, jokey: 0 };
  for (const k of Object.keys(L)) for (const w of L[k]) if (t.includes(w)) scores[k] += w.length >= 5 ? 1 : 0.6;
  for (const [k, r] of Object.entries(EMOJI)) if (r.test(raw)) scores[k] += 1;
  const letters = raw.replace(/[^\p{L}]/gu, '');
  const caps = letters.length >= 8 && raw.replace(/[^\p{Lu}]/gu, '').length / letters.length > 0.6;
  if (caps) { scores.angry += 0.8; scores.happy += 0.3; }
  if (/!{2,}/.test(raw)) { scores.angry += 0.3; scores.happy += 0.5; }
  if (/\?{2,}/.test(raw)) scores.confused += 0.4;
  if (speech?.wps > 3.6) scores.urgent += 0.6;
  const words = (t.match(/[\p{L}\p{N}']+/gu) || []).length;
  return { scores, words };
}

const mix = (a, b, k) => a * k + b * (1 - k);

export function createToneTracker({ decay = 0.45 } = {}) {
  const carry = {};
  return {
    update(text, opts = {}) {
      const { scores, words } = detectTone(text, opts);
      for (const k of Object.keys(scores)) carry[k] = mix(carry[k] || 0, scores[k], decay);
      let mood = 'neutral', best = 0.55;
      for (const k of MOODS) if (carry[k] > best) { mood = k; best = carry[k]; }
      const intensity = mood === 'neutral' ? 0 : Math.min(1, best / 2.5);
      return { mood, intensity, urgent: carry.urgent >= 0.6, jokey: carry.jokey >= 0.6, brisk: words > 0 && words <= 3 && mood === 'neutral', words, scores: { ...carry } };
    },
    reset() { for (const k of Object.keys(carry)) delete carry[k]; },
  };
}

export function deliveryPlan(p, { voice = false } = {}) {
  const base = { style: 'confident', maxSentences: voice ? 4 : 8, maxWords: voice ? 70 : 220, speed: 1.0, humor: !p || p.mood === 'neutral' || p.mood === 'happy' };
  if (!p) return base;
  switch (p.mood) {
    case 'sad': case 'tired': return { ...base, style: 'empathetic', maxSentences: voice ? 3 : 6, maxWords: voice ? 45 : 140, speed: 0.93, humor: false };
    case 'anxious': return { ...base, style: 'empathetic', maxSentences: voice ? 3 : 6, maxWords: voice ? 50 : 150, speed: 0.97, humor: false };
    case 'angry': return { ...base, style: 'concise', maxSentences: 2, maxWords: voice ? 30 : 90, speed: 1.04, humor: false };
    case 'confused': return { ...base, style: 'clear', maxSentences: voice ? 3 : 6, maxWords: voice ? 55 : 160, speed: 0.97, humor: false };
    case 'happy': return { ...base, style: 'humorous', maxSentences: voice ? 3 : 7, maxWords: voice ? 55 : 180, speed: 1.05, humor: true };
    default:
      if (p.urgent) return { ...base, style: 'concise', maxSentences: 2, maxWords: voice ? 30 : 90, speed: 1.06, humor: false };
      if (p.brisk) return { ...base, style: 'concise', maxSentences: voice ? 2 : 4, maxWords: voice ? 35 : 100, speed: 1.02 };
      if (p.jokey) return { ...base, style: 'humorous', humor: true, speed: 1.04 };
      return base;
  }
}

const STYLE = {
  confident: 'Direct and sure of yourself. Say the useful thing first, with a real opinion where it fits.',
  humorous: 'Light and quick-witted: one small, natural joke or playful turn at most, never at the person\'s expense, then the actual answer.',
  empathetic: 'Warm, steady and unhurried. Acknowledge what they feel in one short, natural line before anything else. No jokes, no lists, no rushing to fix, no clinical phrases.',
  concise: 'Calm and brief. Answer first, no preamble, no apologising loops, no defensiveness. Short sentences.',
  clear: 'Patient and plain. Restate the point in simpler words with one concrete example. One idea at a time.',
};
export const IDENTITY_LOCK = 'This only shapes delivery. You are still SHERZ: same name, same values, same opinions, and you answer in the language of the person\'s last sentence.';

export function toneDirective(p, { voice = false } = {}) {
  // a plain, calm text chat gets no extra instruction at all (long answers, code and essays must not be capped)
  if (!voice && (!p || (p.mood === 'neutral' && !p.urgent && !p.jokey))) return '';
  const plan = deliveryPlan(p, { voice });
  const lines = [`DELIVERY (this turn): ${STYLE[plan.style]}`, `Length: at most ${plan.maxSentences} sentence${plan.maxSentences === 1 ? '' : 's'} (~${plan.maxWords} words).`];
  if (!plan.humor) lines.push('No humour this turn.');
  if (p && p.mood !== 'neutral') lines.push(`The person seems ${p.mood === 'tired' ? 'tired' : p.mood}${p.intensity > 0.6 ? ' (strongly)' : ''}; never name or diagnose the mood out loud.`);
  lines.push(IDENTITY_LOCK);
  return lines.join('\n');
}

// one tracker per person, remembered for 30 min of silence (max 500 people) — what brain/systemContext.js calls each turn
const trackers = new Map();
export function toneFor(key, text, { voice = false, lang, speech } = {}) {
  const now = Date.now();
  for (const [k, v] of trackers) if (now - v.at > 30 * 60_000) trackers.delete(k);
  let e = trackers.get(key);
  if (!e) { e = { t: createToneTracker(), at: now }; if (trackers.size >= 500) trackers.delete(trackers.keys().next().value); }
  e.at = now; trackers.delete(key); trackers.set(key, e);
  const profile = e.t.update(text, { lang, speech });
  return { profile, plan: deliveryPlan(profile, { voice }), block: toneDirective(profile, { voice }) };
}

// hard cap for spoken replies: cut at a sentence boundary, never mid-sentence
export function capReply(text, plan) {
  const s = String(text || '');
  const parts = s.match(/[^.!?…]+[.!?…]+["')»]?\s*|[^.!?…]+$/g) || [s];
  let out = '', n = 0, words = 0;
  for (const part of parts) {
    const w = (part.match(/\S+/g) || []).length;
    if (n >= plan.maxSentences || (n > 0 && words + w > plan.maxWords * 1.25)) break;
    out += part; n++; words += w;
  }
  return out.trim() || s.trim();
}
