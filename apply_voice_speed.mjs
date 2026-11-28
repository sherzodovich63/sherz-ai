#!/usr/bin/env node
// apply_voice_speed.mjs — makes the first spoken word come sooner. Run from the project root:  node apply_voice_speed.mjs
// Needs apply_voice_gateway.mjs applied first. Idempotent, keeps line endings, writes .bak-speed backups.
import fs from 'node:fs';

const MARK = 'voice-speed';
let failed = 0;
const eolOf = (s) => (s.includes('\r\n') ? '\r\n' : '\n');
const toEol = (t, eol) => t.replace(/\r?\n/g, eol);

function patch(file, steps) {
  if (!fs.existsSync(file)) { console.error(`✗ ${file} not found (run from the project root)`); failed++; return; }
  let src = fs.readFileSync(file, 'utf8'); const eol = eolOf(src); let changed = 0;
  for (const st of steps) {
    if (st.done(src)) { console.log(`· ${file}: ${st.name} — already applied`); continue; }
    let out = null; try { out = st.apply(src, eol); } catch { out = null; }
    if (!out || out === src) { console.error(`✗ ${file}: ${st.name} — anchor not found, this step skipped`); failed++; continue; }
    src = out; changed++; console.log(`✓ ${file}: ${st.name}`);
  }
  if (changed) { fs.writeFileSync(file + '.bak-speed', fs.readFileSync(file)); fs.writeFileSync(file, src); }
}

// ───────── brain/brain.js ─────────
patch('brain/brain.js', [
  { name: 'import timing', done: (s) => s.includes('voice/timing.js'),
    apply: (s, eol) => s.replace(/(import \{ withVoiceStyle \} from '\.\/voiceStyle\.js';[^\r\n]*)/, `$1${eol}import { markTiming } from '../lib/voice/timing.js';   // ${MARK}`) },
  { name: 'greetings: "Salam" and friends take the fast path', done: (s) => s.includes('|salam|'),
    apply: (s) => s.replace('/^(salom|', '/^(salom|salam|slm|privet|привет|здравствуй(?:те)?|hola|good\\s*morning|') },
  { name: 'mark: brain start', done: (s) => s.includes("markTiming('brain_start')"),
    apply: (s, eol) => s.replace(/(\r?\n)(\s*)(\/\/ 1\) Safety)/, `$1$2markTiming('brain_start');   // ${MARK}$1$2$3`) },
  { name: 'mark: safety done', done: (s) => s.includes("markTiming('safety_done')"),
    apply: (s) => s.replace(/(const safety = await runSafety\([^\r\n]*\);)/, `$1 markTiming('safety_done');`) },
  { name: 'mark: context done', done: (s) => s.includes("markTiming('context_done')"),
    apply: (s) => s.replace(/(\r?\n)(\s*)(\/\/ ✅ Model routing: trivial greetings)/, `$1$2markTiming('context_done');   // ${MARK}$1$2$3`) },
  { name: 'mark: model request', done: (s) => s.includes("markTiming('llm_request')"),
    apply: (s) => s.replace(/(\r?\n)(\s*)(const stream = await openai\.chat\.completions\.create\()/, `$1$2markTiming('llm_request');$1$2$3`) },
  { name: 'mark: first word', done: (s) => s.includes("markTiming('first_token')"),
    apply: (s) => s.replace(/content \+= delta;/, `content += delta; markTiming('first_token');`) },
]);

// ───────── brain/systemContext.js: independent reads start together, the log write no longer blocks ─────────
let factsArgs = null;
patch('brain/systemContext.js', [
  { name: 'start profile + emotion reads together', done: (s) => s.includes('__early'),
    apply: (s, eol) => {
      const add = toEol(`
  // ${MARK}: these reads do not depend on each other — start them now instead of one after another
  const __early = {
    profile: Promise.resolve().then(() => getUserProfile(prisma, userId)),
    emotion: Promise.resolve().then(() => getEmotionSummary(prisma, userId, 7)),
  };
  __early.profile.catch(() => {}); __early.emotion.catch(() => {});
`, eol);
      return s.replace(/(\r?\n\s*\} = deps;[^\r\n]*)/, `$1${add}`);
    } },
  { name: 'use the early profile read', done: (s) => s.includes('await __early.profile'),
    apply: (s) => s.replace('userProfile = await getUserProfile(prisma, userId);', 'userProfile = await __early.profile;') },
  { name: 'use the early emotion summary', done: (s) => s.includes('await __early.emotion'),
    apply: (s) => s.replace('emotionSummary = await getEmotionSummary(prisma, userId, 7);', 'emotionSummary = await __early.emotion;') },
  { name: 'emotion log write no longer blocks the reply', done: (s) => /Promise\.resolve\(writeEmotionLog/.test(s),
    apply: (s) => s.replace(/await writeEmotionLog\(prisma, (\{[^}]*\})\);/, `Promise.resolve(writeEmotionLog(prisma, $1)).catch((e) => console.warn('⚠️ EmotionLog write skipped/error:', e?.message || e));   // ${MARK}`) },
  { name: 'start memory lookup early', done: (s) => s.includes('__early.facts'),
    apply: (s, eol) => {
      const m = s.match(/await getRelevantFacts\((\{[\s\S]*?\})\);/);
      if (!m || /userProfile|userEmotion|\bctx\b|policy|emotionSummary|responseInstruction|baseSystemPrompt/.test(m[1])) return null;
      const args = m[1];
      let out = s.replace(/(__early\.profile\.catch[^\r\n]*)/, `$1${eol}  if (prisma && userId && !isTrivialGreeting) {${eol}    __early.facts = Promise.resolve().then(() => getRelevantFacts(${args}));${eol}    __early.summary = Promise.resolve().then(() => loadProfileSummary(prisma, userId));${eol}    __early.facts.catch(() => {}); __early.summary.catch(() => {});${eol}  }`);
      out = out.replace(m[0], `await (__early.facts || getRelevantFacts(${args}));`);
      out = out.replace('await loadProfileSummary(prisma, userId);', 'await (__early.summary || loadProfileSummary(prisma, userId));');
      return out;
    } },
]);

// ───────── server.js: faster voiceRunTurn + warm-up + timing line ─────────
const NEW_TURN = `// ${MARK}: remember the user + conversation lookup (two database round trips) so later turns skip them
const voicePrep = new Map();   // "userId|conversationId" → { p: Promise<{conversation, convId}>, at }
const voiceUserSeen = new Map();
function voicePrepare(userId, conversationId) {
  const key = userId + '|' + (conversationId || '');
  const hit = voicePrep.get(key);
  if (hit && Date.now() - hit.at < 10 * 60 * 1000) return hit.p;
  const p = (async () => {
    const seen = voiceUserSeen.get(userId);
    if (!seen || Date.now() - seen > 30 * 60 * 1000) { await ensureGuestUser(userId); voiceUserSeen.set(userId, Date.now()); }
    const conversation = await resolveConversation(prisma, userId, conversationId);
    const rec = { conversation, convId: conversation.id };
    voicePrep.set(userId + '|' + conversation.id, { p: Promise.resolve(rec), at: Date.now() });
    return rec;
  })();
  voicePrep.set(key, { p, at: Date.now() });
  p.catch(() => voicePrep.delete(key));
  if (voicePrep.size > 300) voicePrep.delete(voicePrep.keys().next().value);
  return p;
}
// called the moment the socket logs in, while the microphone is still opening
async function voiceWarm({ userId, conversationId }) {
  try { await Promise.all([voicePrepare(userId, conversationId), prisma.$queryRaw\`SELECT 1\`]); } catch { /* the turn will retry */ }
}

async function voiceRunTurn({ userId, text, conversationId, lang, onToken }) {
  return runWithTiming(async (tm) => {
    try {
      const clean = String(text || '').trim();
      const lower = clean.toLowerCase();
      let conversation, convId;
      try { ({ conversation, convId } = await voicePrepare(userId, conversationId)); }
      catch (convErr) { console.warn('[voice] conversation resolve failed (non-fatal):', convErr.message); }
      markTiming('conv_ready');
      noteUserReplyForProactive(userId, clean);
      const skillResult = await runSkillCandidates(clean, lower, userId);
      markTiming('skills_done');
      if (skillResult) {
        onToken(skillResult.said);
        await persistSkillTurn(userId, clean, skillResult.said, convId);
        return { said: skillResult.said, conversationId: convId };
      }
      markTiming('flow_start');
      const r = await runBrainFlow(userId, clean, null, { onToken, expertMode: false, conversationId: convId, conversation, lang: lang || null, voice: true });
      return { said: r.said, conversationId: convId };
    } finally {
      console.log('[voice-timing] ' + timingLine(tm));
    }
  });
}

`;
patch('server.js', [
  { name: 'import timing', done: (s) => s.includes('voice/timing.js'),
    apply: (s, eol) => s.replace(/(import \{ attachVoiceGateway \} from '\.\/lib\/voice\/gateway\.js';[^\r\n]*)/, `$1${eol}import { runWithTiming, markTiming, timingLine } from './lib/voice/timing.js';   // ${MARK}`) },
  { name: 'faster voiceRunTurn + warm-up', done: (s) => s.includes('async function voiceWarm'),
    apply: (s, eol) => {
      const a = s.indexOf('async function voiceRunTurn');
      const b = s.indexOf('// The person cut SHERZ off');
      if (a < 0 || b < a) return null;
      return s.slice(0, a) + toEol(NEW_TURN, eol) + s.slice(b);
    } },
  { name: 'gateway gets the warm-up hook', done: (s) => s.includes('warm: voiceWarm'),
    apply: (s) => s.replace('onInterrupted: voiceOnInterrupted });', 'onInterrupted: voiceOnInterrupted, warm: voiceWarm });') },
]);

if (failed) { console.error(`\n${failed} step(s) could not be applied — send me the ✗ lines above.`); process.exit(1); }
console.log('\nDone. Restart the server. Each spoken turn now prints a [voice-timing] line in the server console.');
