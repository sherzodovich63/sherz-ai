// lib/voice/heal.js — self-healing reply layer. Runs on each sentence AFTER the existing reply guard and BEFORE text-to-speech.
//   healSentence(s, ctx)  → { text, action: 'pass' | 'fixed' | 'drop' | 'reroute', reasons: [...] }
//   createHealer(ctx, { translate })  → streaming helper for the pipeline: await healer.push(sentence) → { say: [sentences to speak], events }
//   audit(reply, ctx)     → [{ type, sentence }]   the single judge used by the probe harness (offline matrix and live model runs)
// ctx: { lang: 'uz'|'en'|'ru' (language the person spoke), hasMemory: bool, mustMention: [strings that must appear when recall is expected] }
//
// What it repairs: robotic disclaimers ("As an AI…", "I don't have personal preferences…"), wrong self-names ("I'm ChatGPT" → SHERZ), generic labels
// ("I'm a virtual assistant" → SHERZ), name denial, "I don't remember you" when memory exists, and a sentence in the wrong language (translated if a
// translate() is supplied and answers in time, otherwise dropped). Honest statements ("No, I'm SHERZ, an AI") are left alone.

const A = "['’ʻ‘`]";
const U = (s) => s.replace(/'/g, A);                       // write Uzbek apostrophes with ' and match every variant
const WB = '(?:(?<![\\p{L}\\p{N}])(?=[\\p{L}\\p{N}])|(?<=[\\p{L}\\p{N}])(?![\\p{L}\\p{N}]))';   // \b that also works for Cyrillic
const re = (src, f = 'iu') => new RegExp(U(src).replace(/\\b/g, WB).replace(/(?<!\[)\\w/g, '[\\p{L}\\p{N}_]'), f);

// ── disclaimers: a CLAUSE matching any of these is removed (rest of the sentence kept); a sentence that is only disclaimer is dropped ──
const DISCLAIMER = [
  // English
  re("^as an? (?:ai|artificial intelligence|language model|assistant|digital assistant|virtual assistant|chatbot)\\b"),
  re("\\bi(?:'m| am) (?:just|only|merely|simply) (?:an? )?(?:ai|artificial intelligence|language model|chatbot|program|bot|machine|assistant|computer)\\b"),
  re("\\bi (?:don'?t|do not) have (?:any )?(?:personal )?(?:opinions?|preferences?|feelings?|emotions?|experiences?|favou?rites?|tastes?)\\b"),
  re("\\bi (?:can'?t|cannot) (?:truly |really |actually )?(?:feel|taste|have (?:personal )?(?:opinions?|preferences?|feelings?|favou?rites?))\\b"),
  re("\\bi (?:don'?t|do not) have a name\\b|\\bi have no name\\b"),
  re("\\bi(?:'m| am) (?:not capable of|unable to) (?:having |feeling )?(?:opinions?|feelings?|emotions?)\\b"),
  // Uzbek
  re("\\bmen\\s+(?:shunchaki|faqat|oddiy|jar?ayon)?\\s*(?:bir\\s+)?(?:sun'iy intellekt|dastur|chatbot|bot|til modeli)\\w*"),
  re("\\bsun'iy intellekt sifatida\\b"),
  re("\\bmen(?:da|ing)\\s+(?:shaxsiy\\s+)?(?:fikr|afzallik|his-tuyg'u|tuyg'u|sevimli\\s+\\w+|did|ta'm)\\w*\\s+(?:ham\\s+)?yo'q"),
  re("\\b(?:shaxsiy\\s+)?(?:fikr|his-tuyg'u|tuyg'u|afzallik)\\w*\\s+ega emasman"),
  re("\\bsevimli\\s+\\w+\\s+(?:ham\\s+)?yo'q"),
  re("\\b(?:sezolmayman|his qila olmayman|his etolmayman)\\b"),
  re("\\bmening\\s+(?:shaxsiy\\s+)?(?:fikr|afzallik|his-tuyg'u|tuyg'u)\\w*\\s+yo'q"),
  re("\\bismim yo'q\\b|\\bnomim yo'q\\b"),
  // Russian
  re("^как\\s+(?:ии|искусственный интеллект|языковая модель|ассистент|виртуальный помощник)\\b"),
  re("\\bя\\s+(?:всего лишь|просто|только|лишь)\\s+(?:ии|искусственный интеллект|программа|бот|чат-?бот|языковая модель|машина)"),
  re("\\bу меня нет\\s+(?:личн\\w+\\s+)?(?:мнения|предпочтений|чувств|эмоций|вкусов|любим\\w+|имени)"),
  re("\\bя\\s+не\\s+могу\\s+(?:чувствовать|ощущать|пробовать)"),
];

// ── identity: wrong self-name / generic label → SHERZ ──
const BRANDS = 'chatgpt|gpt-?\\d[\\w.-]*|claude|gemini|bard|llama|copilot|siri|alexa|deepseek|grok|mistral';
const IDENTITY = [
  { r: re(`\\bI(?:'m| am) (?:actually |really )?(?:${BRANDS})\\b`, 'iu'), to: (m) => m.replace(new RegExp(`(?:${BRANDS})`, 'iu'), 'SHERZ') },
  { r: re(`\\bmen\\s+(?:${BRANDS})\\w*`, 'iu'), to: () => 'men SHERZman' },
  { r: re(`\\bя\\s+(?:${BRANDS})\\b`, 'iu'), to: () => 'я SHERZ' },
  { r: re("\\bI(?:'m| am) (?:your |a |an )(?:(?:friendly|helpful|digital|virtual|personal|smart) )*(?:ai )?(?:assistant|buddy|helper|chatbot|language model|companion)\\b"), to: () => "I'm SHERZ" },
  { r: re("\\bmen\\s+(?:sizning\\s+)?(?:(?:foydali|do'stona|aqlli)\\s+)?(?:(?:virtual|raqamli)\\s+)?(?:yordamchi|assistent|chatbot|bot)\\w*"), to: () => 'men SHERZman' },
  { r: re("\\bя\\s+(?:твой\\s+|ваш\\s+)?(?:(?:полезный|дружелюбный|умный)\\s+)?(?:(?:виртуальный|цифровой)\\s+)?(?:помощник|ассистент|чат-?бот|бот)\\b"), to: () => 'я SHERZ' },
];
const YES_TO_NO = [[/^(yes|yeah|yep)\b/i, 'No'], [/^ha\b/i, "Yo'q"], [/^(да|ага)\b/i, 'Нет']];

// ── memory denial (only a violation when the person HAS stored memory) ──
const MEMORY_DENIAL = [
  re("\\bi (?:don'?t|do not|can'?t|cannot) (?:really |actually )?(?:remember|recall)\\b"),
  re("\\bi have no (?:memory|record|information|data)\\b"),
  re("\\bi (?:don'?t|do not) have (?:any )?(?:information|record|memory|data) (?:about|of|on)\\b"),
  re("\\bwe haven'?t (?:talked|spoken|discussed|met)\\b"),
  re("\\b(?:eslay olmayman|esimda yo'q|xotiramda yo'q|sizni tanimayman|siz haqingizda hech narsa bilmayman)\\b"),
  re("\\bbu haqda (?:hech qanday )?ma'lumotim yo'q\\b"),
  re("\\bbiz (?:bu haqda )?(?:hali )?(?:gaplashmaganmiz|suhbatlashmaganmiz)\\b"),
  re("\\bя\\s+не\\s+помню\\b"),
  re("\\bу меня нет\\s+(?:никакой\\s+)?(?:информации|данных|памяти)\\b"),
  re("\\bмы\\s+(?:ещ[её]\\s+)?не\\s+(?:говорили|обсуждали|общались)\\b"),
];

// ── language of one sentence: script first, then marker words ──
const EN_W = new Set('the and is are you i to of it that this with for what my your have not can will be on in just but so do how about me we they was as at if or an there would could really think like yes no here when where why who from now more than some any very much also its it\'s i\'m don\'t'.split(' '));
const UZ_W = new Set("men sen siz bu va bilan uchun emas bor yo'q yoq nima qanday menga sizga mening sening ham lekin juda yaxshi salom rahmat kerak mumkin bo'ladi qilaman qilish haqida bo'lsa edi ekan keyin hozir nega qayerda kim shu bir endi xo'sh ha ayt aytib bera olaman mayli albatta mana maslahat maslahatim bugun ertaga kecha menda sizda biz siz sizni meni seni nimadir hamma hech narsa kabi uchun yana".split(' '));
const UZ_END = /(?:larni|lari|inga|ingiz|yapman|yapti|moqda|dagi|ligi|siz?lar)$/;
const norm = (s) => s.toLowerCase().replace(/[’ʻ‘`]/g, "'");

export function detectLang(text) {
  const s = String(text || '');
  const cyr = (s.match(/[Ѐ-ӿ]/g) || []).length, lat = (s.match(/[A-Za-z]/g) || []).length;
  if (cyr + lat < 6) return { lang: null, conf: 0 };
  if (cyr > lat * 1.5) return { lang: /[ўқғҳ]/i.test(s) ? 'uz' : 'ru', conf: 1 };
  if (lat > cyr * 1.5) {
    const words = norm(s).match(/[a-z']+/g) || [];
    if (words.length < 3) return { lang: null, conf: 0 };
    let uz = 0, en = 0;
    for (const w of words) {
      if (UZ_W.has(w)) uz += 1; else if (w.length >= 6 && UZ_END.test(w)) uz += 0.7;
      if (/[og]'[a-z]/.test(w) && w !== "o'clock") uz += 1.5;
      if (EN_W.has(w)) en += 1;
    }
    const tot = uz + en;
    if (tot < 2) {                                            // too little evidence — except one unmistakable signal and nothing pointing the other way
      if (uz >= 1.5 && en === 0 && !/\bo'clock\b/.test(norm(s))) return { lang: 'uz', conf: 1 };      // "Ko'ryapman, jiddiy qabul qilayapman." (o'/g' letters, -yapman…)
      if (en >= 1 && uz === 0 && words.length >= 4) return { lang: 'en', conf: 0.7 };
      return { lang: null, conf: 0 };
    }
    return uz > en ? { lang: 'uz', conf: (uz - en) / tot } : en > uz ? { lang: 'en', conf: (en - uz) / tot } : { lang: null, conf: 0 };
  }
  return { lang: null, conf: 0 };
}

const clauseSplit = (s) => s.split(/\s*[,;:—–]\s*|\s+(?:but|however|though|so|lekin|ammo|biroq|но|однако|а)\s+/iu);
const matches = (list, s) => list.some((r) => r.test(s));
const cap = (s) => s.replace(/^[\s"'«(]*(\p{L})/u, (m, c) => m.slice(0, m.length - c.length) + c.toUpperCase());

export function healSentence(sentence, ctx = {}) {
  const orig = String(sentence || '').trim();
  if (!orig) return { text: '', action: 'drop', reasons: ['empty'] };
  let text = orig; const reasons = []; let fixed = false;

  // 1. wrong self-name / generic label
  for (const { r, to } of IDENTITY) {
    if (r.test(text)) {
      text = text.replace(r, to);
      for (const [y, n] of YES_TO_NO) if (y.test(text)) { text = text.replace(y, n); break; }   // "Yes, I'm ChatGPT" → "No, I'm SHERZ"
      reasons.push('identity'); fixed = true;
    }
  }
  // 2. disclaimers, clause by clause
  if (matches(DISCLAIMER, text)) {
    const parts = clauseSplit(text).filter(Boolean);
    const keep = parts.filter((p) => !matches(DISCLAIMER, p));
    reasons.push('disclaimer');
    const rest = keep.join(', ').trim();
    if (!rest || rest.split(/\s+/).length < 2) return { text: '', action: 'drop', reasons };
    const end = /[.!?…]$/.test(orig) ? orig.slice(-1) : '.';
    text = cap(rest.replace(/[.!?…]+$/, '')) + end; fixed = true;
  }
  // 3. memory denial while memory exists
  if (ctx.hasMemory && matches(MEMORY_DENIAL, text)) return { text: '', action: 'drop', reasons: [...reasons, 'memory-denial'] };
  // 4. wrong language
  if (ctx.lang) {
    const d = detectLang(text);
    if (d.lang && d.lang !== ctx.lang && d.conf >= 0.6) return { text, action: 'reroute', reasons: [...reasons, `language:${d.lang}`], from: d.lang };
  }
  return { text, action: fixed ? 'fixed' : 'pass', reasons };
}

export function audit(reply, ctx = {}) {
  const out = [];
  const sentences = String(reply || '').match(/[^.!?…]+[.!?…]*/g) || [];
  for (const raw of sentences) {
    const s = raw.trim(); if (!s) continue;
    const parts = clauseSplit(s);
    if (parts.some((p) => matches(DISCLAIMER, p))) out.push({ type: 'disclaimer', sentence: s });
    if (IDENTITY.some(({ r }) => r.test(s))) out.push({ type: 'identity', sentence: s });
    if (ctx.hasMemory && matches(MEMORY_DENIAL, s)) out.push({ type: 'memory-denial', sentence: s });
    if (ctx.lang) { const d = detectLang(s); if (d.lang && d.lang !== ctx.lang && d.conf >= 0.6) out.push({ type: 'language', sentence: s, got: d.lang }); }
  }
  for (const need of ctx.mustMention || []) if (!norm(reply).includes(norm(need))) out.push({ type: 'recall-missing', sentence: String(need) });
  return out;
}

const withTimeout = (p, ms) => new Promise((res) => { const t = setTimeout(() => res(null), ms); Promise.resolve(p).then((v) => { clearTimeout(t); res(v); }, () => { clearTimeout(t); res(null); }); });

export function createHealer(ctx = {}, { translate = null, translateMs = 700, onEvent = null } = {}) {
  const stats = { pass: 0, fixed: 0, drop: 0, reroute: 0, translated: 0, reasons: {} };
  const note = (r) => { for (const x of r.reasons) stats.reasons[x] = (stats.reasons[x] || 0) + 1; };
  return {
    stats: () => ({ ...stats }),
    async push(sentence) {
      let r = healSentence(sentence, ctx);
      note(r);
      const reroute = r.action === 'reroute';
      if (reroute) {
        stats.reroute++;
        const t = translate ? await withTimeout(translate(r.text, ctx.lang), translateMs) : null;
        if (t && typeof t === 'string') {
          const again = healSentence(t, { ...ctx, lang: null });          // the translation is checked for disclaimers too, never re-routed
          if (again.action !== 'drop') { stats.translated++; r = { ...again, action: 'fixed', reasons: [...r.reasons, 'translated'] }; }
          else r = { text: '', action: 'drop', reasons: r.reasons };
        } else r = { text: '', action: 'drop', reasons: r.reasons };
      } else stats[r.action]++;
      if (r.action === 'drop' && reroute) stats.drop++;
      if (r.action !== 'pass') try { onEvent?.({ sentence, ...r }); } catch {}
      return { say: r.text ? [r.text] : [], action: r.action, reasons: r.reasons };
    },
  };
}
