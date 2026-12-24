// brain/depthRouter.js - decides HOW HARD SHERZ thinks about each message. Adds NO extra model call, so no extra delay.
//
// levels:  fast   = bare greetings/acks (existing fast path)
//          normal = everyday chat: main model, low reasoning effort (quick start)
//          work   = Project / Work Space turns: work model, medium effort (high if the message looks hard)
//          deep   = hard messages (math, code, multi-step analysis, "think carefully", long + analytical):
//                   SHERZ_DEEP_MODEL (if set) at high effort, bigger answer budget, longer timeout
// Works the same in English, Uzbek and Russian. Voice turns never go deep (speed) unless SHERZ_VOICE_DEEP=1.
//
// Env (all optional):  SHERZ_DEPTH_ROUTING=0 (off: old behaviour) | SHERZ_DEEP_MODEL | SHERZ_DEEP_EFFORT (low|medium|high|xhigh, default high)
//   SHERZ_NORMAL_EFFORT (default low) | SHERZ_WORK_EFFORT (default medium) | SHERZ_DEEP_MAX_TOKENS (default 16000)
//   SHERZ_DEEP_PER_HOUR (default 60 deep turns per person per hour; above that the turn runs as normal) | SHERZ_VOICE_DEEP=1
import { isReasoningModel, liteEffort } from '../lib/openaiCompat.js';

const EFFORTS = new Set(['low', 'medium', 'high', 'xhigh']);   // the API rejects "none" and "max" for these models
const pickEffort = (v, d) => { const x = String(v || '').trim().toLowerCase(); return EFFORTS.has(x) ? x : d; };

const L = (s) => `(?<![\\p{L}\\p{N}])(?:${s})`;          // starts a word (prefix match)
const W = (s) => `${L(s)}(?![\\p{L}\\p{N}])`;             // whole word
const APOS = "['\u2019\u2018`\u02bb\u02bc]";
const CUE_RES = [
  new RegExp(W('why|explain|compare|difference|differences|analy[sz]e|analysis|evaluate|strategy|prove|proof|derive|optimi[sz]e|architecture|trade-?offs?|debug|refactor|algorithm|calculate|solve|equation|integral|derivative|probability|plan|pros and cons|step[- ]by[- ]step|root cause'), 'giu'),
  new RegExp(W('nega|reja|farqi|isbotla|hosila'), 'giu'),
  new RegExp(L('nima uchun|qanday qilib|tushuntir|solishtir|tahlil|strategiya|qadamma|hisobla|yech(?:ib|im|ish|ing)|optimalla|loyihala|algoritm|tenglama|integral'), 'giu'),
  new RegExp(W('почему|реши|решить|решите|план|интеграл|производная'), 'giu'),
  new RegExp(L('объясн|сравн|разниц|проанализ|анализ|стратеги|пошагов|докаж|вычисл|оптимиз|спроектир|уравнен|алгоритм|вероятност'), 'giu'),
];
const FORCE = new RegExp(`think (?:carefully|deeply|hard|this through|it through)|take your time|reason (?:it )?(?:out|through)|chuqur (?:o${APOS}?ylab|fikrla)|yaxshilab o${APOS}?yla|подумай (?:хорошенько|глубоко|внимательно)|рассуждай`, 'iu');
const CODE = /```|(?:^|\n)\s*(?:def |class |function |import |#include|SELECT |CREATE TABLE|const |let |var )|=>\s*[{(]|console\.log/iu;
const MATH = /\d\s*[-+*/^=\u00d7\u00f7]\s*\d|sqrt|[\u2211\u222b\u221a]/iu;

function countCues(text) {
  const seen = new Set();
  for (const re of CUE_RES) for (const m of text.matchAll(re)) seen.add(m[0].toLowerCase());
  return seen.size;
}
export function scoreText(text) {
  let score = 0; const reasons = [];
  if (FORCE.test(text)) { score += 3; reasons.push('asked-to-think'); }
  if (CODE.test(text)) { score += 2; reasons.push('code'); }
  if (MATH.test(text)) { score += 1; reasons.push('math'); }
  const cues = countCues(text);
  if (cues >= 2) { score += 2; reasons.push('cues:' + cues); } else if (cues === 1) { score += 1; reasons.push('cue'); }
  if (text.length > 400) { score += 1; reasons.push('long'); }
  if ((text.match(/\?/g) || []).length >= 3) { score += 1; reasons.push('multi-question'); }
  return { score, reasons };
}

const hits = new Map();   // userId -> timestamps of deep turns in the last hour
export function resetDepthCounters() { hits.clear(); }
function allowDeep(userId, peek) {
  const limit = Number(process.env.SHERZ_DEEP_PER_HOUR) || 60;
  const key = String(userId || 'anon'), now = Date.now();
  const arr = (hits.get(key) || []).filter((t) => now - t < 3600000);
  const ok = arr.length < limit;
  if (ok && !peek) arr.push(now);
  hits.set(key, arr);
  return ok;
}

export function pickDepth(o = {}) {
  const { userId, userText = '', workMode = null, voice = false, isTrivialGreeting = false, expertMode = false, peek = false } = o;
  const base = o.baseModel || process.env.SHERZ_BRAIN_MODEL || 'gpt-6-luna';
  if (process.env.SHERZ_DEPTH_ROUTING === '0') return { level: 'normal', model: base, extra: {}, timeoutMs: 18000, score: 0, reasons: ['routing-off'] };

  const text = String(userText || '').trim();
  const { score, reasons } = scoreText(text);
  let level = 'normal';
  if (isTrivialGreeting) level = 'fast';
  else if (workMode) level = 'work';
  else if (expertMode) level = 'normal';
  else if (score >= 2 && (!voice || process.env.SHERZ_VOICE_DEEP === '1')) level = 'deep';

  let model = base;
  if (level === 'deep') {
    model = process.env.SHERZ_DEEP_MODEL || base;
    if (model === base && !isReasoningModel(model)) { level = 'normal'; }                     // nothing stronger to switch to
    else if (!allowDeep(userId, peek)) { level = 'normal'; model = base; reasons.push('hourly-cap'); }
  }

  const reasoning = isReasoningModel(model);
  let extra = {}, timeoutMs = 18000;
  if (level === 'deep') {
    timeoutMs = 80000;
    if (reasoning) extra = { reasoning_effort: pickEffort(process.env.SHERZ_DEEP_EFFORT, 'high'), max_completion_tokens: Number(process.env.SHERZ_DEEP_MAX_TOKENS) || 16000 };
  } else if (level === 'work') {
    if (reasoning) extra = { reasoning_effort: score >= 2 ? 'high' : pickEffort(process.env.SHERZ_WORK_EFFORT, 'medium') };
  } else if (reasoning) {
    extra = { reasoning_effort: level === 'fast' ? liteEffort(model) : pickEffort(process.env.SHERZ_NORMAL_EFFORT, 'low') };
  }
  if (!peek) console.log(`[depth] level=${level} model=${model}${extra.reasoning_effort ? ' effort=' + extra.reasoning_effort : ''} score=${score}${reasons.length ? ' (' + reasons.join(',') + ')' : ''}`);
  return { level, model, extra, timeoutMs, score, reasons };
}
