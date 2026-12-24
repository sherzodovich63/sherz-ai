// lib/openaiCompat.js - one shared compatibility layer for OpenAI "reasoning" chat models (GPT-6, GPT-5, o-series).
//
// WHY: these models reject parameters SHERZ has always sent (max_tokens, temperature other than 1), count their hidden
// thinking against the token cap (so a small cap can come back EMPTY), and refuse function tools unless reasoning is off.
// Instead of editing ~30 call sites, this wraps chat.completions.create ONCE (prototype level), so every OpenAI client in
// the process is covered.
//
// RETIRED MODELS: OpenAI shuts down gpt-4.1, gpt-4.1-mini, gpt-4o and gpt-4o-mini on 2027-01-14. A call (or an env variable) that still names one
// of them runs on gpt-6-luna. SHERZ_RETIRED_MODELS=keep sends the old name again (only useful until that date).
//
// What it does for reasoning-family models only:
//   - max_tokens -> max_completion_tokens (+800 headroom for hidden thinking); small helper calls get reasoning_effort "low"
//     (gpt-6-luna: "none" whenever the caller did not choose, because its own default is "medium", which is slow for a yes/no helper)
//   - temperature (other than 1), top_p, penalties, logprobs are removed
//   - function tools: reasoning_effort "none"; if the model refuses "none" (e.g. gpt-6.1-sol) the turn runs on SHERZ_TOOL_MODEL
//   - empty answer because thinking used the whole cap (finish_reason "length", no text): one automatic retry with a bigger cap
// For ALL models: if the API answers 400 "Unsupported parameter/value 'x'", that parameter is dropped and the call retried
// (max 3 times); the model remembers it, so later calls skip the failed attempt.
//
// Env: SHERZ_OPENAI_COMPAT=0 switches the layer off. SHERZ_TOOL_MODEL (default gpt-6-luna). SHERZ_OPENAI_DEBUG=1 logs every call.
import OpenAI from 'openai';

const REASONING_RE = /^(gpt-6|gpt-5(?!-chat)|o\d)/i;
const ALWAYS_DROP = ['top_p', 'presence_penalty', 'frequency_penalty', 'logprobs', 'top_logprobs', 'logit_bias'];
const HEADROOM = 800;
const learned = new Map();   // model -> { drop:Set<string>, noNone:boolean }
const told = new Set();

const RETIRED_RE = /^gpt-4(\.1|o)(-mini)?(-\d{4}-\d{2}-\d{2})?$/i;
export const REPLACEMENT_MODEL = 'gpt-6-luna';
/** the model to really call: a retired name becomes gpt-6-luna */
export function currentModel(model) {
  const m = String(model || '');
  if (!RETIRED_RE.test(m) || process.env.SHERZ_RETIRED_MODELS === 'keep') return m;
  tell('retired:' + m, `${m} is shut down by OpenAI on 2027-01-14 - using ${REPLACEMENT_MODEL} instead. Update the setting that names it.`);
  return REPLACEMENT_MODEL;
}
/** the least thinking this reasoning model accepts */
export const liteEffort = (model) => (/^gpt-6-luna/i.test(String(model || '')) ? 'none' : 'low');

const toolModel = () => currentModel(process.env.SHERZ_TOOL_MODEL || REPLACEMENT_MODEL);
const hasTools = (b) => Array.isArray(b.tools) && b.tools.length > 0;
const tell = (key, text) => { if (told.has(key)) return; told.add(key); console.warn('[openai-compat] ' + text); };
const stateOf = (model) => { let s = learned.get(model); if (!s) { s = { drop: new Set(), noNone: false }; learned.set(model, s); } return s; };

export const isReasoningModel = (model) => REASONING_RE.test(String(model || ''));
export function resetLearned() { learned.clear(); told.clear(); }

export function prepareBody(src, depth = 0) {
  const b = { ...src };
  if (b.model) b.model = currentModel(b.model);
  const model = String(b.model || '');
  const L = learned.get(model);
  if (L) for (const k of L.drop) delete b[k];

  // this model already proved it cannot do tools in Chat Completions -> go straight to the tool model
  if (hasTools(b) && L && L.noNone && depth === 0 && toolModel() !== model) {
    b.model = toolModel();
    delete b.reasoning_effort;
    return prepareBody(b, 1);
  }
  if (!isReasoningModel(model)) return b;

  const cap = b.max_tokens !== undefined ? Number(b.max_tokens) : null;
  if (b.max_tokens !== undefined) {
    if (b.max_completion_tokens === undefined && Number.isFinite(cap) && cap > 0) b.max_completion_tokens = cap + HEADROOM;
    delete b.max_tokens;
  }
  if (b.temperature !== undefined && b.temperature !== 1) delete b.temperature;
  for (const k of ALWAYS_DROP) delete b[k];

  if (hasTools(b)) { if (b.reasoning_effort === undefined) b.reasoning_effort = 'none'; }
  else if (b.reasoning_effort === undefined && (liteEffort(model) === 'none' || (cap !== null && cap <= HEADROOM))) b.reasoning_effort = liteEffort(model);
  return b;
}

function heal(err, b) {
  if (!err || err.status !== 400) return null;
  const msg = String(err?.error?.message || err?.message || '');
  const model = String(b.model || '');
  const L = stateOf(model);
  const tools = hasTools(b);

  // function tools vs. reasoning
  if (b.reasoning_effort === 'none' && /reasoning_effort/i.test(msg)) {
    L.noNone = true;
    const nb = { ...b }; delete nb.reasoning_effort;
    if (tools) {
      if (toolModel() === model) return null;
      nb.model = toolModel();
      tell('swap:' + model, `${model} cannot use function tools in Chat Completions - tool turns now run on ${nb.model} (set SHERZ_TOOL_MODEL to change).`);
    }
    return nb;
  }
  if (tools && b.reasoning_effort === undefined && /function tools/i.test(msg) && /reasoning_effort/i.test(msg)) {
    return { ...b, reasoning_effort: 'none' };
  }

  // generic: the API names the parameter it refuses
  const m = msg.match(/unsupported (?:parameter|value):?\s*'([a-z_]+)'/i) || msg.match(/'([a-z_]+)' (?:is not supported|does not support|is unsupported)/i);
  if (m) {
    const p = m[1];
    if (p === 'max_tokens' && b.max_tokens !== undefined) {
      const nb = { ...b }; nb.max_completion_tokens = Number(nb.max_tokens) + (isReasoningModel(model) ? HEADROOM : 0); delete nb.max_tokens; return nb;
    }
    if (p === 'max_completion_tokens' && b.max_completion_tokens !== undefined) {
      const nb = { ...b }; nb.max_tokens = nb.max_completion_tokens; delete nb.max_completion_tokens; return nb;
    }
    if (p !== 'model' && p !== 'messages' && p in b) {
      const nb = { ...b }; delete nb[p];
      if (p !== 'reasoning_effort') { L.drop.add(p); tell(`drop:${model}:${p}`, `${model} does not accept "${p}" - removed for this model from now on.`); }
      return nb;
    }
  }
  return null;
}

let installed = false;
export function installOpenAICompat() {
  if (installed || process.env.SHERZ_OPENAI_COMPAT === '0') return false;
  const proto = Object.getPrototypeOf(new OpenAI({ apiKey: 'compat-probe' }).chat.completions);
  const orig = proto.create;
  if (typeof orig !== 'function' || orig.__sherzCompat) return false;

  const wrapped = async function create(body, options) {
    if (!body || typeof body !== 'object') return orig.call(this, body, options);
    let cur = prepareBody(body);
    let healed = 0, bigRetry = false;
    for (;;) {
      if (process.env.SHERZ_OPENAI_DEBUG === '1') console.log('[openai-compat]', cur.model, Object.keys(cur).filter((k) => k !== 'messages').join(','));
      let res;
      try { res = await orig.call(this, cur, options); }
      catch (err) {
        const nb = healed < 3 ? heal(err, cur) : null;
        if (!nb) throw err;
        healed++; cur = nb; continue;
      }
      if (!cur.stream && isReasoningModel(cur.model) && !bigRetry) {
        const c = res?.choices?.[0];
        if (c && c.finish_reason === 'length' && !String(c.message?.content || '').trim() && !c.message?.tool_calls?.length) {
          const cap = Number(cur.max_completion_tokens) || 0;
          const bigger = Math.min(16000, Math.max(cap * 3, 2000));
          if (bigger > cap) { bigRetry = true; cur = { ...cur, max_completion_tokens: bigger }; tell('empty:' + cur.model, `${cur.model} used its whole token cap on thinking - retried once with a bigger cap.`); continue; }
        }
      }
      return res;
    }
  };
  wrapped.__sherzCompat = true;
  proto.create = wrapped;
  installed = true;
  return true;
}

installOpenAICompat();
