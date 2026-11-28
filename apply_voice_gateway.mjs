#!/usr/bin/env node
// apply_voice_gateway.mjs — wires the real-time voice gateway into SHERZ. Run from the project root:  node apply_voice_gateway.mjs
// Surgical + idempotent (safe to run twice). Touches only: server.js, brain/brain.js. Keeps each file's line endings.
import fs from 'node:fs';

const MARK = 'voice-gateway';
let failed = 0;
const eolOf = (s) => (s.includes('\r\n') ? '\r\n' : '\n');
const toEol = (text, eol) => text.replace(/\r?\n/g, eol);

function patch(file, steps) {
  if (!fs.existsSync(file)) { console.error(`✗ ${file} not found (run this from the project root)`); failed++; return; }
  let src = fs.readFileSync(file, 'utf8');
  const eol = eolOf(src);
  let changed = 0;
  for (const st of steps) {
    if (st.done(src)) { console.log(`· ${file}: ${st.name} — already applied`); continue; }
    const out = st.apply(src, eol);
    if (!out || out === src) { console.error(`✗ ${file}: ${st.name} — anchor not found, nothing changed for this step`); failed++; continue; }
    src = out; changed++; console.log(`✓ ${file}: ${st.name}`);
  }
  if (changed) { fs.writeFileSync(file + '.bak-voice', fs.readFileSync(file)); fs.writeFileSync(file, src); }
}

// ───────── brain/brain.js: a `voice` flag → spoken style (+ optional faster model) ─────────
patch('brain/brain.js', [
  { name: 'import voiceStyle', done: (s) => s.includes('voiceStyle.js'),
    apply: (s, eol) => s.replace(/(import \{ withLanguage \} from '\.\.\/lib\/locale\.js';)/, `$1${eol}import { withVoiceStyle } from './voiceStyle.js';   // ${MARK}`) },
  { name: 'runBrain accepts voice', done: (s) => /runBrain\(\{[^}]*voice = false/.test(s),
    apply: (s) => s.replace(/(export async function runBrain\(\{[^}]*?lang = null)( \}\))/, '$1, voice = false$2') },
  { name: 'spoken style in the system prompt', done: (s) => s.includes('withVoiceStyle(withLanguage(systemPrompt, lang), voice)'),
    apply: (s) => s.replace("{ role: 'system', content: withLanguage(systemPrompt, lang) },", "{ role: 'system', content: withVoiceStyle(withLanguage(systemPrompt, lang), voice) },") },
  { name: 'optional SHERZ_VOICE_MODEL', done: (s) => s.includes('SHERZ_VOICE_MODEL'),
    apply: (s) => s.replace(/const selectedModel = workMode\r?\n(\s*)\? workModelName\(\)/, (m, ind) => `const selectedModel = (voice && process.env.SHERZ_VOICE_MODEL)   // ${MARK}: a faster model just for spoken turns (optional)\n${ind}? process.env.SHERZ_VOICE_MODEL\n${ind}: workMode\n${ind}? workModelName()`) },
]);

// ───────── server.js ─────────
const WIRING = `
// ───────── Real-time voice (WebSocket /ws/voice) — ${MARK} ─────────
// One spoken turn = the same brain as /api/chat-stream (persona, memory, skills, safety, saving), with a spoken reply style.
async function voiceRunTurn({ userId, text, conversationId, lang, onToken }) {
  const clean = String(text || '').trim();
  const lower = clean.toLowerCase();
  let conversation, convId;
  try { await ensureGuestUser(userId); conversation = await resolveConversation(prisma, userId, conversationId); convId = conversation.id; }
  catch (convErr) { console.warn('[voice] conversation resolve failed (non-fatal):', convErr.message); }
  noteUserReplyForProactive(userId, clean);
  const skillResult = await runSkillCandidates(clean, lower, userId);
  if (skillResult) {
    onToken(skillResult.said);
    await persistSkillTurn(userId, clean, skillResult.said, convId);
    return { said: skillResult.said, conversationId: convId };
  }
  const r = await runBrainFlow(userId, clean, null, { onToken, expertMode: false, conversationId: convId, conversation, lang: lang || null, voice: true });
  return { said: r.said, conversationId: convId };
}

// The person cut SHERZ off: the saved reply becomes what they actually heard.
async function voiceOnInterrupted({ userId, conversationId, fullText, spokenText }) {
  for (let i = 0; i < 4; i++) {
    try {
      const row = await prisma.message.findFirst({
        where: { userId, role: 'assistant', text: fullText, ...(conversationId ? { conversationId } : {}) },
        orderBy: { createdAt: 'desc' }, select: { id: true },
      });
      if (row) { await prisma.message.update({ where: { id: row.id }, data: { text: spokenText } }); return; }
    } catch (e) { console.warn('[voice] could not trim the interrupted reply:', e.message); return; }
    await new Promise((r) => setTimeout(r, 300));                       // the turn may still be being saved
  }
}

function voiceVerifyToken(token) {
  try {
    if (token) { const d = jwt.verify(token, process.env.JWT_SECRET); return d?.id ? d : null; }
  } catch { /* fall through */ }
  return isProd ? null : { id: 'u1' };                                    // same dev fallback as the HTTP routes
}
`;

patch('server.js', [
  { name: 'imports', done: (s) => s.includes("lib/voice/gateway.js"),
    apply: (s, eol) => {
      const hasJwt = /import\s+jwt\s+from\s+['"]jsonwebtoken['"]/.test(s);
      const add = `import { attachVoiceGateway } from './lib/voice/gateway.js';   // ${MARK}` + (hasJwt ? '' : `${eol}import jwt from 'jsonwebtoken';   // ${MARK}`);
      const re = /(import \{ ttsRouter \} from '\.\/routes\/tts\.js';[^\r\n]*)/;
      return re.test(s) ? s.replace(re, `$1${eol}${add}`) : null;
    } },
  { name: 'voice helpers (runTurn / interrupted / token)', done: (s) => s.includes('async function voiceRunTurn'),
    apply: (s, eol) => {
      const anchor = '// ───────── 404 & error handler ─────────';
      return s.includes(anchor) ? s.replace(anchor, toEol(WIRING, eol) + eol + anchor) : null;
    } },
  { name: 'attach the gateway to the HTTP server', done: (s) => s.includes('attachVoiceGateway(voiceHttpServer'),
    apply: (s, eol) => {
      const re = /app\.listen\(PORT, '0\.0\.0\.0', \(\) => \{/;
      if (!re.test(s)) return null;
      return s.replace(re, `const voiceHttpServer = app.listen(PORT, '0.0.0.0', () => {${eol}      attachVoiceGateway(voiceHttpServer, { verifyToken: voiceVerifyToken, runTurn: voiceRunTurn, onInterrupted: voiceOnInterrupted });   // ${MARK}`);
    } },
]);

// the page's security policy must allow the live-voice WebSocket (https: alone does not cover wss: everywhere)
patch('server.js', [
  { name: 'CSP allows wss:', done: (s) => /"connect-src": \[[^\]]*"wss:"/.test(s),
    apply: (s) => s.replace(/"connect-src": \[("'self'", "https:", "http:")\]/, '"connect-src": [$1, "wss:", "ws:"]') },
]);

// brain flow: pass `voice` through to runBrain (tolerant: works with or without `lang` / `onProgress` in the signature)
patch('server.js', [
  { name: 'runBrainFlow accepts voice', done: (s) => /async function runBrainFlow\([^)]*\{[^}]*\bvoice = false/.test(s),
    apply: (s) => s.replace(/(async function runBrainFlow\(userId, clean, image, \{[^}]*?)( \} = \{\}\) \{)/, '$1, voice = false$2') },
  { name: 'runBrainFlow passes voice to runBrain', done: (s) => /await runBrain\(\{[^}]*\bvoice\b[^}]*\}\)/.test(s),
    apply: (s) => s.replace(/(await runBrain\(\{ userId, messages, prisma, image: image \?\? null, onToken, workMode(?:, lang)?) \}\)/, '$1, voice })') },
]);

if (failed) { console.error(`\n${failed} step(s) could not be applied — send me the error lines above.`); process.exit(1); }
console.log('\nDone. Install the socket library once:  npm i ws     then restart the server.');
