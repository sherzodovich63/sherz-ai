#!/usr/bin/env node
// apply_voice_clone.mjs — adds the custom-voice feature. Run from the project root:  node apply_voice_clone.mjs
// Then:  npx prisma db push   &&   npx prisma generate   and restart the server.
// Needs the voice gateway patch already applied. Idempotent, keeps line endings, writes .bak-clone backups.
import fs from 'node:fs';

const MARK = 'voice-clone';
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
  if (changed) { fs.writeFileSync(file + '.bak-clone', fs.readFileSync(file)); fs.writeFileSync(file, src); }
}

// ───────── prisma model ─────────
{
  const file = 'prisma/schema.prisma';
  const model = fs.readFileSync(new URL('./prisma/VoiceClone.prisma.txt', import.meta.url), 'utf8').trim();
  let schema = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
  if (schema === null) { console.error('✗ prisma/schema.prisma not found'); failed++; }
  else if (/^model\s+VoiceClone\s*\{/m.test(schema)) console.log('· prisma/schema.prisma: VoiceClone — already there');
  else { fs.writeFileSync(file + '.bak-clone', schema); fs.writeFileSync(file, schema.replace(/\s*$/, '\n\n') + model + '\n'); console.log('✓ prisma/schema.prisma: added model VoiceClone'); }
}

// ───────── server.js ─────────
const WIRING = `
// ───────── Custom voice (ElevenLabs instant clone) — ${MARK} ─────────
// one clone per person and per network address; the recording is never stored; the voice id never leaves the server
const voiceClone = createVoiceCloneService({
  store: prismaVoiceCloneStore(prisma),
  eleven: process.env.ELEVENLABS_API_KEY ? createElevenVoices({ apiKey: process.env.ELEVENLABS_API_KEY }) : null,
  secret: process.env.VOICE_CLONE_IP_SECRET || process.env.JWT_SECRET,
});
app.use('/api/voice-clone', voiceCloneRouter({ service: voiceClone, upload, verifyToken: voiceVerifyToken }));
`;
patch('server.js', [
  { name: 'imports', done: (s) => s.includes('routes/voiceClone.js'),
    apply: (s, eol) => s.replace(/(import \{ attachVoiceGateway \} from '\.\/lib\/voice\/gateway\.js';[^\r\n]*)/,
      `$1${eol}import { voiceCloneRouter } from './routes/voiceClone.js';   // ${MARK}${eol}import { createVoiceCloneService, prismaVoiceCloneStore } from './lib/voiceClone/service.js';   // ${MARK}${eol}import { createElevenVoices } from './lib/voiceClone/eleven.js';   // ${MARK}`) },
  { name: 'service + /api/voice-clone routes', done: (s) => s.includes('createVoiceCloneService({'),
    apply: (s, eol) => {
      const anchor = '// ───────── 404 & error handler ─────────';
      return s.includes(anchor) ? s.replace(anchor, toEol(WIRING, eol) + eol + anchor) : null;
    } },
  { name: 'live voice speaks with the person\'s clone', done: (s) => s.includes('getVoice: (uid) =>'),
    apply: (s) => s.replace(/(attachVoiceGateway\(voiceHttpServer, \{[^}]*?)( \}\);)/, '$1, getVoice: (uid) => voiceClone.voiceFor(uid)$2') },
]);

if (failed) { console.error(`\n${failed} step(s) could not be applied — send me the ✗ lines above.`); process.exit(1); }
console.log('\nDone. Now run:  npx prisma db push   then   npx prisma generate   then restart the server.');
