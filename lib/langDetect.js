// lib/langDetect.js — which language (and which SCRIPT) a message is written in: Uzbek (Latin or Cyrillic), Russian or English, and whether it mixes them.
// Small, fast, no model call. It is used to give the AI one clear fact ("this person writes Uzbek in Cyrillic") instead of letting it guess from a short or noisy message.
// Honest limits: it knows only uz / ru / en, and very short messages ("ok", "ha") come back with low confidence — callers must treat low confidence as "no signal".

const UZ_LATIN_WORDS = new Set(`men sen u biz siz ular bu shu o'sha mening sening menga senga unga bizga sizga bilan uchun emas ham va lekin ammo juda ancha yana endi hali
bor yo'q yoq kerak mumkin bo'ladi bo'lsa bo'ldi bo'lib qanday qanaqa nima nega nimaga kim kimga qayer qayerda qachon nechta necha qani yaxshi yomon katta kichik
salom rahmat iltimos mayli xo'p ha yo'q aka opa uka singil do'st dost ona ota bugun ertaga kecha hozir keyin oldin kechqurun ertalab tushdan
qil qilish qilib qilsam qilay qilamiz ber berish ayt aytib ol olish kel kelish bor borish ko'r ko'rish o'yla o'ylab bil bilaman bilmayman bilmadim istayman xohlayman
haqida kabi ichida ustida uchun orqali tomonidan faqat hamma hech narsa narsani ish ishlar uy kun kunlar vaqt soat yil oy hafta
yaxshimisiz qalaysiz qalaysan yaxshimisan charchadim charchagan qo'rqyapman xavotir kayfiyat kayfiyatim ishonch ishonchim komil
qol qolding hammasi joyida joyidami ob-havo ob'havo toshkent o'zbek o'zbekcha tilda tilida qiziq qiziqarli hikoya savol javob maslahat yordam`.split(/\s+/).map((w) => w.replace(/’|‘|ʻ|`/g, "'")));
const UZ_LATIN_SUFFIX = /(?:lar|larni|larga|ning|dan|dagi|miz|siz|man|san|moqchi|yapman|yapsan|yapti|yapmiz|ayapman|moqda|ishim|ingiz|ingni|ishga|ishni|gan|gani|ganman|dim|dik|dingiz|ayotgan|mayman|maysan|masman|qilsam|ketyapti|bo'lyapman|bo'lyapti|ding|dami|ibdi|asiz|ayapsiz|ilgan|ildi|ishdi)$/;
const UZ_CYR_WORDS = new Set(`мен сен у биз сиз улар бу шу менинг сенинг менга сенга унга билан учун эмас ҳам ва лекин аммо жуда яна энди ҳали бор йўқ керак мумкин бўлади бўлса бўлди қандай қанақа нима нега ким қаерда қачон нечта қани яхши ёмон катта кичик
салом раҳмат илтимос майли хўп ҳа ака опа дўст она ота бугун эртага кеча ҳозир кейин олдин кечқурун эрталаб қил қилиш қилиб бер айт ол кел кўр ўйла бил биламан билмайман истайман хоҳлайман
ҳақида каби ичида устида фақат ҳамма ҳеч нарса нарсани иш уй кун вақт соат йил ой ҳафта яхшимисиз қалайсиз қалайсан чарчадим ҳаво об-ҳаво тошкент ўзбек тилда тилида қизиқ ҳикоя савол жавоб маслаҳат ёрдам тўғри созлайман нечада учрашамиз банд гаплашамиз`.split(/\s+/));
const RU_WORDS = new Set(`я ты он она оно мы вы они мне тебе ему ей нам вам им меня тебя его её нас вас их мой твой наш ваш это этот эта эти то что как где когда почему зачем кто кому какой какая какие
не нет да ну вот так уже ещё еще очень можно нужно надо есть был была были будет буду хочу хочешь могу можешь знаю знаешь думаю думаешь
привет здравствуй здравствуйте пока спасибо пожалуйста хорошо плохо ладно давай давайте сегодня завтра вчера сейчас потом тогда всегда никогда
и в на с по для из за от до про при без между после перед или но если чтобы потому поэтому тоже также только даже просто совсем
расскажи скажи помоги объясни дело дела делать сделать работа день время человек люди жизнь проблема проблемой встреча встрече подготовиться
интересное космос тяжёлый тяжелый устал устала нормально`.split(/\s+/));
const EN_WORDS = new Set(`i you he she it we they me my your his her our their the a an and or but if so because of to in on at for with about from by as is are was were be been am do does did have has had
will would can could should may might not no yes hello hi hey thanks thank please sorry ok okay what why how when where who which this that these those there here
today tomorrow yesterday now just really very much more some any need want like know think feel tell explain help something nothing anything everything
don't doesn't didn't can't won't i'm i've it's that's let's advice planning week simple words works doing yet`.split(/\s+/));

/** the word lists, shared with lib/codeSwitch.js */
export const WORDS = { UZ_LATIN_WORDS, UZ_CYR_WORDS, RU_WORDS, EN_WORDS, UZ_LATIN_SUFFIX };

const norm = (s) => String(s || '').toLowerCase().replace(/[’‘ʻʼ`]/g, "'");
const tokens = (s) => norm(s).match(/[\p{L}][\p{L}'-]*/gu) || [];

/** → { lang: 'uz'|'ru'|'en'|null, script: 'latin'|'cyrillic'|null, confidence: 0..1, mixed: boolean, secondary: lang|null } */
export function detectLanguage(text) {
  const words = tokens(text);
  const none = { lang: null, script: null, confidence: 0, mixed: false, secondary: null };
  if (!words.length) return none;
  let cyr = 0, lat = 0;
  for (const w of words) { if (/[Ѐ-ӿ]/.test(w)) cyr++; else if (/[a-z]/.test(w)) lat++; }
  const script = cyr > lat ? 'cyrillic' : 'latin';

  const score = { uz: 0, ru: 0, en: 0 };
  for (const w of words) {
    const isCyr = /[Ѐ-ӿ]/.test(w);
    if (isCyr) {
      if (/[ўқғҳ]/.test(w)) score.uz += 3;                                                // letters only Uzbek Cyrillic has
      else if (/[ыэёщъ]/.test(w)) score.ru += 2;                                          // letters Uzbek Cyrillic does not use
      if (UZ_CYR_WORDS.has(w)) score.uz += 2;
      if (RU_WORDS.has(w)) score.ru += 2;
      if (!/[ўқғҳ]/.test(w) && /(?:ать|ять|ить|еть|ется|ешь|ите|ого|ему|ами|ыми|ость|ение|ания)$/.test(w)) score.ru += 1;
      if (/(?:лар|ларни|ларга|нинг|дан|даги|миз|сиз|ман|сан|моқчи|япман|япти|ган|ганман)$/.test(w) && w.length > 4) score.uz += 1;
    } else {
      if (UZ_LATIN_WORDS.has(w)) score.uz += 2;
      if (EN_WORDS.has(w)) score.en += 2;
      if (/o'|g'|sh|ch|ng/.test(w) && w.length > 3 && !EN_WORDS.has(w)) score.uz += 0.5;
      if (w.length > 4 && UZ_LATIN_SUFFIX.test(w) && !EN_WORDS.has(w)) score.uz += 1;
      if (/^(?:the|and|ing|tion)$/.test(w) || /(?:tion|ing|ness|ment)$/.test(w) && w.length > 5) score.en += 0.5;
    }
  }
  // a Latin-letter message cannot be Russian here (Russian typed in Latin is not detected) and a Cyrillic one cannot be English
  if (script === 'cyrillic' && cyr >= lat) score.en = 0;
  if (script === 'latin') score.ru = 0;

  const ranked = Object.entries(score).sort((a, b) => b[1] - a[1]);
  const [top, topScore] = ranked[0], [second, secondScore] = ranked[1];
  if (topScore < 1.5) return { ...none, script };                                          // no real signal (too short, a name, a number…)
  const total = ranked.reduce((a, [, v]) => a + v, 0) || 1;
  const confidence = Math.max(0, Math.min(1, (topScore / total) * Math.min(1, topScore / 4)));
  const mixed = secondScore >= 2 && secondScore >= topScore * 0.3;
  return { lang: top, script, confidence: Number(confidence.toFixed(2)), mixed, secondary: mixed ? second : null };
}

/** the one-line fact handed to the AI about the person's latest message ('' when there is no clear signal) */
export function languageFact(text, { voice = false } = {}) {
  const d = detectLanguage(text);
  if (!d.lang || d.confidence < 0.55) return '';
  if (d.lang === 'uz') {
    const sc = d.script === 'cyrillic'
      ? 'in CYRILLIC script. Answer in Uzbek Cyrillic (ў, қ, ғ, ҳ), the same way they write — do not switch to Latin Uzbek and do not answer in Russian.'
      : 'in LATIN script. Answer in Uzbek Latin (o‘, g‘) — do not switch to Cyrillic and do not answer in Russian.';
    const mix = d.mixed ? ` Some ${d.secondary === 'en' ? 'English' : 'Russian'} words are mixed in; that is normal speech — keep answering in Uzbek and keep their borrowed words as they wrote them.` : '';
    return `LANGUAGE FACT (from the text itself, not a guess): the person's latest message is Uzbek, written ${sc}${mix}`;
  }
  if (voice) {                                                                                // spoken turns: recognition noise must not flip the language, but a clear full sentence must be answered in its language
    const words = (String(text || '').match(/[\p{L}][\p{L}'’-]*/gu) || []).length;
    if (d.lang !== 'en' || words < 3 || d.confidence < 0.8) return '';                      // English only: recognition often writes spoken Uzbek as Russian words, so a Russian-looking turn must NOT flip the language
    return "LANGUAGE FACT (spoken, from the text itself): the person's last full sentence is English. Answer ENTIRELY in English; do not add any Uzbek or Russian words or sentences.";
  }
  const name = d.lang === 'ru' ? 'Russian' : 'English';
  const mix = d.mixed ? ` A few ${d.secondary === 'uz' ? 'Uzbek' : d.secondary === 'en' ? 'English' : 'Russian'} words are mixed in; answer in ${name}.` : '';
  return `LANGUAGE FACT (from the text itself, not a guess): the person's latest message is ${name}.${mix}`;
}

/** languageFact for a TEXT-chat turn. Same as languageFact(), plus: a short but plainly English/Russian command ("Show my todos", "Add a todo: check setup")
 *  that is below languageFact's confidence bar still gets the fact — when it has 3+ words, no mixed-language signal, a clear leader, and nothing in it looks Uzbek.
 *  Never turns an Uzbek sentence with English tech words ("my todo larimni ko'rsat") into English. */
export function languageFactForChat(text) {
  const d = detectLanguage(text);
  if (d.lang === 'uz') return languageFact(text);
  const toks = tokens(text);
  const looksUzbek = toks.some((w) => UZ_LATIN_WORDS.has(w) || /o'|g'/.test(w) || (w.length > 4 && UZ_LATIN_SUFFIX.test(w) && !EN_WORDS.has(w)));
  if (looksUzbek) return '';
  const base = languageFact(text);
  if (base) return base;
  if ((d.lang === 'en' || d.lang === 'ru') && !d.mixed && d.confidence >= 0.35 && toks.length >= 3) {
    const name = d.lang === 'ru' ? 'Russian' : 'English';
    return `LANGUAGE FACT (from the text itself): the person's latest message is ${name}. Answer in ${name}.`;
  }
  return '';
}

/** the same, for the newest user turn of a chat-completions `messages` array (text or vision-array content) */
export function languageFactForMessages(messages) {
  const last = [...(messages || [])].reverse().find((m) => m && m.role === 'user');
  let text = last?.content;
  if (Array.isArray(text)) text = text.filter((p) => p?.type === 'text').map((p) => p.text).join(' ');
  return languageFactForChat(text);
}
