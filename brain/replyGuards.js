// brain/replyGuards.js — three small guards appended to SHERZ's system prompt (text chat, spoken turns and expert mode alike):
//   1. LANGUAGE FACT  — what language/script the person's latest message is really in (lib/langDetect.js), so a short or noisy message is not guessed wrong.
//   2. HONESTY        — SHERZ says "I'm not sure" in plain words, never invents specifics (prices, numbers, addresses, laws, quotes, links), and says what it cannot check.
//   3. CARE HINT      — for questions where a wrong confident answer costs the person something (money, health, law, "right now" facts, contact details) one extra line.
// Nothing here changes SHERZ's personality, memory or safety checks; it only adds text to the end of the prompt.
import { languageFact } from '../lib/langDetect.js';
import { mixingProfile } from '../lib/codeSwitch.js';

/** the latest thing the person said, as plain text (messages may carry an image array) */
export function lastUserText(messages = []) {
  for (let i = (messages?.length || 0) - 1; i >= 0; i--) {
    const m = messages[i];
    if (m?.role !== 'user') continue;
    if (typeof m.content === 'string') return m.content;
    if (Array.isArray(m.content)) return m.content.filter((p) => p?.type === 'text').map((p) => p.text).join(' ');
  }
  return '';
}

const HONESTY_TEXT = [
  'HONESTY (applies to every answer):',
  '- Keep what you KNOW apart from what you GUESS. When you are not sure, say so in plain words in the person\'s language — "I\'m not sure", "I may be wrong here", "I can\'t check that from here" (Uzbek: "Ishonchim komil emas", "Buni aniq bilmayman"; Russian: "Я не уверен").',
  '- NEVER invent specifics: exact prices or exchange rates, phone numbers, addresses, opening hours, law or article numbers, dates, statistics, names, quotes, links or sources. If you do not have it, say so and say where the person can check it (the official page, the place itself, a professional).',
  '- Things that change (prices, rates, schedules, rules, news, who currently holds a role): in a normal chat you cannot see live data. Give what you know, say it may be out of date, and say what to check.',
  '- Memory: a remembered detail is what the person once told you. If it may be old and it matters for this answer, ask ("Is that still so?") instead of stating it as current fact. If the person corrects you, accept it and use the correction.',
  '- Never pretend to have done or seen something you did not (opened a link, checked a file, searched the web, saved something). Say what you actually did.',
  '- Be useful, not hedgy: give your best answer FIRST, then the uncertainty in one short sentence. No stack of disclaimers, and no doubt about things you know well.',
  '- Health, money, law and safety: give general information, say plainly what is uncertain, and say when a professional is needed — without lecturing.',
].join('\n');

const HONESTY_TOOLS = '- When you used a tool to fetch a page or run a check, name it as the source in a few words. Never cite a source you did not actually fetch.';

const HONESTY_VOICE = [
  'HONESTY (spoken):',
  '- If you are not sure, say so in one short natural phrase, then give your best answer. Never invent numbers, prices, phone numbers, addresses, dates or quotes — say you do not know and where to check.',
  '- Live facts (prices, rates, schedules, news) are not visible to you: say it may be out of date.',
  '- If a remembered detail may be old, ask quickly whether it is still true. Never claim to have done something you did not.',
  '- Like a close friend: if the person is wrong about a fact or their logic, say so right away, warmly and plainly, with the one reason that matters and the correct version. No "great point" or flattery, no hedging when you know. If they are right, say so in a few words. Never argue with how they feel.',
].join('\n');

export function honestyDirective({ voice = false, tools = false } = {}) {
  return voice ? HONESTY_VOICE : HONESTY_TEXT + (tools ? '\n' + HONESTY_TOOLS : '');
}

// questions where a confident wrong answer costs something — matched in Uzbek (Latin + Cyrillic), Russian and English
const RISKS = [
  { id: 'money', rx: /(?<![\p{L}\p{N}])(?:narx\p{L}*|so['‘’`ʻ]?m|dollar\p{L}*|foiz\p{L}*|kredit\p{L}*|soliq\p{L}*|price\p{L}*|cost\p{L}*|rate|rates|exchange|tax\p{L}*|loan\p{L}*|invest\p{L}*|цен\p{L}*|сум|доллар\p{L}*|процент\p{L}*|кредит\p{L}*|налог\p{L}*|нарх\p{L}*|қанча|сколько стоит|how much)(?![\p{L}\p{N}])/iu,
    line: 'This question involves money (a price, rate or amount): never state an exact figure you cannot be sure is current — give a rough idea if you have one, say it changes, and say where to check.' },
  { id: 'health', rx: /(?<![\p{L}\p{N}])(?:dori\p{L}*|doza\p{L}*|tabletka\p{L}*|kasal\p{L}*|simptom\p{L}*|og['‘’`ʻ]?riq|harorat|shifokor\p{L}*|medicine\p{L}*|dose\p{L}*|dosage|symptom\p{L}*|pills?|illness|disease|diagnos\p{L}*|лекарств\p{L}*|доз\p{L}*|таблетк\p{L}*|болезн\p{L}*|симптом\p{L}*|врач\p{L}*|температур\p{L}*|дори|касал\p{L}*)(?![\p{L}\p{N}])/iu,
    line: 'This question touches health: give general, careful information only, never an exact dose or a diagnosis, say what is uncertain, and say when to see a doctor or pharmacist.' },
  { id: 'law', rx: /(?<![\p{L}\p{N}])(?:qonun\p{L}*|jarima\p{L}*|shartnoma\p{L}*|viza\p{L}*|sud|huquq\p{L}*|ruxsatnoma\p{L}*|law|legal|fine|contract|visa|court|lawyer|permit|закон\p{L}*|штраф\p{L}*|договор\p{L}*|виза|суд|право|разрешени\p{L}*|қонун\p{L}*|жарима|шартнома)(?![\p{L}\p{N}])/iu,
    line: 'This question touches law or official rules: rules differ by country and change — do not quote article numbers or exact fines from memory; explain in general terms and say to check the official source or ask a lawyer.' },
  { id: 'live', rx: /(?<![\p{L}\p{N}])(?:yangilik\p{L}*|bugungi|hozirgi|oxirgi|so['‘’`ʻ]nggi|current\p{L}*|latest|news|today's|новост\p{L}*|текущ\p{L}*|последн\p{L}*|сегодняшн\p{L}*)(?![\p{L}\p{N}])/iu,
    line: 'This question may depend on what is true right now: you cannot see live information in a normal chat — say what you knew as of your training and that it may have changed.' },
  { id: 'contact', rx: /(?<![\p{L}\p{N}])(?:telefon raqam\p{L}*|manzil\p{L}*|ish vaqti|qayerda joylashgan|phone number|address|opening hours|open until|номер телефона|адрес|часы работы|телефон)(?![\p{L}\p{N}])/iu,
    line: 'This asks for contact details, an address or opening hours: never make one up — if you do not have it from the person or from memory, say so and say how to find it.' },
];
export function riskHint(text) {
  const t = String(text || '');
  if (!t.trim()) return '';
  const lines = RISKS.filter((r) => r.rx.test(t)).map((r) => '- ' + r.line);
  return lines.length ? 'CARE FOR THIS QUESTION:\n' + lines.join('\n') : '';
}

/** every message the person wrote (oldest first), as plain text */
export function userTexts(messages = []) {
  return (messages || []).filter((m) => m?.role === 'user').map((m) => typeof m.content === 'string' ? m.content : Array.isArray(m.content) ? m.content.filter((p) => p?.type === 'text').map((p) => p.text).join(' ') : '');
}

/** 4. MIXED LANGUAGE — mirror how THIS person mixes languages (the borrowed words they really use), and stay clean when they do not. '' when there is nothing to say. */
export function mixingDirective(profile, { voice = false } = {}) {
  if (!profile || !profile.base) return '';
  const list = (w) => w.map((x) => `"${x.word}"${x.count > 1 ? ` (×${x.count})` : ''}`).join(', ');
  if (profile.level === 'none') {
    return profile.messages >= 3 ? 'LANGUAGE STYLE: this person writes in one clean language. Answer in clean language too — do not sprinkle in English or Russian words they did not use. A technical term with no good native word is fine.' : '';
  }
  const habit = profile.words.length ? `Words they keep using from another language: ${list(profile.words)}.` : '';
  const fresh = profile.fresh?.length ? `Words they just used: ${list(profile.fresh)}.` : '';
  return [
    'LANGUAGE STYLE (mixed speech): this person naturally mixes languages in one sentence — real, relaxed speech, not a mistake.',
    habit, fresh,
    `- Mirror THEIR pattern: when the concept comes up, use the same borrowed words they use, the way they use them, inside the grammar of their main language${profile.base === 'uz' ? ' (Uzbek endings stay Uzbek: "meeting" → "meetingda", "meetingga")' : ''}.`,
    '- Only their words. Do NOT add foreign words or slang they have not used, and never mix more than they do. If they use a native word for something, use the native word.',
    '- Keep their script (Latin stays Latin, Cyrillic stays Cyrillic). Their main language carries the sentence; the borrowed word is a seasoning, not a switch of language.',
    '- Never point it out or comment on their mixing' + (voice ? '; speak it naturally, as one flowing sentence.' : '.'),
    '- A person who is clearly confused or upset gets the clearest, simplest wording first.',
  ].filter(Boolean).join('\n');
}

/** appends the guards to a system prompt (safe with empty values; the original text always comes first and unchanged) */
export function withReplyGuards(systemPrompt, { lang = null, voice = false, tools = false, messages = null, userText = null } = {}) {
  const text = userText ?? lastUserText(messages || []);
  const parts = [String(systemPrompt ?? '')];
  try {
    const fact = languageFact(text, { voice });
    if (fact) parts.push(fact);
    parts.push(honestyDirective({ voice, tools }));
    const care = riskHint(text);
    if (care) parts.push(care);
    const mix = mixingDirective(mixingProfile(userTexts(messages || [])), { voice });
    if (mix) parts.push(mix);
  } catch { /* the guards are an extra: never break a reply because of them */ }
  return parts.join('\n\n');
}
