// brain/turnClosure.js — decides whether a finished reply may hand the turn back with a question. Runs on the model's OUTPUT, never adds prompt text.
//
//   reply text ─► splitClosing() ─► signals() ─► decide() ─► keep | drop the closing question
//
// SHERZ_TURN_CLOSURE = shadow (default: decide and log, change nothing) | on (apply the decision) | off
// Only the companion chat uses it. Work Spaces, Projects and Expert Mode are never touched: a clarifying question there is part of the job.
// The policy is conservative on purpose: losing a question SHERZ needed is worse than leaving one it did not.

export const closureMode = (env = process.env) => { const v = String(env.SHERZ_TURN_CLOSURE || 'shadow').toLowerCase(); return ['on', 'off'].includes(v) ? v : 'shadow'; };

const TAIL = '["\'”’»)\\]\\s\\p{Extended_Pictographic}\\uFE0F]*';
const ENDS_Q = new RegExp('[?？]' + TAIL + '$', 'u');
export const endsWithQuestion = (t) => ENDS_Q.test(String(t || '').trimEnd());

/** end positions of the sentences in t (a sentence end = . ! ? … or a line break, followed by space or the end) */
function boundaries(t) {
  const out = []; const re = /(?:[.!?…？]+["'”’»)\]]*(?:\s*\p{Extended_Pictographic}\uFE0F?)*(?=\s|$)|\n+)/gu; let m;
  while ((m = re.exec(t))) out.push(m.index + m[0].length);
  return out;
}
/** { body, closing }: closing = the run of question sentences at the very end ('' when the reply does not end with one) */
export function splitClosing(text) {
  const t = String(text || '').trimEnd();
  if (!endsWithQuestion(t)) return { body: t, closing: '' };
  const b = boundaries(t).filter((i) => i < t.length);
  let cut = t.length;
  for (let k = b.length; k >= 0; k--) {
    const start = k === 0 ? 0 : b[k - 1]; const s = t.slice(start, cut).trim();
    if (!s) { cut = start; continue; }
    if (!endsWithQuestion(s)) break;
    cut = start;
  }
  return { body: t.slice(0, cut).trimEnd(), closing: t.slice(cut).trim() };
}

const fold = (s) => String(s || '').toLowerCase().replace(/[‘’ʻʼ`´]/g, "'");
// function words and time words: sharing one of these does not make a question specific
const STOP = new Set("men sen siz biz ular menga senga sizga meni seni mening sening uchun bilan haqida qanday nima nimani nimaga qaysi qachon nega yoki lekin juda ham bugun hozir ertaga kecha yaxshi kerak edi ekan bo'ldi bo'lyapti sherz sherzdan what which when where how about your you with that this have does today now good would like want really just kak что как какой какая когда почему меня тебя тебе мне для или очень сегодня сейчас хорошо есть было будет".split(' '));
const stems = (s) => new Set((fold(s).match(/[\p{L}']{4,}/gu) || []).filter((w) => !STOP.has(w)).map((w) => w.slice(0, 5)));   // 5 letters ≈ a stem: Uzbek and Russian carry meaning in the start of the word
const L = '(?<![\\p{L}])';
// asks for the next topic, the day's plans, or how to help: carries nothing from the person's message
const HANDOFF = new RegExp(L + "(?:nima (?:haqida|to'g'risida) (?:gaplash|suhbat|yoz)|nima(?:ni)? (?:qilish|qilmoqchi|qilasan|rejala)|reja(?:ng|lar|lashtir)|qanday yordam|nima yangilik|yana (?:nima|biror)|what (?:else|do you want to talk|would you like to|are you (?:up to|planning)|'?s on your mind|are your plans)|how can i help|anything else|any plans|чем (?:могу|тебе) помочь|о чем (?:поговорим|хочешь)|о чём (?:поговорим|хочешь)|что (?:ещё|еще|планируешь|нового)|какие планы)", 'iu');
const WRAP_UP = new RegExp('^\\s*(?:' + "rahmat|katta rahmat|tushunarli|tushundim|xo'p|mayli|bo'ldi|ok|okay|okey|thanks|thank you|got it|makes sense|спасибо|понятно|ясно|ладно|хорошо" + ')(?![\\p{L}])', 'iu');
const REQUEST = new RegExp(L + "(?:yordam ber|maslahat|tavsiya|tanla|yozib ber|tuzib ber|tayyorla|hisobla|tarjima|eslat|help me|recommend|suggest|choose|write|make me|create|plan (?:my|a)|calculate|translate|remind|помоги|посоветуй|выбрать|напиши|составь|подскажи|рассчитай|переведи|напомни)", 'iu');

export function signals({ userText = '', messages = [], text = '' } = {}) {
  const { body, closing } = splitClosing(text);
  const replies = (messages || []).filter((m) => m && m.role === 'assistant' && typeof m.content === 'string').slice(-3);
  const u = stems(userText), c = stems(closing);
  return {
    asks: !!closing, bodyChars: body.length, closingChars: closing.length,
    streak: replies.filter((m) => endsWithQuestion(m.content)).length,     // how many of the last 3 replies already ended by asking
    handoff: HANDOFF.test(fold(closing)), wrapUp: WRAP_UP.test(fold(userText)), request: REQUEST.test(fold(userText)),
    specific: [...c].some((w) => u.has(w)),                                // the question is about something the person just said
  };
}

export const WEIGHTS = { handoff: 2, wrapUp: 2, streak: 1, specific: -2, request: -3 };
export const DROP_AT = 2;
/** { act: 'keep' | 'drop', score, why }. Swap this function for a trained classifier later: same input, same output. */
export function decide(s) {
  if (!s.asks) return { act: 'keep', score: 0, why: 'no_question' };
  if (s.bodyChars < 12) return { act: 'keep', score: 0, why: 'question_is_the_reply' };
  const score = (s.handoff ? WEIGHTS.handoff : 0) + (s.wrapUp ? WEIGHTS.wrapUp : 0) + Math.min(2, s.streak) * WEIGHTS.streak + (s.specific ? WEIGHTS.specific : 0) + (s.request ? WEIGHTS.request : 0);
  return score >= DROP_AT ? { act: 'drop', score, why: s.handoff ? 'handoff' : s.wrapUp ? 'wrap_up' : 'habit' } : { act: 'keep', score, why: s.request ? 'request' : s.specific ? 'specific' : 'weak_evidence' };
}

export function closeTurn({ userText, messages, text, mode = closureMode(), log = console.log }) {
  if (mode === 'off') return text;
  try {
    const s = signals({ userText, messages, text }), d = decide(s);
    log('[closure] ' + JSON.stringify({ mode, ...d, ...s }));               // numbers and flags only: never the person's words
    return mode === 'on' && d.act === 'drop' ? splitClosing(text).body : text;
  } catch (e) { log('[closure] skipped: ' + (e?.message || e)); return text; }
}

/**
 * Streaming: with mode "on" a closing question must not be shown (or spoken) and then taken back, so a question sentence is held until more text follows.
 * The first sentence streams word by word as before; later ones are released when they are complete. In every other mode tokens pass straight through.
 */
export function holdClosing(onToken, mode = closureMode()) {
  if (mode !== 'on') return { push: onToken, end() {} };
  let all = '', sent = 0;
  const emit = (to) => { if (to > sent) { const d = all.slice(sent, to); sent = to; onToken(d); } };
  return {
    push(delta) {
      all += delta;
      const b = boundaries(all).filter((i) => i < all.length);            // sentences that already have something after them
      if (!b.length) { if (!/[?？]/.test(all)) emit(all.length); return; }
      let safe = 0, prev = 0;
      for (const i of b) { if (!endsWithQuestion(all.slice(prev, i))) safe = i; if (all.slice(prev, i).trim()) prev = i; }
      emit(safe);
    },
    /** @param {string} final the reply after closeTurn(): whatever of it was not shown yet goes out now */
    end(final) { const f = String(final || ''); if (f.length > sent && f.startsWith(all.slice(0, sent))) { const d = f.slice(sent); sent = f.length; onToken(d); } },
  };
}
