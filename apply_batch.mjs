// apply_batch.mjs — wires the batch upgrade into the project. Run in the project root:  node apply_batch.mjs --dry   then   node apply_batch.mjs
// Edits only what it can verify (single-line anchors), keeps line endings, writes .bak-batch backups, is safe to run twice.
// Whatever it cannot verify is printed as a short manual block at the end ("MANUAL").
import fs from 'node:fs';
import path from 'node:path';

const DRY = process.argv.includes('--dry');
const root = process.cwd();
const manual = [];
const ok = (m) => console.log(`✓ ${m}`), skip = (m) => console.log(`· ${m}`), warn = (m) => console.log(`! ${m}`);

function edit(file, fn) {
  const p = path.join(root, file);
  if (!fs.existsSync(p)) { warn(`${file} not found`); return false; }
  const raw = fs.readFileSync(p, 'utf8'); const crlf = raw.includes('\r\n');
  const out = fn(raw.replace(/\r\n/g, '\n'));
  if (out == null || out === raw.replace(/\r\n/g, '\n')) return false;
  if (!DRY) { if (!fs.existsSync(p + '.bak-batch')) fs.copyFileSync(p, p + '.bak-batch'); fs.writeFileSync(p, crlf ? out.replace(/\n/g, '\r\n') : out); }
  return true;
}
const rel = (from, to) => { let r = path.relative(path.dirname(path.join(root, from)), path.join(root, to)).split(path.sep).join('/'); return r.startsWith('.') ? r : './' + r; };

const addImport = (src, line) => {   // after the last import in the top block of the file (first 250 lines)
  const head = src.split('\n').slice(0, 250).join('\n');
  const last = [...head.matchAll(/^import .*$/gm)].pop();
  return last ? src.slice(0, last.index + last[0].length + 1) + line + '\n' + src.slice(last.index + last[0].length + 1) : line + '\n' + src;
};

// ── 0. the new modules must be here ──
for (const f of ['lib/db/warm.js', 'lib/memory/hybridCache.js', 'lib/memory/voiceContext.js', 'lib/voice/heal.js', 'brain/tone.js', 'brain/langReminder.js', 'lib/memory/voiceFacts.js', 'lib/voice/filler.js']) {
  if (!fs.existsSync(path.join(root, f))) { warn(`${f} missing — unzip the batch zip over the project first`); process.exit(1); }
}

// ── 1. Prisma client: pooled URL + keep-warm (any single-line `const x = new PrismaClient();`) ──
function walk(d, acc = []) {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    if (['node_modules', '.git', 'public', 'tests', 'native', 'android', 'ios', 'dist', 'build'].includes(e.name)) continue;
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p, acc); else if (/\.(m?js)$/.test(e.name)) acc.push(path.relative(root, p).split(path.sep).join('/'));
  }
  return acc;
}
let prismaDone = false;
for (const f of walk(root)) {
  if (f === 'apply_batch.mjs' || f === 'lib/db/warm.js' || f.startsWith('scripts/')) continue;
  const src = fs.readFileSync(path.join(root, f), 'utf8');
  if (!src.includes('new PrismaClient(')) continue;
  if (src.includes('prismaOptions(')) { skip(`${f}: already uses prismaOptions`); prismaDone = true; continue; }
  const m = /^(\s*(?:export\s+)?(?:const|let|var)\s+(\w+)\s*=\s*)new PrismaClient\(\s*\)\s*;?[ \t]*$/m.exec(src.replace(/\r\n/g, '\n'));
  if (!m) { manual.push(`${f}: your \`new PrismaClient(...)\` line is not the plain \`new PrismaClient()\` form. Change it to:\n    new PrismaClient(prismaOptions())\n  add \`import { prismaOptions, startWarmup } from '${rel(f, 'lib/db/warm.js')}';\` and, on the next line, \`startWarmup(<your prisma variable>);\``); continue; }
  const changed = edit(f, (s) => {
    let out = s.replace(m[0], `${m[1]}new PrismaClient(prismaOptions());   // batch: pooled Neon URL\nstartWarmup(${m[2]});   // batch: keeps the Neon compute awake`);
    return addImport(out, `import { prismaOptions, startWarmup } from '${rel(f, 'lib/db/warm.js')}';`);
  });
  if (changed) { ok(`${f}: Prisma pool + keep-warm (${m[2]})`); prismaDone = true; }
}
if (!prismaDone && !manual.some((x) => x.includes('PrismaClient'))) warn('no `new PrismaClient()` found');

// ── 2. voice memory: hybrid cache with a hard ceiling (replaces the week-2 time-budget block in brain/systemContext.js) ──
const sc = 'brain/systemContext.js';
if (fs.existsSync(path.join(root, sc))) {
  const done = edit(sc, (s) => {
    if (s.includes("from '../lib/memory/voiceContext.js'")) return null;
    const a = s.indexOf('    const __sc = voice ? __summaryCache.get(userId) : null;');
    const endMark = "__early.summary = withBudget(__early.summary, __ms, '');";
    const b = s.indexOf(endMark);
    if (a < 0 || b < 0) return null;
    const close = s.indexOf('\n    }\n', b);                       // the end of `if (voice) { … }`
    if (close < 0) return null;
    const block = `    __early.summary = Promise.resolve().then(() => loadProfileSummary(prisma, userId));
    if (voice) {   // batch: in-memory LRU + async hydrate — never waits longer than VOICE_MEMORY_CEILING_MS (default 200); falls back to the last known value for this person
      __early.facts = serveEarly(\`facts:\${userId}\`, __early.facts, { fallback: [] });
      __early.summary = serveEarly(\`summary:\${userId}\`, __early.summary, { fallback: '', shortcut: true });
    }`;
    let out = s.slice(0, a) + block + s.slice(close + '\n    }'.length);
    out = out.replace("import { withBudget } from '../lib/voice/timing.js';", "import { serveEarly } from '../lib/memory/voiceContext.js';");
    return out;
  });
  const done2 = done ? false : edit(sc, (s) => {      // a systemContext.js that never got the week-2 voice block (your file): add the voice flag + the ceiling directly
    if (s.includes("from '../lib/memory/voiceContext.js'")) return null;
    const imp = "import { loadProfileSummary, buildProfileSummaryBlock } from '../memory/profileSummary.js';";
    const par = /^([ \t]*workMode = null,[^\n]*\n)([ \t]*)deps,/m.exec(s);
    const catches = /^([ \t]*)__early\.facts\.catch\(\(\) => \{\}\); __early\.summary\.catch\(\(\) => \{\}\);[ \t]*$/m.exec(s);
    if (!s.includes(imp) || !par || !catches) return null;
    let out = s.replace(imp, imp + "\nimport { serveEarly } from '../lib/memory/voiceContext.js';   // batch: in-memory cache with a hard ceiling for spoken turns");
    out = out.replace(par[0], `${par[1]}${par[2]}voice = false,   // batch: a spoken turn → memory lookups get a hard ceiling (VOICE_MEMORY_CEILING_MS, default 200)\n${par[2]}deps,`);
    const ind = catches[1];
    out = out.replace(catches[0], catches[0] + `\n${ind}if (voice) {   // batch: never wait longer than the ceiling for memory; fall back to this person's last known values\n${ind}  __early.facts = serveEarly(\`facts:\${userId}\`, __early.facts, { fallback: [] });\n${ind}  __early.summary = serveEarly(\`summary:\${userId}\`, __early.summary, { fallback: '', shortcut: true });\n${ind}}`);
    return out;
  });
  if (done || done2) ok(`${sc}: hybrid memory cache (200 ms ceiling) + voice flag`);
  else if (fs.readFileSync(path.join(root, sc), 'utf8').includes('voiceContext.js')) skip(`${sc}: already wired`);
  else manual.push(`${sc}: could not fit the memory ceiling. Paste \`findstr /n "__early workMode deps," ${sc}\`.`);
} else warn(`${sc} not found`);

// ── 2a. server.js: runBrainFlow must hand `lang` and `voice` to the brain (otherwise spoken turns lose the voice style, the language rule and the tone mode) ──
{
  const f = 'server.js';
  let note = null;
  const changed = edit(f, (s) => {
    const sig = /async function runBrainFlow\(userId, clean, image, \{([^}]*)\} = \{\}\) \{/.exec(s);
    if (!sig) { note = 'runBrainFlow signature not recognised'; return null; }
    let out = s, any = false;
    if (!/\bvoice\b/.test(sig[1]) || !/\blang\b/.test(sig[1])) {
      const params = sig[1].replace(/\s+$/, '') + (/\blang\b/.test(sig[1]) ? '' : ', lang = null') + (/\bvoice\b/.test(sig[1]) ? '' : ', voice = false') + ' ';
      out = out.slice(0, sig.index) + sig[0].replace(sig[1], params) + out.slice(sig.index + sig[0].length); any = true;
    }
    const start = out.indexOf('async function runBrainFlow(userId, clean, image,');
    const region = out.slice(start, start + 9000);
    const call = /(await runBrain\(\{)([^}]*?)(\}\))/.exec(region);
    if (!call) { note = 'the runBrain({ … }) call inside runBrainFlow was not found'; return any ? out : null; }
    if (!/\bvoice\b/.test(call[2]) || !/\blang\b/.test(call[2])) {
      const args = call[2].replace(/\s+$/, '') + (/\blang\b/.test(call[2]) ? '' : ', lang') + (/\bvoice\b/.test(call[2]) ? '' : ', voice') + ' ';
      out = out.slice(0, start) + region.replace(call[0], call[1] + args + call[3]) + out.slice(start + region.length); any = true;
    }
    return any ? out : null;
  });
  if (changed) ok('server.js: runBrainFlow now forwards lang + voice to the brain');
  else if (note) manual.push(`server.js: ${note}. Paste \`findstr /n "runBrainFlow runBrain(" server.js\`.`);
  else skip('server.js: lang + voice forwarding already in place');
  try {
    const b = fs.existsSync(path.join(root, 'brain/brain.js')) ? fs.readFileSync(path.join(root, 'brain/brain.js'), 'utf8') : '';
    const rb = /export async function runBrain\(\{([^}]*)\}\)/.exec(b);
    if (rb && !/\bvoice\b/.test(rb[1])) warn('brain/brain.js: runBrain does not list `voice` in its parameters — paste `findstr /n "async function runBrain" brain\\brain.js`');
  } catch { /* informational only */ }
}

// ── 2e. language reminder in the LAST position of the model's messages (brain/brain.js) ──
{
  const f = 'brain/brain.js';
  const done = edit(f, (s) => {
    if (s.includes('languageReminder(')) return null;
    const m = /^([ \t]*)const selectedModel = isTrivialGreeting/m.exec(s);
    if (!m || !/const finalMessages = \[/.test(s)) return null;
    const ind = m[1];
    const block = `${ind}// batch: language reminder in the LAST position — models follow the language of the history / summaries unless told again right before answering\n` +
      `${ind}try { const __lr = languageReminder(typeof userText !== 'undefined' && userText ? userText : getLastUserText(messages), { voice: typeof voice !== 'undefined' && !!voice, userKey: typeof userId !== 'undefined' ? userId : null }); if (__lr) finalMessages.push({ role: 'system', content: __lr }); } catch { /* never blocks the reply */ }\n\n`;
    return addImport(s.replace(m[0], block + m[0]), "import { languageReminder } from './langReminder.js';");
  });
  const up = done ? false : edit(f, (s) => {      // already patched by an earlier run: hand the person's id over so short utterances keep their language
    const m = /^([ \t]*try \{ const __lr = languageReminder\([^\n]*?\{ voice: typeof voice !== 'undefined' && !!voice )\}\)/m.exec(s);
    if (!m || /userKey/.test(s.slice(m.index, m.index + 400))) return null;
    return s.replace(m[0], `${m[1]}, userKey: typeof userId !== 'undefined' ? userId : null })`);
  });
  if (up) ok(`${f}: language reminder now remembers each person's language across short utterances`);
  if (done) ok(`${f}: language reminder before the model answers (fixes English speech answered in Uzbek)`);
  else if (fs.existsSync(path.join(root, f)) && fs.readFileSync(path.join(root, f), 'utf8').includes('languageReminder(')) skip(`${f}: language reminder already wired`);
  else manual.push(`${f}: needs the line \`const selectedModel = isTrivialGreeting\` right after \`const finalMessages = [...]\`. Paste \`findstr /n "finalMessages selectedModel" ${f}\`.`);
}

// ── 2f. voice facts: snapshot + semantic search instead of a 200 ms cut-off on the slow search (brain/systemContext.js) ──
if (fs.existsSync(path.join(root, sc))) {
  const done = edit(sc, (s) => {
    if (s.includes('voiceFacts(')) return null;
    const line = /^([ \t]*)__early\.facts = serveEarly\(`facts:\$\{userId\}`, __early\.facts, \{ fallback: \[\] \}\);[^\n]*$/m.exec(s);
    const imp = /^import \{ serveEarly \} from '\.\.\/lib\/memory\/voiceContext\.js';[^\n]*$/m.exec(s);
    if (!line || !imp) return null;
    let out = s.replace(line[0], `${line[1]}__early.facts = voiceFacts({ prisma, userId, query: userText, semantic: __early.facts });   // batch v2: snapshot (pinned + keyword + recent) + semantic search when it is quick`);
    return out.replace(imp[0], imp[0] + "\nimport { voiceFacts } from '../lib/memory/voiceFacts.js';");
  });
  if (done) ok(`${sc}: voice facts no longer depend on the slow semantic search (recall across sessions)`);
  else if (fs.readFileSync(path.join(root, sc), 'utf8').includes('voiceFacts(')) skip(`${sc}: voice facts already wired`);
  else manual.push(`${sc}: the serveEarly facts line was not found. Paste \`findstr /n "serveEarly voiceFacts" ${sc}\`.`);
}

// ── 2g. instant filler ("Mm.") while the brain is still thinking (lib/voice/engines/pipeline.js) — all seven edits or none ──
{
  const f = 'lib/voice/engines/pipeline.js';
  const done = edit(f, (s) => {
    if (s.includes('fillerFor(')) return null;
    const imp = /^import \{ buildLexicon, correctTranscript, createReplyGuard \} from '\.\.\/text\.js';[^\n]*$/m.exec(s);
    const guard = /^([ \t]*)const guard = String\(env\.VOICE_REPLY_GUARD[^\n]*$/m.exec(s);
    const say = /^([ \t]+)t\.timer\.mark\('firstSentence'\); t\.speaker\.say\((h\.text|s)\);[ \t]*$/m.exec(s);
    const said = /^([ \t]*)t\.said = String\(result\?\.said \|\| ''\);[^\n]*$/m.exec(s);
    const fb = "if (!t.speaker.count) { const s = cleanForSpeech(t.said);";
    const parts = "if (s) parts.push(s); }";
    const idle = /^([ \t]*)if \(state === 'speaking'\) \{ speakingEndedAt = now\(\); setState\('listening'\); \}[ \t]*$/m.exec(s);
    const loop = "const parts = []; for (let i = 0; i <= upTo; i++) { const s = t.speaker.textOf(i); if (s) parts.push(s); }";
    if (!imp || !guard || !say || !said || !s.includes(fb) || !s.includes(loop) || !idle) return null;
    let out = s;
    out = out.replace(imp[0], imp[0] + "\nimport { fillerFor, needsFiller } from '../filler.js';   // batch: instant filler");
    out = out.replace(guard[0],
      `${guard[1]}// batch: instant filler — if no real sentence is ready after VOICE_FILLER_AFTER_MS, speak a short "Mm." (its speech runs in parallel with the brain) — only for questions that need real thought, never for greetings or short turns. VOICE_FILLER=0 turns it off.\n` +
      `${guard[1]}let fillerTimer = null;\n` +
      `${guard[1]}if (String(env.VOICE_FILLER ?? '1') !== '0' && !t.isAck && needsFiller(text, session.lang)) {\n` +
      `${guard[1]}  fillerTimer = setTimeout(() => { fillerTimer = null; if (!t.cancelled && !closed && !t.speaker.count) { t.filler = true; t.speaker.say(fillerFor(session.lang, t.id)); } }, Number(env.VOICE_FILLER_AFTER_MS ?? 500));\n` +
      `${guard[1]}}\n` + guard[0]);
    out = out.replace(say[0], `${say[1]}if (fillerTimer) { clearTimeout(fillerTimer); fillerTimer = null; }\n` + say[0]);
    out = out.replace(said[0], said[0] + `\n${said[1]}if (fillerTimer) { clearTimeout(fillerTimer); fillerTimer = null; }\n${said[1]}t.brainDone = true;`);
    out = out.replace(fb, "if (!t.speaker.count || (t.filler && t.speaker.count === 1)) { const s = cleanForSpeech(t.said);");
    out = out.replace(loop, "const parts = []; for (let i = 0; i <= upTo; i++) { const s = t.speaker.textOf(i); if (s && !(t.filler && i === 0)) parts.push(s); }");
    out = out.replace(idle[0], `${idle[1]}if (state === 'speaking' && !(turn && turn.filler && !turn.brainDone)) { speakingEndedAt = now(); setState('listening'); }   // batch: the filler ending is not the end of SHERZ's turn`);
    return out;
  });
  if (done) ok(`${f}: instant "Mm." filler while the brain is thinking (VOICE_FILLER=0 turns it off)`);
  else if (fs.existsSync(path.join(root, f)) && fs.readFileSync(path.join(root, f), 'utf8').includes('fillerFor(')) skip(`${f}: filler already wired`);
  else manual.push(`${f}: the filler needs seven lines that were not all found. Paste \`findstr /n "createReplyGuard speaker.say speaker.count playbackIdle textOf result?.said" ${f}\`.`);
}

// ── 2g-b. upgrade an already-patched pipeline.js: the filler only for turns that need real thought ──
{
  const f = 'lib/voice/engines/pipeline.js';
  const done = edit(f, (s) => {
    if (!s.includes('fillerFor(') || s.includes('needsFiller(')) return null;
    const imp = /^import \{ fillerFor \} from '\.\.\/filler\.js';[^\n]*$/m.exec(s);
    const cond = "if (String(env.VOICE_FILLER ?? '1') !== '0' && !t.isAck) {";
    if (!imp || !s.includes(cond)) return null;
    return s.replace(imp[0], "import { fillerFor, needsFiller } from '../filler.js';   // batch: instant filler").replace(cond, "if (String(env.VOICE_FILLER ?? '1') !== '0' && !t.isAck && needsFiller(text, session.lang)) {");
  });
  if (done) ok(`${f}: the filler now fires only for questions that need real thought (greetings and short turns stay instant)`);
}

// ── 2h. server.js "remember" skill: only a real command ("remember: …", "eslab qol …"), never a question like "Can you remember my off day?" ──
{
  const f = 'server.js';
  const done = edit(f, (s) => {
    if (s.includes('// batch: remember skill')) return null;
    const m = /^([ \t]*)const m = clean\.match\(\/\(\?:\^\|\\b\)\(\?:eslab\\s\*qol\|remember\)\\s\*\[:\\-\]\?\\s\*\(\.\+\)\$\/i\);[ \t]*$/m.exec(s);
    const r = /^([ \t]*)return \{ said: `Esladim: \$\{key\} → \$\{value\}` \};[ \t]*$/m.exec(s);
    if (!m || !r) return null;
    let out = s.replace(m[0],
      `${m[1]}// batch: remember skill — only a command at the START ("remember: …", "remember that …") or "eslab qol …"; a question ("Can you remember my off day?") goes to the brain\n` +
      `${m[1]}const m = /\\?\\s*$/.test(clean) ? null : clean.match(/(?:(?:^|\\b)eslab\\s*qol|^\\s*(?:please\\s+)?remember(?:\\s+that)?)\\b\\s*[:\\-]?\\s*(.+)$/i);`);
    out = out.replace(r[0],
      `${r[1]}const __what = key === 'note' ? value : \`\${key}: \${value}\`;   // never show the internal label "note →"\n` +
      `${r[1]}return { said: /^\\s*(?:please\\s+)?remember/i.test(clean) ? \`Got it, I'll remember: \${__what}\` : \`Esladim: \${__what}\` };`);
    return out;
  });
  if (done) ok('server.js: "remember" skill no longer hijacks questions like "Can you remember …?" (and stops saving junk notes)');
  else if (fs.existsSync(path.join(root, f)) && fs.readFileSync(path.join(root, f), 'utf8').includes('// batch: remember skill')) skip('server.js: remember skill already fixed');
  else manual.push("server.js: the runSkillRemember lines were not found as expected. Paste `findstr /n \"runSkillRemember eslab\" server.js`.");
}

// ── 2b. emotion + tone in the system prompt (brain/systemContext.js, anchored on the lines that build and return the prompt) ──
if (fs.existsSync(path.join(root, sc))) {
  const done = edit(sc, (s) => {
    if (s.includes("from './tone.js'")) return null;
    const imp = "import { buildCorePersonaBlock } from './corePersona.js';";
    const ret = /^( *)return \{ systemPrompt, userProfile, userEmotion, policy, ctx, emotionSummary, memoryInjected: !!faza5MemoryBlock \};/m.exec(s);
    if (!s.includes(imp) || !ret) return null;
    let out = s.replace(imp, imp + "\nimport { toneFor } from './tone.js'; // batch: emotion + tone adapter");
    const ind = ret[1];
    const repl = `${ind}// batch: emotion + tone — shapes length / pace / delivery of THIS reply, never the identity. Skipped inside Work mode.\n` +
      `${ind}const __voice = typeof voice !== 'undefined' && !!voice;\n` +
      `${ind}let tonePlan = null, finalPrompt = systemPrompt;\n` +
      `${ind}if (!workMode) { try { const t = toneFor(userId, userText || '', { voice: __voice }); tonePlan = t.plan; if (t.block) finalPrompt = systemPrompt + '\\n\\n' + t.block; } catch {} }\n` +
      `${ind}return { systemPrompt: finalPrompt, tonePlan, userProfile, userEmotion, policy, ctx, emotionSummary, memoryInjected: !!faza5MemoryBlock };`;
    return out.replace(ret[0], repl);
  });
  if (done) ok(`${sc}: emotion + tone block (voice replies get tonePlan: speed + length)`);
  else if (fs.readFileSync(path.join(root, sc), 'utf8').includes("from './tone.js'")) skip(`${sc}: tone already wired`);
  else manual.push(`${sc}: could not find the final \`return { systemPrompt, userProfile, ... }\` line. Before it add:\n    const __t = toneFor(userId, userText || '', { voice: !!voice }); // import { toneFor } from './tone.js'\n    and return systemPrompt + (__t.block ? '\\n\\n' + __t.block : '') (skip when workMode is set).`);
}

// ── 2c. drop cached memory the moment a fact is saved / edited / deleted (server.js, placed right before the first /api/facts route) ──
{
  const f = 'server.js';
  const done = edit(f, (s) => {
    if (s.includes('invalidateUser(')) return null;
    const m = /^app\.(?:post|get|put|delete)\('\/api\/facts'/m.exec(s);
    if (!m) return null;
    const mw = "app.use('/api/facts', (req, res, next) => { if (req.method !== 'GET') res.on('finish', () => { try { if (res.statusCode < 400 && req.user?.id) invalidateUser(req.user.id); } catch {} }); next(); });   // batch: voice memory cache sees the change on the next turn\n";
    let out = s.slice(0, m.index) + mw + s.slice(m.index);
    return addImport(out, `import { invalidateUser } from '${rel(f, 'lib/memory/voiceContext.js')}';`);
  });
  if (done) ok('server.js: memory cache is dropped when a fact changes');
  else if (fs.existsSync(path.join(root, f)) && fs.readFileSync(path.join(root, f), 'utf8').includes('invalidateUser(')) skip('server.js: fact invalidation already wired');
  else manual.push("server.js: before your `app.post('/api/facts'` line add\n    app.use('/api/facts', (req, res, next) => { if (req.method !== 'GET') res.on('finish', () => { if (res.statusCode < 400 && req.user?.id) invalidateUser(req.user.id); }); next(); });\n  and `import { invalidateUser } from './lib/memory/voiceContext.js';`.");
}

// ── 2d. self-healing before text-to-speech (lib/voice/engines/pipeline.js: right after the existing reply guard accepted a sentence) ──
{
  const f = 'lib/voice/engines/pipeline.js';
  const done = edit(f, (s) => {
    if (s.includes('healSentence')) return null;
    const imp = "import { buildLexicon, correctTranscript, createReplyGuard } from '../text.js';";
    const spk = /^([ \t]+)t\.timer\.mark\('firstSentence'\); t\.speaker\.say\(s\);[ \t]*$/m.exec(s);
    if (!s.includes(imp) || !spk) return null;
    const ind = spk[1];
    let out = s.replace(imp, imp + "\nimport { healSentence } from '../heal.js';   // batch: self-healing layer");
    out = out.replace(spk[0],
      `${ind}// batch: repair robotic disclaimers / wrong self-names before the voice speaks (language stays with the guard above; VOICE_HEAL=0 turns this off)\n` +
      `${ind}const h = String(env.VOICE_HEAL ?? '1') === '0' ? { action: 'pass', text: s } : healSentence(s, { lang: null, hasMemory: false });\n` +
      `${ind}if (h.action === 'drop') { t.dropped = (t.dropped || 0) + 1; log.warn?.(\`[voice] healer dropped a sentence (\${h.reasons.join(',')}): \${s.slice(0, 60)}\`); continue; }\n` +
      `${ind}if (h.action === 'fixed') log.info?.(\`[voice] healer fixed a sentence (\${h.reasons.join(',')}): \${s.slice(0, 60)}\`);\n` +
      `${ind}t.timer.mark('firstSentence'); t.speaker.say(h.text);`);
    return out;
  });
  if (done) ok(`${f}: self-healing before text-to-speech`);
  else if (fs.existsSync(path.join(root, f)) && fs.readFileSync(path.join(root, f), 'utf8').includes('healSentence')) skip(`${f}: healer already wired`);
  else manual.push(`${f}: the say() lines were not found as expected (needs the line \`t.timer.mark('firstSentence'); t.speaker.say(s);\` inside say()). Paste \`findstr /n "say(" ${f}\` and I will fix the anchor.`);
}

// ── 3. things that depend on lines only you can see ──
manual.push(`voice speed (optional): buildFullSystemContext now also returns tonePlan {style, maxSentences, maxWords, speed}. Where the spoken reply goes to text-to-speech, pass tonePlan.speed as the OpenAI "speed" value, and capReply(reply, tonePlan) from brain/tone.js on the spoken text.`);
manual.push(`.env — recommended:  VOICE_MEMORY_CEILING_MS=200  DB_WARM_INTERVAL_MS=240000  DB_WARM_CONNECTIONS=2  (optional DB_WARM_ACTIVE=7-24 to save Neon hours at night)`);

console.log(`\n${DRY ? 'Dry run — nothing written.' : 'Done.'}`);
if (manual.length) { console.log('\nMANUAL (needs lines that only exist in your files):'); manual.forEach((m, i) => console.log(`\n${i + 1}. ${m}`)); }
