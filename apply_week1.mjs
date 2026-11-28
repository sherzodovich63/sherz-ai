#!/usr/bin/env node
// apply_week1.mjs — the Week-1 backend patches in ONE pass. Run from the project root:   node apply_week1.mjs          (add --dry to only show what it would change)
//   1. IPv6 rate-limit fix (ERR_ERL_KEY_GEN_IPV6): every express-rate-limit limiter in server.js, routes/, middleware/, lib/ gets a keyGenerator built on ipKeyGenerator()
//   2. POST /api/facts: the memory is saved for the SIGNED-IN person, never for a userId taken from the request body
//   3. voice gateway: passes getVocab (the person's own words) so personal-word correction works in voice
//   4. prisma/schema.prisma: adds the 5 missing models (AgentAction, UserPattern, AgentRun, AgentSettings, HelperDevice) — then YOU run: npx prisma db push && npx prisma generate
// Idempotent, keeps line endings, writes <file>.bak-week1 before the first change of each file.
import fs from 'node:fs';
import path from 'node:path';

const DRY = process.argv.includes('--dry');
const ROOT = process.cwd();
const report = { changed: [], same: [], manual: [] };

function read(f) { return fs.readFileSync(f, 'utf8'); }
function save(f, before, after, note) {
  if (before === after) { report.same.push(`${f}: ${note} — already applied`); return false; }
  if (!DRY) { if (!fs.existsSync(f + '.bak-week1')) fs.writeFileSync(f + '.bak-week1', before); fs.writeFileSync(f, after); }
  report.changed.push(`${f}: ${note}`); return true;
}

// ───────────────────────── 1. rate limit ─────────────────────────
// index of the bracket that closes the one at `open` (skips strings, template literals and comments)
function matchClose(s, open) {
  const pair = { '{': '}', '(': ')', '[': ']' }[s[open]]; const o = s[open]; let depth = 0;
  for (let i = open; i < s.length; i++) {
    const c = s[i];
    if (c === '/' && s[i + 1] === '/') { while (i < s.length && s[i] !== '\n') i++; continue; }
    if (c === '/' && s[i + 1] === '*') { i = s.indexOf('*/', i + 2); if (i < 0) return -1; i++; continue; }
    if (c === '"' || c === "'") { for (i++; i < s.length && s[i] !== c; i++) if (s[i] === '\\') i++; continue; }
    if (c === '`') { for (i++; i < s.length && s[i] !== '`'; i++) { if (s[i] === '\\') i++; else if (s[i] === '$' && s[i + 1] === '{') { const e = matchClose(s, i + 1); if (e < 0) return -1; i = e; } } continue; }
    if (c === o) depth++;
    else if (c === pair) { depth--; if (depth === 0) return i; }
  }
  return -1;
}
// is `idx` (inside the object text `obj`) at depth 1 — i.e. a property of the options object itself, not of a nested one
function topLevelIndex(obj, rx) {
  let m; const re = new RegExp(rx.source, rx.flags.includes('g') ? rx.flags : rx.flags + 'g');
  while ((m = re.exec(obj))) {
    let depth = 0, ok = true;
    for (let i = 0; i < m.index; i++) {
      const c = obj[i];
      if (c === '/' && obj[i + 1] === '/') { while (i < m.index && obj[i] !== '\n') i++; continue; }
      if (c === '"' || c === "'") { for (i++; i < m.index && obj[i] !== c; i++) if (obj[i] === '\\') i++; continue; }
      if (c === '`') { const e = matchClose(obj, i); i = e < 0 ? m.index : e; continue; }
      if (c === '{' || c === '(' || c === '[') depth++; else if (c === '}' || c === ')' || c === ']') depth--;
    }
    if (depth === 1) return m.index;
  }
  return -1;
}

function patchRateLimit(file) {
  const eol0 = read(file); if (!eol0.includes('express-rate-limit')) return;
  const eol = eol0.includes('\r\n') ? '\r\n' : '\n';
  let src = eol0, names = new Set();
  // ── imports: find the local name(s) of rateLimit and make sure ipKeyGenerator is imported
  const impRx = /import\s+([^;]*?)\s+from\s+(['"])express-rate-limit\2;?/;
  const im = impRx.exec(src);
  if (im) {
    const clause = im[1]; let newClause = clause;
    const def = /^([A-Za-z_$][\w$]*)\s*(?:,|$)/.exec(clause); if (def) names.add(def[1]);
    const brace = /\{([^}]*)\}/.exec(clause);
    if (brace) for (const part of brace[1].split(',')) { const m = /^\s*rateLimit(?:\s+as\s+([\w$]+))?\s*$/.exec(part); if (m) names.add(m[1] || 'rateLimit'); }
    if (!/\bipKeyGenerator\b/.test(clause)) {
      if (brace) newClause = clause.replace(/\{([^}]*)\}/, (_, inner) => `{${inner.replace(/\s*$/, '')}${inner.trim() ? ', ' : ' '}ipKeyGenerator }`);
      else newClause = `${clause}, { ipKeyGenerator }`;
      src = src.replace(impRx, (all) => all.replace(clause, newClause));
    }
  } else {
    const rq = /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*require\(\s*['"]express-rate-limit['"]\s*\)/.exec(src);
    if (rq) { names.add(rq[1]); if (!/\bipKeyGenerator\b/.test(src)) src = src.replace(rq[0], `${rq[0]}${eol}const { ipKeyGenerator } = require('express-rate-limit');`); }
  }
  if (!names.size) { report.manual.push(`${file}: mentions express-rate-limit but no rateLimit import found — check by hand`); return; }

  // ── every call: name({ ... })  — walk from the end so earlier offsets stay valid
  const calls = [];
  for (const n of names) { const rx = new RegExp(`(?<![\\w$.])${n.replace(/\$/g, '\\$')}\\s*\\(`, 'g'); let m; while ((m = rx.exec(src))) calls.push({ at: m.index, open: m.index + m[0].length - 1 }); }
  calls.sort((a, b) => b.at - a.at);
  const line = (i) => src.slice(0, i).split('\n').length;
  let injected = 0, fixed = 0;
  for (const c of calls) {
    let i = c.open + 1; while (/\s/.test(src[i] || '')) i++;
    if (src[i] !== '{') { report.manual.push(`${file}:${line(c.at)}: rateLimit(...) is not given an options object literal — add keyGenerator there by hand`); continue; }
    const end = matchClose(src, i); if (end < 0) { report.manual.push(`${file}:${line(c.at)}: could not read this limiter`); continue; }
    const obj = src.slice(i, end + 1);
    const kg = topLevelIndex(obj, /\bkeyGenerator\s*:/);
    if (kg < 0) {
      const ins = ` keyGenerator: (req) => (req.user?.id ? \`u:\${req.user.id}\` : ipKeyGenerator(req.ip)),`;   // signed-in → by person, otherwise by IP (IPv6 grouped into a /56)
      const multiline = /^\{[ \t]*\r?\n/.test(obj);
      if (multiline) { const indent = /\n([ \t]*)\S/.exec(obj)[1]; src = src.slice(0, i + 1) + eol + indent + ins.trim() + src.slice(i + 1); }
      else src = src.slice(0, i + 1) + ins + src.slice(i + 1);
      injected++;
    } else {
      // keyGenerator exists: the warning comes from a bare req.ip in it
      const from = i + kg; const rest = obj.slice(kg);
      const stop = (() => { const nx = rest.search(/,\s*\r?\n\s*[A-Za-z_$][\w$]*\s*:/); return nx < 0 ? rest.length : nx; })();
      const prop = rest.slice(0, stop);
      if (/ipKeyGenerator\s*\(/.test(prop)) continue;
      const pm = /keyGenerator\s*:\s*(?:async\s*)?\(?\s*([A-Za-z_$][\w$]*)/.exec(prop); const p = pm ? pm[1] : 'req';
      const ipRx = new RegExp(`\\b${p}\\.ip\\b`, 'g');
      if (ipRx.test(prop)) { const np = prop.replace(new RegExp(`\\b${p}\\.ip\\b`, 'g'), `ipKeyGenerator(${p}.ip)`); src = src.slice(0, from) + np + src.slice(from + prop.length); fixed++; }
      else report.manual.push(`${file}:${line(from)}: custom keyGenerator without req.ip (${prop.replace(/\s+/g, ' ').slice(0, 90)}…) — if it builds a key from an IP, wrap that IP in ipKeyGenerator(...)`);
    }
  }
  save(file, eol0, src, `rate limit: ${injected} keyGenerator added, ${fixed} fixed`);
}

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out); else if (/\.(m?js|cjs)$/.test(e.name) && !/\.bak/.test(e.name)) out.push(p);
  }
  return out;
}
const files = ['server.js', ...['routes', 'middleware', 'lib', 'brain', 'proactive', 'helper'].flatMap((d) => walk(d))].filter((f) => fs.existsSync(f));
for (const f of files) patchRateLimit(f);
try {
  const v = JSON.parse(read('node_modules/express-rate-limit/package.json')).version;
  const [a, b, c] = v.split('.').map(Number);
  if (!(a >= 8 || (a === 7 && (b > 5 || (b === 5 && c >= 1))))) report.manual.push(`express-rate-limit is ${v}: ipKeyGenerator needs 7.5.1 or newer → run: npm i express-rate-limit@latest`);
} catch { report.manual.push('could not read node_modules/express-rate-limit/package.json — make sure the package is installed (npm i express-rate-limit@latest)'); }

// ───────────────────────── 2 + 3. server.js ─────────────────────────
if (fs.existsSync('server.js')) {
  const f = 'server.js'; const before = read(f); let s = before; const eol = s.includes('\r\n') ? '\r\n' : '\n';
  if (!s.includes('// facts-ownership: the signed-in person')) {
    const a = /const \{ userId = req\.user\?\.id \|\| 'unknown', key, value, type = null, time = null, rating = null \} = it \|\| \{\};[^\r\n]*/;
    if (a.test(s)) s = s.replace(a, [
      "const { key, value, type = null, time = null, rating = null } = it || {};",
      "        const userId = req.user?.id || (!isProd ? (it && it.userId) || 'unknown' : null);   // facts-ownership: the signed-in person, never a userId taken from the body",
      "        if (!userId) return res.status(403).json({ error: 'Forbidden' });",
    ].join(eol));
    else report.manual.push("server.js: POST /api/facts (no-database branch) not in the expected shape — send me the handler");
    const b = /const \{ userId, key, value \} = it \|\| \{\};\s*\r?\n(\s*)if \(!userId \|\| !key \|\| !value\) return res\.status\(400\)\.json\(\{ error: 'userId, key, value required' \}\);/;
    const bm = b.exec(s);
    if (bm) s = s.replace(b, [
      "const { key, value } = it || {};",
      `${bm[1]}const userId = req.user?.id || (!isProd ? it?.userId : null);   // facts-ownership: the signed-in person, never a userId taken from the body`,
      `${bm[1]}if (req.user?.id && it?.userId && it.userId !== req.user.id) return res.status(403).json({ error: 'Forbidden' });`,
      `${bm[1]}if (!userId || !key || !value) return res.status(400).json({ error: 'userId, key, value required' });`,
    ].join(eol));
    else report.manual.push("server.js: POST /api/facts (database branch) not in the expected shape — send me the handler");
    const c = /(\r?\n\s*)userId: it\.userId,(\r?\n\s*key: it\.key,)/;
    if (c.test(s)) s = s.replace(c, '$1userId,$2');
    else if (!/userId,\s*\r?\n\s*key: it\.key,/.test(s)) report.manual.push("server.js: POST /api/facts create call still uses it.userId — change it to userId");
  }
  const g = /attachVoiceGateway\(([^)]*?)warm: voiceWarm \}\)/;
  if (g.test(s) && !/attachVoiceGateway\([^)]*getVocab/.test(s)) s = s.replace(g, (all, pre) => `attachVoiceGateway(${pre}warm: voiceWarm, getVocab: (uid) => (typeof sttVocab === 'function' ? sttVocab(uid) : '') })`);
  else if (!/attachVoiceGateway\([^)]*getVocab/.test(s)) report.manual.push('server.js: attachVoiceGateway(...) call not in the expected shape — add  getVocab: (uid) => sttVocab(uid)  to its options');
  save(f, before, s, 'facts ownership + voice getVocab');
} else report.manual.push('server.js not found — run from the project root');

// ───────────────────────── 4. prisma models ─────────────────────────
const MODELS = {
  AgentAction: `model AgentAction {
  id             String   @id @default(cuid())
  userId         String
  conversationId String?
  title          String   @default("Plan")
  source         String   @default("user")
  plan           Json
  planHash       String
  risk           Json?
  status         String   @default("pending")
  result         Json?
  history        Json     @default("[]")
  createdAt      DateTime @default(now())
  updatedAt      DateTime @updatedAt

  @@index([userId, status])
  @@index([userId, createdAt])
}`,
  UserPattern: `model UserPattern {
  id         String    @id @default(cuid())
  userId     String
  signature  String
  tool       String
  dir        String?
  ext        String?
  approvals  Int       @default(0)
  rejections Int       @default(0)
  edits      Int       @default(0)
  preferred  Int       @default(0)
  corrected  Int       @default(0)
  failures   Int       @default(0)
  lastArgs   Json?
  redirectTo String?
  lastUsedAt DateTime?
  createdAt  DateTime  @default(now())
  updatedAt  DateTime  @updatedAt

  @@unique([userId, signature])
  @@index([userId, updatedAt])
}`,
  AgentRun: `model AgentRun {
  id             String   @id @default(cuid())
  userId         String
  conversationId String?
  goal           String   @default("")
  status         String   @default("active")
  stats          Json     @default("{}")
  tainted        Boolean  @default(false)
  nextHint       String?
  digest         Json     @default("[]")
  lastActionId   String?
  pendingConsent String?
  createdAt      DateTime @default(now())
  updatedAt      DateTime @updatedAt

  @@index([userId, conversationId, status])
  @@index([userId, lastActionId])
}`,
  AgentSettings: `model AgentSettings {
  userId         String   @id
  consentFolders Json     @default("[]")
  autonomy       Json     @default("{}")
  prefs          Json     @default("{}")
  updatedAt      DateTime @updatedAt
}`,
  HelperDevice: `model HelperDevice {
  id         String    @id @default(cuid())
  userId     String
  name       String    @default("my computer")
  tokenHash  String    @unique
  lastSeenAt DateTime?
  revokedAt  DateTime?
  createdAt  DateTime  @default(now())

  @@index([userId])
}`,
};
const schemaFile = 'prisma/schema.prisma';
if (fs.existsSync(schemaFile)) {
  const before = read(schemaFile); const eol = before.includes('\r\n') ? '\r\n' : '\n';
  const add = Object.entries(MODELS).filter(([name]) => !new RegExp(`^model\\s+${name}\\s*\\{`, 'mi').test(before)).map(([, m]) => m);
  if (add.length) save(schemaFile, before, before.replace(/\s*$/, '') + eol + eol + '// ── agent + helper tables (week 1) ──' + eol + add.join(eol + eol).replace(/\n/g, eol) + eol, `${add.length} model(s) added`);
  else report.same.push(`${schemaFile}: agent/helper models — already there`);
} else report.manual.push('prisma/schema.prisma not found');

// ───────────────────────── report ─────────────────────────
console.log(DRY ? '— DRY RUN, nothing written —' : '');
for (const l of report.changed) console.log('✓ ' + l);
for (const l of report.same) console.log('· ' + l);
for (const l of report.manual) console.log('! ' + l);
if (!report.changed.length && !report.manual.length) console.log('Nothing to do.');
if (report.changed.some((l) => l.startsWith('prisma/'))) console.log('\nNext:  npx prisma db push   then   npx prisma generate   then restart  npm run dev');
if (report.changed.some((l) => l.includes('rate limit'))) console.log('Rate limits: restart the server — the ERR_ERL_KEY_GEN_IPV6 warnings must be gone from the start-up log.');
