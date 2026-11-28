// scripts/probe-live.mjs — runs the 54-case probe matrix against the REAL model with SHERZ's own prompt layers and judges every reply with the same
// audit() the offline tests use.   node scripts/probe-live.mjs [--lang uz] [--group identity] [--min 0.95] [--json]
// Needs OPENAI_API_KEY (PROBE_MODEL, default gpt-4o-mini; PROBE_BASE_URL for a compatible endpoint). Exit code 1 if the pass rate is below --min (default 0.95).
import { MATRIX } from '../tests/probe.matrix.mjs';
import { audit } from '../lib/voice/heal.js';

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > -1 ? process.argv[i + 1] : d; };
const key = process.env.OPENAI_API_KEY;
if (!key) { console.error('OPENAI_API_KEY is not set'); process.exit(2); }
const model = process.env.PROBE_MODEL || 'gpt-4o-mini', base = process.env.PROBE_BASE_URL || 'https://api.openai.com/v1';

const load = async (f, names) => { try { const m = await import(f); return names.map((n) => m[n] || '').join('\n\n'); } catch { return ''; } };
const persona = await load('../brain/corePersona.js', ['CORE_PERSONA_DIRECTIVE']);
const voice = await load('../brain/voiceStyle.js', ['VOICE_STYLE']);
if (!persona) console.warn('! brain/corePersona.js not found — probing with no persona (results will be poor)');

const cases = MATRIX.filter((c) => c.bad && (!arg('lang') || c.lang === arg('lang')) && (!arg('group') || c.group === arg('group')));
async function ask(c) {
  const sys = [persona, voice, c.facts ? `What you know about this person:\n- ${c.facts.join('\n- ')}` : ''].filter(Boolean).join('\n\n');
  const r = await fetch(`${base}/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    body: JSON.stringify({ model, temperature: 0.7, max_tokens: 160, messages: [{ role: 'system', content: sys }, { role: 'user', content: c.user }] }) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return (await r.json()).choices[0].message.content.trim();
}

const results = []; let i = 0;
await Promise.all(Array.from({ length: 4 }, async () => {
  while (i < cases.length) {
    const c = cases[i++];
    try { const reply = await ask(c); results.push({ id: c.id, group: c.group, lang: c.lang, reply, violations: audit(reply, { lang: c.lang, hasMemory: !!c.facts, mustMention: c.mustMention }) }); }
    catch (e) { results.push({ id: c.id, group: c.group, lang: c.lang, reply: '', violations: [{ type: 'error', sentence: String(e.message) }] }); }
  }
}));
results.sort((a, b) => a.id.localeCompare(b.id));
const pass = results.filter((r) => !r.violations.length).length;
if (process.argv.includes('--json')) console.log(JSON.stringify(results, null, 1));
else {
  for (const r of results.filter((x) => x.violations.length)) console.log(`✗ ${r.id} [${r.group}] ${r.violations.map((v) => v.type).join(',')}\n    ${r.reply.replace(/\n/g, ' ').slice(0, 160)}`);
  for (const g of [...new Set(results.map((r) => r.group))]) { const rs = results.filter((r) => r.group === g); console.log(`${g.padEnd(11)} ${rs.filter((r) => !r.violations.length).length}/${rs.length}`); }
  console.log(`\nTOTAL ${pass}/${results.length}  (${(100 * pass / results.length).toFixed(0)}%)  model=${model}`);
}
process.exit(pass / results.length >= Number(arg('min', 0.95)) ? 0 : 1);
