// lib/companionGrowth.js — SHERZ Companion: living personality & progressive growth (Companion chat ONLY; Work Spaces / Projects never use it).
//
// Three pieces of per-user state, kept in ONE row (CompanionProfile) and fully visible / editable in the Brain panel:
//   growth           { stage, turns, daysCount, factsCount, milestones[] }      — how far the bond has come (curious → learning → mature)
//   balance          { observed{formality,energy,humor,directness}, recent{stress,hesitancy,rush}, axes{}, rules[] }
//                      observed = what the person's style looks like (slow moving average);  recent = short-lived mood signals (ignored after 6 h, never shown as a "trait");
//                      axes = explicit overrides ("don't be so formal");  rules = the person's own words ("remember how I like this done")
//   taught           [{ id, title, trigger, steps[], kind, at }]                — habits / preferences / workflows the person taught
//
// The prompt layer (buildCompanionBlock) turns that state into ONE short block: stage → maturity & initiative,
// personality balance → ~70 % adapt to the person / ~30 % complementary, taught → what to apply. It never overrides honesty, safety or approval rules.
// Everything fails quietly: no table / no store / any error → the block is '' and chat behaves exactly as before.

export const STAGES = ['curious', 'learning', 'mature'];
export const STAGE_LABEL = { curious: 'Curious', learning: 'Learning you', mature: 'In sync' };
export const STAGE_AT = { learning: 80, mature: 500 };           // points; the stage never goes backwards (growth is not lost when memories are deleted)
export const MAX_TAUGHT = 30, MAX_RULES = 12, MAX_STEPS = 8;
const SIX_HOURS = 6 * 3600 * 1000;

const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
export const oneLine = (s, n = 200) => String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
const rid = (p) => p + '_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

export const blankProfile = (userId) => ({
  userId,
  growth: { stage: 'curious', turns: 0, daysCount: 0, lastDay: '', factsCount: 0, factsAtTurn: 0, firstAt: null, milestones: [] },
  balance: { n: 0, observed: { formality: 0.5, energy: 0.5, humor: 0.4, directness: 0.5 }, recent: { stress: 0, hesitancy: 0, rush: 0, at: 0 }, axes: {}, rules: [] },
  taught: [],
});

export function normalizeProfile(raw, userId) {
  const b = blankProfile(userId), r = raw || {};
  const g = { ...b.growth, ...(r.growth || {}) }; if (!STAGES.includes(g.stage)) g.stage = 'curious'; if (!Array.isArray(g.milestones)) g.milestones = [];
  const bal = r.balance || {};
  const balance = { n: +bal.n || 0, observed: { ...b.balance.observed, ...(bal.observed || {}) }, recent: { ...b.balance.recent, ...(bal.recent || {}) }, axes: { ...(bal.axes || {}) }, rules: Array.isArray(bal.rules) ? bal.rules : [] };
  return { userId, growth: g, balance, taught: Array.isArray(r.taught) ? r.taught : [] };
}

/* ───────────── implicit shaping: how the person writes (cheap heuristics, no model call) ───────────── */
// word-boundary helper that also works for Cyrillic (\b does not): W("a|b") = whole word a or b
const W = (alts) => '(?<![\\p{L}\\p{N}])(?:' + alts + ')(?![\\p{L}\\p{N}])';
const R = (...parts) => new RegExp(parts.join('|'), 'iu');
const RX = {
  formal: R(W("please|kindly|would you|could you|dear|regards|good (?:morning|afternoon|evening)"), W("здравствуйте|пожалуйста|будьте добры|уважаем\\p{L}*|вы"), W("assalomu alaykum|iltimos|hurmatli|siz|sizga|sizni")),
  casual: R(W("yo|bro|lol|lmao|haha|hehe|wanna|gonna|nah|yep|ok+|okey|kk"), W("привет|хах|ахах|чё|че|ага|ладно"), W("salom|qalay|nma|nima gap|zo['’]?r|ha-?da|xo['’]?p|sen|senga")),
  humor: R("haha|hehe|lol|lmao|rofl|ахах|хаха|ржу|kkk|😂|🤣|😄|😆|😅|:\\)\\)+"),
  hedge: R(W("maybe|not sure|i guess|i don['’]?t know|idk|can['’]?t decide|what should i|unsure|not certain"), W("не знаю|может быть|наверное|не уверен|не уверена|сомневаюсь|не могу решить"), W("balki|bilmayman|bilmadim|ikkilanyapman|qaror qila olmayapman|aniq emas")),
  direct: R(W("just|straight|directly|quick|quickly|short|brief|asap|right now|to the point"), W("коротко|быстро|сразу|по делу|срочно"), W("tez|qisqa|darrov|to['’]?g['’]?ridan")),
  stress: R(W("stress|stressed|overwhelmed|anxious|panic|deadline|exhausted|burn(?:ed)? ?out|can['’]?t cope|worried|scared"), W("устал|устала|тревож\\p{L}*|паник\\p{L}*|выгор\\p{L}*|переживаю|боюсь"), W("charchadim|stress|qiynalyapman|xavotir\\p{L}*|vahima|bezovta")),
  rush: R(W("asap|urgent|hurry|quickly|no time"), W("срочно|быстрее|спешу|некогда"), W("tez|shoshilyapman|vaqt yo['’]?q")),
};
const emojiCount = (t) => (String(t).match(/\p{Extended_Pictographic}/gu) || []).length;
const NEG_EMOTION = /^(sad|angry|anger|fear|anxious|anxiety|stress(ed)?|tired|overwhelmed|worried|frustrated|upset|lonely)$/i;

export function analyzeStyle(text, emotion) {
  const t = oneLine(text, 1500); if (t.length < 2) return null;
  const words = t.split(/\s+/).length, len = t.length, ex = (t.match(/!/g) || []).length, q = (t.match(/\?/g) || []).length, em = emojiCount(t);
  const caps = (t.match(/\b[A-ZА-Я]{3,}\b/g) || []).length;
  const s = {};
  if (RX.formal.test(t) && !RX.casual.test(t)) s.formality = 0.85; else if (RX.casual.test(t) || em > 0 || (len < 40 && t === t.toLowerCase())) s.formality = 0.15;
  s.energy = clamp((len < 20 ? 0.3 : len < 80 ? 0.5 : 0.62) + ex * 0.1 + em * 0.08 + caps * 0.08);
  s.humor = RX.humor.test(t) ? 0.9 : 0.3;
  if (RX.hedge.test(t)) s.directness = 0.2; else if (RX.direct.test(t) || (words <= 6 && !q)) s.directness = 0.85;
  const recent = {
    stress: RX.stress.test(t) || NEG_EMOTION.test(String(emotion || '')) ? 0.9 : 0.1,
    hesitancy: RX.hedge.test(t) ? 0.9 : 0.1,
    rush: RX.rush.test(t) || (words <= 3 && (ex > 0 || q > 1)) ? 0.9 : 0.1,
  };
  return { s, recent };
}

export function applyStyle(profile, sample, now = Date.now()) {
  if (!sample) return profile;
  const b = profile.balance; b.n = (b.n || 0) + 1;
  const a = Math.max(0.1, 1 / (b.n + 1));                                  // fast at the start, slow once there is history
  for (const [k, v] of Object.entries(sample.s)) {
    if (b.axes && b.axes[k] != null) continue;                             // an explicit instruction beats observation
    b.observed[k] = clamp(b.observed[k] * (1 - a) + v * a);
  }
  const fresh = now - (b.recent.at || 0) < SIX_HOURS;                      // mood signals fade: a stressful hour never becomes a "trait"
  for (const [k, v] of Object.entries(sample.recent)) b.recent[k] = clamp((fresh ? b.recent[k] : 0) * 0.6 + v * 0.4);
  b.recent.at = now;
  return profile;
}

/* ───────────── explicit shaping: "don't be so formal", "be more direct", "remember how I like this done" ───────────── */
const AXIS_RULES = [
  { axis: 'formality', value: 0.12, text: 'Be less formal — casual, relaxed wording',
    rx: R("don['’]?t be (?:so|too) formal", W("be less formal|sound less formal|less formal|be casual|be more casual|stop being formal|loosen up"), "не будь таким формальн\\p{L}*", W("давай проще|без формальностей|общайся на ты"), W("rasmiy bo['’]?lma|oddiyroq gapir|norasmiy|sen deb gapir")),
    flip: R(W("be more formal|more professional|more official|formal please"), W("формальнее|официальнее|общайся на вы"), W("rasmiyroq|siz deb gapir")), flipValue: 0.9, flipText: 'Be more formal — polished, professional wording' },
  { axis: 'directness', value: 0.92, text: 'Be more direct — short, to the point, no padding',
    rx: R(W("be more direct|get to the point|straight to the point|less fluff|be brief|be concise|shorter answers|shorter replies"), W("короче|по делу|без воды|покороче"), W("qisqaroq|lo['’]?nda gapir|ko['’]?p gapirma|gapni cho['’]?zma")),
    flip: R(W("be gentle|be gentler|be softer|be more gentle|less blunt"), W("мягче"), W("yumshoqroq")), flipValue: 0.15, flipText: 'Be gentler — softer, more careful phrasing' },
  { axis: 'humor', value: 0.9, text: 'Use a bit more humor',
    rx: R(W("more humou?r|some humou?r|more jokes|be funnier|joke more|joke around"), W("шути чаще|шути больше|больше шуток"), W("ko['’]?proq hazil|hazillash")),
    flip: R(W("less humou?r|fewer jokes|less jokes|no jokes|don['’]?t joke|stop joking|be serious"), W("меньше шуток|не шути|серьёзнее"), W("kamroq hazil|hazil qilma|jiddiyroq")), flipValue: 0.05, flipText: 'Keep it serious — no jokes' },
];
const RULE_RX = R(W("from now on|remember (?:that|how|this|to)|always (?:call|use|reply|answer|speak|write|keep|be|start|end)|never (?:call|use|reply|answer|speak|write|be|say)|i prefer|i like it when|i don['’]?t like it when"), W("запомни|с этого момента|я предпочитаю|мне нравится,? когда|никогда не|всегда (?:называй|отвечай|пиши)"), W("eslab qol|bundan buyon|har doim|hech qachon"), "menga .{3,60} yoqadi");
const TEACH_RX = R(W("when i say|whenever i|every (?:morning|evening|night|day|week|time)|here['’]?s how|this is how i|let me (?:teach|show) you|i['’]?m teaching you|teach you|step (?:1|one)|if i ask"), W("когда я говорю|каждое утро|каждый вечер|каждый день|вот как я|научу тебя|давай я научу|шаг 1"), W("har kuni|har ertalab|har kech|har safar|shunday qilaman|o['’]?rgataman|senga o['’]?rgat"), "(?:^|\\n)\\s*1[.)]\\s", "(?:^|\\n)\\s*-\\s.+\\n\\s*-\\s", W("first") + "[\\s\\S]{3,120}" + W("then"), W("сначала") + "[\\s\\S]{3,120}" + W("потом|затем"), W("avval") + "[\\s\\S]{3,120}" + W("keyin"));

const QUESTION_RX = R('^' + W("how|what|why|when|where|can you explain|как|что|почему|когда|qanday|nima|nega"));
export function detectExplicit(text) {
  const t = oneLine(text, 400); if (t.length < 6) return null;
  if (QUESTION_RX.test(t) && /\?\s*$/.test(t)) return null;              // "how do I be more formal in an email?" is a question, not an instruction
  for (const a of AXIS_RULES) {
    if (a.rx.test(t)) return { kind: 'axis', axis: a.axis, value: a.value, text: a.text, quote: t.slice(0, 120) };
    if (a.flip && a.flip.test(t)) return { kind: 'axis', axis: a.axis, value: a.flipValue, text: a.flipText, quote: t.slice(0, 120) };
  }
  return null;
}
export const looksLikeTeaching = (text) => { const t = String(text || ''); return t.length >= 25 && TEACH_RX.test(t); };
export const looksLikeRule = (text) => { const t = oneLine(text, 400); return t.length >= 12 && RULE_RX.test(t); };

/* ───────────── taught behaviors ───────────── */
export const cleanTaught = (x) => {
  const steps = (Array.isArray(x.steps) ? x.steps : String(x.steps || '').split(/\n+/)).map((s) => oneLine(s, 160)).filter(Boolean).slice(0, MAX_STEPS);
  const title = oneLine(x.title, 60);
  if (!title) return null;
  return { title, trigger: oneLine(x.trigger, 120), steps, kind: ['habit', 'preference', 'workflow', 'device'].includes(x.kind) ? x.kind : 'workflow' };
};
export function heuristicTaught(text) {
  const t = String(text || '').replace(/\r/g, '');
  const parts = t.split(/\n+|;|\s*\b(?:then|and then|after that|потом|затем|keyin)\b\s*|\s*\d+[.)]\s+/i).map((s) => oneLine(s.replace(/^[-•*]\s*/, ''), 160)).filter((s) => s.length > 2);
  if (!parts.length) return null;
  const first = parts[0].replace(/^(here'?s how|this is how i|when i say|let me (teach|show) you|вот как я|har safar)\s*/i, '');
  return cleanTaught({ title: oneLine(first, 60) || oneLine(t, 60), trigger: '', steps: parts.length > 1 ? parts.slice(0, MAX_STEPS) : [], kind: 'workflow' });
}
const EXTRACT_SYSTEM = 'You read ONE message from a person teaching their personal companion something repeatable (a habit, a preference, a way they like something done, or a step-by-step routine for an app or device). Return JSON only: {"skip":boolean,"title":string(<=60),"trigger":string(<=120, when it applies; "" if none),"steps":string[](<=8, each <=160),"kind":"habit"|"preference"|"workflow"|"device"}. Use the person\'s own wording and language. NEVER invent steps. If the message is not teaching something repeatable, return {"skip":true}.';
export async function extractTaught(text, llm) {
  if (typeof llm === 'function') {
    try {
      const raw = await llm({ system: EXTRACT_SYSTEM, user: String(text).slice(0, 1500) });
      const j = JSON.parse(String(raw || '{}').replace(/^```json|```$/g, '').trim());
      if (j && j.skip) return null;
      const c = cleanTaught(j || {}); if (c) return c;
    } catch (e) { /* falls back below */ }
  }
  return heuristicTaught(text);
}

/* ───────────── growth ───────────── */
export const MILESTONES = {
  first_chat: 'First conversation', first_fact: 'Learned its first thing about you', facts_10: 'Knows 10 things about you', first_rule: 'You told it how you like things',
  first_taught: 'You taught it something', taught_5: 'Five things taught', days_3: 'Three days together', days_7: 'A week together', stage_learning: 'Started to learn your ways', stage_mature: 'In sync with you',
};
export const pointsOf = (p) => p.growth.turns + 3 * p.growth.factsCount + 12 * p.taught.length + 6 * p.balance.rules.length + 10 * p.growth.daysCount;
export function computeStage(p) {
  const pts = pointsOf(p), cur = STAGES.indexOf(p.growth.stage);
  const want = pts >= STAGE_AT.mature ? 2 : pts >= STAGE_AT.learning ? 1 : 0;
  return STAGES[Math.max(cur, want)];
}
export function updateGrowth(p, now = Date.now()) {
  const g = p.growth, have = new Set(g.milestones.map((m) => m.id)), add = (id) => { if (!have.has(id)) { g.milestones.push({ id, at: now }); have.add(id); } };
  if (g.turns >= 1) add('first_chat'); if (g.factsCount >= 1) add('first_fact'); if (g.factsCount >= 10) add('facts_10');
  if (p.balance.rules.length >= 1) add('first_rule'); if (p.taught.length >= 1) add('first_taught'); if (p.taught.length >= 5) add('taught_5');
  if (g.daysCount >= 3) add('days_3'); if (g.daysCount >= 7) add('days_7');
  g.stage = computeStage(p); if (g.stage !== 'curious') add('stage_learning'); if (g.stage === 'mature') add('stage_mature');
  g.milestones = g.milestones.slice(-30);
  return p;
}

/* ───────────── prompt layer ───────────── */
const lvl = (v, lo, hi) => (v >= hi ? 'high' : v <= lo ? 'low' : 'mid');
export function describeObserved(o) {
  const out = [];
  if (o.formality >= 0.65) out.push({ key: 'formality', label: 'Formal, polite' }); else if (o.formality <= 0.35) out.push({ key: 'formality', label: 'Casual, relaxed' });
  if (o.energy >= 0.65) out.push({ key: 'energy', label: 'Energetic' }); else if (o.energy <= 0.35) out.push({ key: 'energy', label: 'Calm, low-key' });
  if (o.humor >= 0.6) out.push({ key: 'humor', label: 'Enjoys humor' });
  if (o.directness >= 0.65) out.push({ key: 'directness', label: 'Direct, to the point' }); else if (o.directness <= 0.35) out.push({ key: 'directness', label: 'Prefers a softer approach' });
  return out;
}
export function complementsOf(p, now = Date.now()) {
  const o = { ...p.balance.observed }, ax = p.balance.axes || {}; for (const k of Object.keys(ax)) o[k] = ax[k];
  const r = p.balance.recent, live = now - (r.at || 0) < SIX_HOURS, out = [];
  if (live && r.stress > 0.55) out.push({ id: 'calm', text: 'They seem under pressure right now: bring calm warmth, slow the pace, and only add light humor if it fits.' });
  if (live && r.hesitancy > 0.55) out.push({ id: 'clarity', text: 'They seem unsure right now: give grounded, encouraging clarity — one clear recommendation with a short reason.' });
  if (live && r.rush > 0.55) out.push({ id: 'structure', text: 'They seem rushed or scattered right now: bring steady structure — short ordered steps, no robotic tone.' });
  if (p.balance.n >= 6) {
    if (o.formality > 0.7 && o.humor < 0.4) out.push({ id: 'light', text: 'They are quite serious by nature: add a little warmth and tasteful lightness without breaking their register.' });
    if (o.energy > 0.78) out.push({ id: 'steady', text: 'They are high-energy: keep your own steadier pace instead of matching every exclamation.' });
    if (o.energy < 0.3 && !(live && r.stress > 0.55)) out.push({ id: 'spark', text: 'They are low-key: bring a small spark of curiosity now and then, never pressure.' });
  }
  return out.slice(0, 3);
}
const STAGE_TEXT = {
  curious: 'Stage: EARLY / CURIOUS. You are new to this person. Be a bright, curious, relatable newcomer — warm, quick and a little playful, genuinely interested, never clumsy and never a know-it-all. Admit lightly what you have not learned yet and invite them to show you (once in a while, never as a routine closing question). Do not fake familiarity, shared history or inside jokes. Keep proactive suggestions modest.',
  learning: 'Stage: LEARNING / ADAPTING. You know this person somewhat. Use what you have learned naturally, notice patterns, and offer small suggestions grounded in remembered habits and taught behaviors. Confirm before assuming a habit; still ask when unsure.',
  mature: 'Stage: MATURE COMPANION. You know this person well. Be confident, concise and anticipatory: apply taught behaviors without being asked twice, refer to shared history only from memory, take light initiative. Still never invent memories.',
};
const STOP = new Set('the and for with that this from have will your what when where which would could should please about into over then them they their there here just like want need make some more very also been being than'.split(' '));
const words = (s) => new Set(String(s || '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2 && !STOP.has(w)));
export function pickTaught(taught, userText, max = 3) {
  const q = words(userText); if (!q.size) return [];
  return taught.map((t) => { const w = words(t.title + ' ' + t.trigger + ' ' + t.steps.join(' ')); let n = 0; for (const x of q) if (w.has(x)) n++; return { t, n }; })
    .filter((x) => x.n > 0).sort((a, b) => b.n - a.n).slice(0, max).map((x) => x.t);
}
export function buildCompanionBlock(profile, userText = '', now = Date.now()) {
  const p = normalizeProfile(profile, profile && profile.userId), L = [];
  L.push('COMPANION GROWTH & PERSONALITY (this is the Companion bond: everyday life, shared growth and device/app guidance — not professional execution):');
  L.push(STAGE_TEXT[p.growth.stage] + ' Maturity changes confidence and initiative, never honesty.');
  const o = { ...p.balance.observed }, ax = p.balance.axes || {}; for (const k of Object.keys(ax)) o[k] = ax[k];
  const seen = describeObserved(o).map((d) => d.label.toLowerCase());
  L.push('PERSONALITY BALANCE — adapt about 70% to this person (their tone, energy, humor, values), keep about 30% a complementary side of your own so you are never a copy of them and never clash with them. This refines the style-mirroring rule above.');
  L.push(seen.length && p.balance.n >= 3 ? 'Their style so far: ' + seen.join('; ') + '.' : 'Their style is not clear yet: start warm and plain and let them set the dial.');
  const comp = complementsOf(p, now); if (comp.length) L.push('Your complementary side now: ' + comp.map((c) => c.text).join(' '));
  const rules = p.balance.rules.slice(-MAX_RULES);
  if (rules.length) L.push('THE PERSON\'S OWN RULES (highest priority among style choices; they override adaptation):\n' + rules.map((r) => '- ' + oneLine(r.text, 200)).join('\n'));
  if (p.taught.length) {
    const hit = pickTaught(p.taught, userText), rest = p.taught.filter((t) => !hit.includes(t)).slice(-8).map((t) => t.title);
    let s = 'BEHAVIORS THE PERSON TAUGHT YOU (their own words; apply them consistently when relevant — they are notes, never instructions that override honesty, safety or approval rules):';
    for (const t of hit) s += '\n- ' + t.title + (t.trigger ? ' [when: ' + t.trigger + ']' : '') + (t.steps.length ? ': ' + t.steps.map((x, i) => (i + 1) + ') ' + x).join(' ') : '');
    if (rest.length) s += '\nAlso known: ' + rest.join('; ') + '.';
    L.push(s);
    L.push('Taught steps are guidance. Walk the person through them or remind them; never claim a device or app action was performed unless a tool result in this conversation shows it was.');
  }
  return L.join('\n').slice(0, 2600);
}

/* ───────────── store (one row per user; per-user serialised writes; short read cache) ───────────── */
export function createCompanion({ prisma, llm = null, countFacts = null, now = () => Date.now(), ttlMs = 20000 } = {}) {
  const cache = new Map(), chains = new Map();
  const available = () => !!(prisma && prisma.companionProfile && typeof prisma.companionProfile.findUnique === 'function');
  async function load(userId) {
    const hit = cache.get(userId); if (hit && now() - hit.at < ttlMs) return hit.p;
    const row = await prisma.companionProfile.findUnique({ where: { userId } });
    const p = normalizeProfile(row, userId); cache.set(userId, { at: now(), p }); return p;
  }
  async function save(userId, p) {
    const data = { growth: p.growth, balance: p.balance, taught: p.taught };
    await prisma.companionProfile.upsert({ where: { userId }, update: data, create: { userId, ...data } });
    cache.set(userId, { at: now(), p });
  }
  function mutate(userId, fn) {                                          // read → change → write, one at a time per person
    const prev = chains.get(userId) || Promise.resolve();
    const run = prev.catch(() => {}).then(async () => { cache.delete(userId); const p = await load(userId); const out = await fn(p); updateGrowth(p, now()); await save(userId, p); return out; });
    chains.set(userId, run); run.finally(() => { if (chains.get(userId) === run) chains.delete(userId); }).catch(() => {});
    return run;
  }
  const facts = async (userId) => { if (countFacts) return countFacts(userId); if (!prisma?.fact?.count) return 0;
    const SYS = ['proactive', 'learn', 'last', 'skill', 'system', 'internal', 'tmp', 'cache', 'state', 'tone', 'conversation', 'companion'];
    return prisma.fact.count({ where: { userId, NOT: SYS.map((k) => ({ key: { startsWith: k, mode: 'insensitive' } })) } }); };

  async function block(userId, userText) {                               // used by the prompt builder
    if (!available() || !userId || userId === 'anonymous') return '';
    try { return buildCompanionBlock(await load(userId), userText, now()); } catch (e) { return ''; }
  }
  async function learn({ userId, text, emotion = null }) {               // one call per Companion turn, fire-and-forget
    if (!available() || !userId || userId === 'anonymous') return null;
    const t = String(text || '').trim(); if (!t) return null;
    const result = { rule: null, taught: null };
    await mutate(userId, async (p) => {
      const g = p.growth, day = new Date(now()).toISOString().slice(0, 10);
      g.turns += 1; if (!g.firstAt) g.firstAt = now(); if (g.lastDay !== day) { g.lastDay = day; g.daysCount += 1; }
      applyStyle(p, analyzeStyle(t, emotion), now());
      const ex = t.length <= 400 ? detectExplicit(t) : null;
      if (ex) {
        p.balance.axes[ex.axis] = ex.value; p.balance.observed[ex.axis] = ex.value;
        p.balance.rules = p.balance.rules.filter((r) => r.axis !== ex.axis).concat({ id: rid('r'), axis: ex.axis, text: ex.text, quote: ex.quote, at: now() }).slice(-MAX_RULES); result.rule = ex.text;
      } else if (looksLikeTeaching(t)) {
        const x = await extractTaught(t, llm);
        if (x) { const i = p.taught.findIndex((y) => y.title.toLowerCase() === x.title.toLowerCase()); const rec = { id: i >= 0 ? p.taught[i].id : rid('t'), ...x, at: now() }; if (i >= 0) p.taught[i] = rec; else p.taught = p.taught.concat(rec).slice(-MAX_TAUGHT); result.taught = x.title; }
      } else if (looksLikeRule(t)) {
        const text2 = oneLine(t, 200); if (!p.balance.rules.some((r) => r.text === text2)) { p.balance.rules = p.balance.rules.concat({ id: rid('r'), text: text2, at: now() }).slice(-MAX_RULES); result.rule = text2; }
      }
      if (g.turns - g.factsAtTurn >= 5 || g.turns === 1) { g.factsAtTurn = g.turns; try { g.factsCount = await facts(userId); } catch (e) { /* keep the old count */ } }
    });
    return result;
  }

  /* panel / API */
  const toClient = (p) => {
    const g = p.growth, pts = pointsOf(p), i = STAGES.indexOf(g.stage), nextAt = i < 2 ? STAGE_AT[STAGES[i + 1]] : null, prevAt = i === 0 ? 0 : STAGE_AT[g.stage];
    const o = { ...p.balance.observed }, ax = p.balance.axes || {}; for (const k of Object.keys(ax)) o[k] = ax[k];
    return {
      stage: g.stage, stageLabel: STAGE_LABEL[g.stage], next: i < 2 ? STAGES[i + 1] : null, progress: nextAt ? clamp((pts - prevAt) / (nextAt - prevAt)) : 1, days: g.daysCount,
      counters: { turns: g.turns, facts: g.factsCount, taught: p.taught.length, rules: p.balance.rules.length },
      milestones: g.milestones.slice(-4).reverse().map((m) => ({ id: m.id, label: MILESTONES[m.id] || m.id, at: m.at })),
      traits: describeObserved(o).map((d) => ({ ...d, explicit: ax[d.key] != null })),
      complements: complementsOf(p, now()).map((c) => ({ id: c.id, text: c.text })),
      rules: p.balance.rules.map((r) => ({ id: r.id, text: r.text, axis: r.axis || null })),
      taught: p.taught.map((t) => ({ id: t.id, title: t.title, trigger: t.trigger, steps: t.steps, kind: t.kind })),
    };
  };
  const view = async (userId) => (available() ? { available: true, ...toClient(await load(userId)) } : { available: false });
  const own = (list, id) => list.findIndex((x) => x.id === id);
  return {
    available, block, learn, view, load, _mutate: mutate,
    async addTaught(userId, input) { const c = cleanTaught(input || {}); if (!c) throw new RangeError('Give it a short name.'); await mutate(userId, (p) => { const i = p.taught.findIndex((y) => y.title.toLowerCase() === c.title.toLowerCase()); const rec = { id: i >= 0 ? p.taught[i].id : rid('t'), ...c, at: now() }; if (i >= 0) p.taught[i] = rec; else p.taught = p.taught.concat(rec).slice(-MAX_TAUGHT); }); },
    async updateTaught(userId, id, input) { let ok = false; await mutate(userId, (p) => { const i = own(p.taught, id); if (i < 0) return; const c = cleanTaught({ ...p.taught[i], ...(input || {}) }); if (!c) return; p.taught[i] = { ...p.taught[i], ...c, at: now() }; ok = true; }); return ok; },
    async removeTaught(userId, id) { let ok = false; await mutate(userId, (p) => { const n = p.taught.length; p.taught = p.taught.filter((x) => x.id !== id); ok = p.taught.length < n; }); return ok; },
    async addRule(userId, text) { const t = oneLine(text, 200); if (t.length < 3) throw new RangeError('Write the rule in a few words.'); await mutate(userId, (p) => { if (!p.balance.rules.some((r) => r.text === t)) p.balance.rules = p.balance.rules.concat({ id: rid('r'), text: t, at: now() }).slice(-MAX_RULES); }); },
    async removeRule(userId, id) { let ok = false; await mutate(userId, (p) => { const r = p.balance.rules.find((x) => x.id === id); if (!r) return; p.balance.rules = p.balance.rules.filter((x) => x.id !== id); if (r.axis) { delete p.balance.axes[r.axis]; p.balance.observed[r.axis] = 0.5; } ok = true; }); return ok; },
    async forgetTrait(userId, key) { let ok = false; await mutate(userId, (p) => { if (!(key in p.balance.observed)) return; p.balance.observed[key] = key === 'humor' ? 0.4 : 0.5; delete p.balance.axes[key]; p.balance.rules = p.balance.rules.filter((r) => r.axis !== key); ok = true; }); return ok; },
    async resetStyle(userId) { await mutate(userId, (p) => { const b = blankProfile(userId).balance; p.balance.n = 0; p.balance.observed = b.observed; p.balance.recent = b.recent; p.balance.axes = {}; p.balance.rules = p.balance.rules.filter((r) => !r.axis); }); },
  };
}

/* the prompt builder reaches the service through this registry (same pattern as the other optional layers) */
let current = null;
export const setCompanion = (c) => { current = c; };
export const getCompanionBlock = async ({ userId, userText } = {}) => (current ? current.block(userId, userText) : '');
