#!/usr/bin/env node
// check_voice_install.mjs — tells you exactly what is missing for live voice / wake word / custom voice.
// Run from the project root:   node check_voice_install.mjs            (files + patches)
//                              node check_voice_install.mjs http://localhost:3000     (also asks the running server)
import fs from 'node:fs';
const base = process.argv[2] ? process.argv[2].replace(/\/$/, '') : null;
let bad = 0;
const ok = (m) => console.log('  ✓ ' + m);
const no = (m, fix) => { bad++; console.log('  ✗ ' + m + (fix ? '\n      → ' + fix : '')); };
const read = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null);

console.log('\n1) Files');
const FILES = ['public/voice-mode.js', 'public/voice-worklet.js', 'public/wake-word.js', 'public/wake-match.js', 'public/voice-clone.js', 'public/sherz-icon.svg',
  'lib/voice/gateway.js', 'lib/voice/protocol.js', 'lib/voice/text.js', 'lib/voice/tts.js', 'lib/voice/timing.js', 'lib/voice/engines/pipeline.js', 'lib/voice/engines/index.js',
  'lib/voice/scribeRealtime.js', 'lib/voice/speaker.js', 'lib/voice/metrics.js', 'lib/voiceClone/service.js', 'lib/voiceClone/eleven.js', 'routes/voiceClone.js', 'brain/voiceStyle.js'];
for (const f of FILES) fs.existsSync(f) ? ok(f) : no(f + ' is missing', 'unzip sherz-voice-complete.zip over the project folder (it contains every voice file)');

console.log('\n2) Patches inside your own files');
const server = read('server.js') || '', brain = read('brain/brain.js') || '', ctx = read('brain/systemContext.js') || '', html = read('public/index.html') || '', schema = read('prisma/schema.prisma') || '';
const need = (cond, label, fix) => (cond ? ok(label) : no(label, fix));
need(server.includes('attachVoiceGateway(voiceHttpServer'), 'server.js: live voice gateway attached', 'node apply_voice_gateway.mjs');
need(server.includes('async function voiceWarm'), 'server.js: speed patch', 'node apply_voice_speed.mjs');
need(server.includes('createVoiceCloneService({'), 'server.js: /api/voice-clone routes', 'node apply_voice_clone.mjs');
need(server.includes('getVoice: (uid) =>'), 'server.js: live voice uses the cloned voice', 'node apply_voice_clone.mjs');
need(brain.includes('withVoiceStyle'), 'brain/brain.js: spoken style', 'node apply_voice_gateway.mjs');
need(brain.includes("markTiming('first_token')"), 'brain/brain.js: timing marks', 'node apply_voice_speed.mjs');
need(ctx.includes('__early'), 'brain/systemContext.js: parallel reads', 'node apply_voice_speed.mjs');
need(/model\s+VoiceClone\s*\{/.test(schema), 'prisma/schema.prisma: VoiceClone model', 'node apply_voice_clone.mjs  then  npx prisma db push  &&  npx prisma generate');
for (const s of ['wake-match.js', 'wake-word.js', 'voice-mode.js', 'voice-clone.js']) need(html.includes(`/${s}`), `index.html loads /${s}`, 'unzip sherz-voice-complete.zip (it replaces public/index.html)');
need(fs.existsSync('node_modules/ws'), 'npm package "ws" installed', 'npm i ws');

console.log('\n3) Settings (.env — values are never printed)');
const env = read('.env') || '';
for (const k of ['ELEVENLABS_API_KEY', 'JWT_SECRET']) need(new RegExp(`^\\s*${k}\\s*=\\s*\\S+`, 'm').test(env) || !!process.env[k], `${k} is set`, `add ${k}=... to .env`);

if (base) {
  console.log(`\n4) The running server (${base})`);
  const get = async (p, init) => { try { const r = await fetch(base + p, init); return { status: r.status, type: r.headers.get('content-type') || '' }; } catch (e) { return { err: e.message }; } };
  for (const f of ['voice-mode.js', 'voice-worklet.js', 'wake-word.js', 'wake-match.js', 'voice-clone.js', 'sherz-icon.svg']) {
    const r = await get('/' + f);
    if (r.err) { no('cannot reach the server: ' + r.err, 'start it:  node server.js'); break; }
    need(r.status === 200 && !/json/.test(r.type), `GET /${f} → ${r.status} ${r.type}`, r.status === 404 ? `public/${f} is not on disk — unzip sherz-voice-complete.zip` : 'restart the server');
  }
  const c = await get('/api/voice-clone/status');
  need(c.status === 401 || c.status === 403 || c.status === 200, `GET /api/voice-clone/status → ${c.status ?? c.err} (401 = the route exists and wants a login)`, 'node apply_voice_clone.mjs, then RESTART the server');
}
console.log(bad ? `\n${bad} problem(s). Fix the ✗ lines top to bottom, restart the server, hard-refresh the page (Ctrl+Shift+R), run this again.\n` : '\nEverything is in place. Restart the server and hard-refresh (Ctrl+Shift+R).\n');
process.exit(bad ? 1 : 0);
