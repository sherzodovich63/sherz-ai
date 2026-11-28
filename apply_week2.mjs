#!/usr/bin/env node
// apply_week2.mjs — voice latency, backend side. Run from the project root:   node apply_week2.mjs   (add --dry to only show what it would change)
//   1. server.js  runBrainFlow: the "does this person exist" database check no longer runs ahead of the history read; it is remembered per person and runs in
//                 parallel with it (one database round trip less before the model can start)
//   2. brain/systemContext.js  voice turns: the memory search (embedding call + database) gets a time budget (VOICE_MEMORY_BUDGET_MS, default 700; 0 = no limit),
//                 and the saved profile summary is remembered for 5 minutes per person — a slow memory lookup no longer holds up the first word
//   3. brain/brain.js  hands the "this is a spoken turn" flag to systemContext
//   4. server.js  runBrainFlow forwards `lang` + `voice` to the brain when it does not yet (otherwise spoken turns lose the voice style and language rule)
// Idempotent, keeps line endings, writes <file>.bak-week2 before the first change of each file.
import fs from 'node:fs';
const DRY = process.argv.includes('--dry');
const out = { ok: [], same: [], bad: [] };

function patch(file, steps, note) {
  if (!fs.existsSync(file)) { out.bad.push(`${file}: not found (run from the project root)`); return; }
  const raw = fs.readFileSync(file, 'utf8'); const crlf = raw.includes('\r\n'); let s = raw.replace(/\r\n/g, '\n'); let changed = 0;
  for (const st of steps) {
    if (s.includes(st.done)) continue;
    const n = s.split(st.from).length - 1;
    if (n !== 1) { out.bad.push(`${file}: ${st.name} — expected the code once, found ${n}x. Send me that part of the file.`); continue; }
    s = s.replace(st.from, () => st.to); changed++;
  }
  if (!changed) { if (!out.bad.some((b) => b.startsWith(file))) out.same.push(`${file}: ${note} — already applied`); return; }
  if (!DRY) { if (!fs.existsSync(file + '.bak-week2')) fs.writeFileSync(file + '.bak-week2', raw); fs.writeFileSync(file, crlf ? s.replace(/\n/g, '\r\n') : s); }
  out.ok.push(`${file}: ${note}`);
}

// ── 1. server.js ─────────────────────────────────────────────────────────────
patch('server.js', [
  {
    name: 'ensureGuestUser in runBrainFlow',
    done: '// week2: guest check in parallel',
    from: `    // 🟢 Guest foydalanuvchini bazada tayyorlash (FK xatosini oldini olish uchun)
    await ensureGuestUser(userId);
`,
    to: `    // 🟢 Guest foydalanuvchini bazada tayyorlash (FK xatosini oldini olish uchun)
    // week2: guest check in parallel — started now, awaited just before the brain needs the user row; remembered per person after the first success
    const guestReady = __guestKnown.has(userId) ? null : ensureGuestUser(userId).then((u) => { if (u && u.createdAt) __guestKnown.add(userId); return u; });
    if (guestReady) guestReady.catch(() => {});   // never an "unhandled rejection"; the await below still reports a real failure
`,
  },
  {
    name: 'await before the brain call',
    done: 'if (guestReady) await guestReady;',
    from: `    // ✅ NEW: Expert Mode branches to runExpertTurn() here`,
    to: `    if (guestReady) await guestReady;   // week2: the user row must exist before anything below writes for this person
    // ✅ NEW: Expert Mode branches to runExpertTurn() here`,
  },
  {
    name: 'known-guests set',
    done: 'const __guestKnown = new Set();',
    from: `async function runBrainFlow(userId, clean, image,`,
    to: `const __guestKnown = new Set();   // week2: people whose user row is known to exist (no database check per turn)
async function runBrainFlow(userId, clean, image,`,
  },
], 'user-row check runs in parallel and is remembered');

// ── 1b. server.js: lang + voice must reach the brain ──────────────────────────────────────────────────────────────────────────────────
// voiceRunTurn hands `lang` and `voice: true` to runBrainFlow. A runBrainFlow that does not list them drops them silently, and then spoken turns get neither the
// voice style, the voice language rule nor the identity guards. Adds them to the signature and to the runBrain({ … }) call when they are missing.
(function forwardVoice() {
  const file = 'server.js';
  if (!fs.existsSync(file)) return;
  const raw = fs.readFileSync(file, 'utf8'); const crlf = raw.includes('\r\n'); let s = raw.replace(/\r\n/g, '\n');
  const sig = /async function runBrainFlow\(userId, clean, image, \{([^}]*)\} = \{\}\) \{/.exec(s);
  if (!sig) { out.bad.push('server.js: runBrainFlow signature not recognised — send me the line (async function runBrainFlow…) and the runBrain({ … }) call below it'); return; }
  let changed = false;
  if (!/\bvoice\b/.test(sig[1]) || !/\blang\b/.test(sig[1])) {
    const params = sig[1].replace(/\s+$/, '') + (/\blang\b/.test(sig[1]) ? '' : ', lang = null') + (/\bvoice\b/.test(sig[1]) ? '' : ', voice = false') + ' ';
    s = s.slice(0, sig.index) + sig[0].replace(sig[1], params) + s.slice(sig.index + sig[0].length); changed = true;
  }
  const start = s.indexOf('async function runBrainFlow(userId, clean, image,');
  const region = s.slice(start, start + 9000);
  const call = /(await runBrain\(\{)([^}]*?)(\}\))/.exec(region);
  if (!call) out.bad.push('server.js: the runBrain({ … }) call inside runBrainFlow was not found — send me that line');
  else if (!/\bvoice\b/.test(call[2]) || !/\blang\b/.test(call[2])) {
    const args = call[2].replace(/\s+$/, '') + (/\blang\b/.test(call[2]) ? '' : ', lang') + (/\bvoice\b/.test(call[2]) ? '' : ', voice') + ' ';
    s = s.slice(0, start) + region.replace(call[0], call[1] + args + call[3]) + s.slice(start + region.length); changed = true;
  }
  if (changed) {
    if (!DRY) { if (!fs.existsSync(file + '.bak-week2')) fs.writeFileSync(file + '.bak-week2', raw); fs.writeFileSync(file, crlf ? s.replace(/\n/g, '\r\n') : s); }
    out.ok.push('server.js: runBrainFlow now forwards lang + voice to the brain (spoken turns get the voice style and language rule)');
  } else out.same.push('server.js: lang + voice forwarding — already in place');
  try {                                                                       // and the brain itself must accept them
    const b = fs.existsSync('brain/brain.js') ? fs.readFileSync('brain/brain.js', 'utf8') : '';
    const rb = /export async function runBrain\(\{([^}]*)\}\)/.exec(b);
    if (rb && !/\bvoice\b/.test(rb[1])) out.bad.push('brain/brain.js: runBrain does not accept `voice` / `lang` — send me the runBrain( line and I will fit the patch');
  } catch { /* informational only */ }
})();

// ── 2. brain/systemContext.js (anchored on single lines that exist in every version of the file) ─────────────────────────────────────
patch('brain/systemContext.js', [
  {
    name: 'import withBudget',
    done: "import { withBudget } from '../lib/voice/timing.js';",
    from: "import { loadProfileSummary, buildProfileSummaryBlock } from '../memory/profileSummary.js';",
    to: "import { loadProfileSummary, buildProfileSummaryBlock } from '../memory/profileSummary.js';\nimport { withBudget } from '../lib/voice/timing.js';   // week2: time budget for the memory lookup in voice turns\nconst __summaryCache = new Map();   // week2: userId → { at, text } — the saved profile summary rarely changes within minutes",
  },
  {
    name: 'voice flag in the parameter list',
    done: '  voice = false,   // week2',
    from: "  workMode = null,   // { projectName, description } when the user is inside a Project → Work/Engineering mode\n  deps,",
    to: "  workMode = null,   // { projectName, description } when the user is inside a Project → Work/Engineering mode\n  voice = false,   // week2: a spoken turn → memory lookups get a time budget\n  deps,",
  },
  {
    name: 'summary cache + time budget for the early memory reads',
    done: '__summaryCache.get(userId)',
    from: "    __early.summary = Promise.resolve().then(() => loadProfileSummary(prisma, userId));",
    to: "    const __sc = voice ? __summaryCache.get(userId) : null;\n    __early.summary = (__sc && Date.now() - __sc.at < 5 * 60 * 1000)\n      ? Promise.resolve(__sc.text)\n      : Promise.resolve().then(() => loadProfileSummary(prisma, userId)).then((t) => { if (voice) __summaryCache.set(userId, { at: Date.now(), text: t }); return t; });\n    if (voice) {   // week2: a slow memory search must not hold up the first word (0 = wait as long as it takes). The result is simply left out of this reply.\n      const __ms = Number(process.env.VOICE_MEMORY_BUDGET_MS ?? 700);\n      if (__ms > 0) { __early.facts = withBudget(__early.facts, __ms, []); __early.summary = withBudget(__early.summary, __ms, ''); }\n    }",
  },
], 'voice memory lookups have a time budget');

// ── 3. brain/brain.js ────────────────────────────────────────────────────────
patch('brain/brain.js', [
  {
    name: 'pass voice to buildFullSystemContext',
    done: '    voice,   // week2\n    deps: {',
    from: "    isTrivialGreeting,\n    workMode,\n    deps: {\n      extractNameAndStyle,",
    to: "    isTrivialGreeting,\n    workMode,\n    voice,   // week2\n    deps: {\n      extractNameAndStyle,",
  },
], 'spoken-turn flag reaches the context builder');

for (const l of out.ok) console.log((DRY ? '(dry) ' : '✓ ') + l);
for (const l of out.same) console.log('· ' + l);
for (const l of out.bad) console.log('! ' + l);
if (out.ok.length && !DRY) console.log('\nRestart the server, talk a few turns, and compare the [voice-timing] lines: "flow-setup" and "memory+context" should be smaller.');
