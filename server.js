// server.js
import express from 'express';
import cors from 'cors';
import path from 'path';
import { fileURLToPath } from 'url';
import helmet from 'helmet';
import morgan from 'morgan';
import './lib/openaiCompat.js';   // GPT-6 compatibility: parameter translation + self-healing retries (SHERZ_OPENAI_COMPAT=0 turns it off)
import multer from 'multer';
import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc.js';
import tz from 'dayjs/plugin/timezone.js';
import RRuleModule from 'rrule';
import { PrismaClient } from '@prisma/client';
import cron from 'node-cron';

import registerMvpEndpoints from './mvp_endpoints.js';
import { langFromBody, langLocked } from './lib/locale.js';
import { apiLimiter } from './middleware/limits.js';
import { notFound, errorHandler } from './middleware/error.js';
import { authRequired, optionalAuth } from './middleware/auth.js';

import { runNluForMemory } from './nlu/runNluForMemory.js';          
import { maybeCompactOldMessages } from './memory/conversationCompactor.js'; // ✅ NEW
import { runSkillMilestone } from './memory/milestones.js'; // ✅ NEW
import { saveMemoryFactsForUser } from './nlu/saveMemoryFacts.js';   
import { addTodo, listTodos } from './brain/todoService.js';
import { runSkill } from './brain/skillsRouter.js';
import { runBrain, resetFriendBrainState } from './brain/brain.js'; // ✅ FIX: Wire the GPT brain
import * as killSwitch from './lib/killSwitch.js'; // ✅ Sprint 3 admin layer
import adminRouter from './routes/admin.js'; // ✅ Sprint 3 admin layer
import { spacesRouter } from './routes/spaces.js';      // ✅ Work Spaces + Skills (Phase 4)
import { createWebPush } from './lib/webPush.js';                  // notifications while the app is closed (Web Push)
import { pushRouter } from './routes/push.js';
import { setPushNotifier } from './proactive/proactiveRunner.js';
import { sttRouter } from './routes/stt.js';                      // voice → text: provider choice, Uzbek script fix, fallback
import { loadWorkMode, setSolutionsProvider } from './lib/spaces.js';
import { createSharedSolutions } from './lib/sharedSolutions.js';          // opt-in shared learning (Work Space roles)
import { createSolutionsRuntime } from './lib/solutionsRuntime.js';
import { solutionsRouter } from './routes/solutions.js';
import { wantsDocFile } from './lib/docs/intent.js';
import { docFollowUpRequest, hasFakeFileLink, stripFakeFileLinks, hasFileCreationClaim, FILE_NOT_CREATED_NOTE } from './lib/docs/followup.js';
import { filesRouter } from './routes/files.js';        // ✅ Excel/Word files (Phase 5)
import { greetingRouter } from './routes/greeting.js';   // ✅ fresh, curious opening line for an empty chat
import { createGreetingService, detectLang as detectMsgLang } from './lib/greeting.js';
import { createCompanion, setCompanion } from './lib/companionGrowth.js';   // Living Companion: growth stage, personality balance, taught behaviors
import { companionRouter } from './routes/companion.js';
import { setFileStore, prismaFileStore } from './lib/docs/store.js';
import { recordDecision as skillDecision } from './lib/skills.js';
import { agentRouter, makeGate, makeTrust, makeRuns, makeConsent, makeAutonomy, makeConventions } from './routes/agent.js'; // ✅ Agent Approval Gate (Phase 1)
import { helperRouter, makeHub } from './routes/helper.js'; // ✅ Helper program (files on the user's computer)
import { warnIfAdminMisconfigured, adminRequired } from './middleware/adminAuth.js'; // ✅ Sprint 3 admin layer
import { runExpertTurn } from './brain/expertTurn.js'; // ✅ NEW: Expert Mode tool-calling loop
import { openai } from './llm/openaiClient.js'; // ✅ FIX: was referenced (search.qa synthesis) but never imported — latent ReferenceError
import { startProactiveRunner } from './proactive/proactiveRunner.js';
import { recordReplyToLastProactive } from './proactive/proactiveFeedback.js'; // ✅ Reply tracking: was never called anywhere
import { streamRoute, streamTicketRoute } from './routes/stream.js';
import { ssePushToUser } from './realtime/sseHub.js';
import { runDueReminders, toDb, fromDb, whereToDb } from './lib/reminders.js';
import { parseReminderRequest, reminderConfirmation, reminderFailure } from './lib/reminderParse.js';
import { authRouter }  from './routes/auth.js';
import { accountRouter } from './routes/account.js';
import { initSecurity, isSessionRevoked } from './lib/security.js';
import { ttsRouter, setVoiceResolver } from './routes/tts.js';
import { attachVoiceGateway } from './lib/voice/gateway.js';   // voice-gateway
import { screenMode, pointsAtSomething, isOldStart } from './lib/screenAsk.js';   // SHERZ asks to see the screen when it needs to
import { controlRoute, controlDoneRoute } from './lib/controlStep.js';   // mouse and keyboard in one window: the next step (each one is approved in the desktop app)
import { voiceCloneRouter } from './routes/voiceClone.js';   // voice-clone
import { createVoiceCloneService, prismaVoiceCloneStore } from './lib/voiceClone/service.js';   // voice-clone
import { createElevenVoices } from './lib/voiceClone/eleven.js';   // voice-clone
import { runWithTiming, markTiming, timingLine } from './lib/voice/timing.js';   // voice-speed
import jwt from 'jsonwebtoken';   // voice-gateway
import { cleanupRateLimitBuckets } from './services/rateLimiter.js';
import { memoryRoute } from './routes/memory.js';
import { purgeStaleGuests } from './lib/guestMerge.js';
import { fetchPage, fetchContextForLLM } from './lib/chatHistory.js';
import { deleteMessages, parseIds } from './lib/messages.js'; // ✅ delete chat messages
import { listConversations, createProject, updateConversation, deleteConversation, resolveConversation, ensureCompanion, workModeFor, saveTurn } from './lib/conversations.js'; // ✅ Companion thread + Projects
import { WORK_CONTEXT } from './brain/workMode.js'; // ✅ Project → Work/Engineering mode // ✅ endless-thread: cursor pagination + latest-N LLM context
import { createIntentJudge } from './lib/docs/intentJudge.js';
import { isNativeOrigin } from './lib/nativeAuth.js';
import { invalidateUser } from './lib/memory/voiceContext.js';
// ───────── Common setup ─────────
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dayjs.extend(utc);
dayjs.extend(tz);

const { RRule } = RRuleModule;
const DEFAULT_TZ = 'Asia/Tashkent';
// Render always sets RENDER=true. If NODE_ENV was ever left unset or wrong there, the public site would silently run in dev mode
// (open dev-token, ?userId= fallbacks). Force production on Render, and tell the modules that read NODE_ENV themselves.
if (process.env.RENDER === 'true' && process.env.NODE_ENV !== 'production') {
  console.warn('[env] RENDER=true but NODE_ENV="' + (process.env.NODE_ENV || '') + '" - forcing production');
  process.env.NODE_ENV = 'production';
}
const isProd = process.env.NODE_ENV === 'production';

const app = express();
app.set('trust proxy', 1); // ✅ Render/Vercel sit behind a reverse proxy — needed for correct req.ip/req.secure and rate limiting
streamRoute(app, { isProd, isSessionRevoked });   // GET /api/stream — authenticates itself with a one-time ticket

setInterval(cleanupRateLimitBuckets, 60 * 60_000);

// Memory NLU helper: har bir user matnidan fact chiqarib, DBga saqlaydi
async function processUserMemory(userId, text) {
  try {
    if (!userId || !text || !text.trim()) return;

    const nlu = await runNluForMemory(text);
    if (!nlu.facts || !nlu.facts.length) return;

    await saveMemoryFactsForUser(prisma, userId, nlu.facts);
  } catch (err) {
    console.error('processUserMemory error:', err);
  }
}


// Helmet (devda inline scriptga ruxsat — UI ishlashi uchun)
function makeHelmet() {
  const csp = {
    useDefaults: true,
    directives: {
      "default-src": ["'self'"],
      "img-src": ["'self'", "data:", "blob:", "https:"], // ✅ FIX: blob: for attachment preview
      "style-src": ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
      "connect-src": ["'self'", "https:", "http:", "wss:", "ws:"], // Google/Wiki/SerpAPI/fetch uchun
      "media-src": ["'self'", "data:", "blob:"],  // ✅ FIX: blob: needed for TTS Blob URL audio playback
      "font-src": ["'self'", "data:", "https://fonts.gstatic.com"],
      ...(isProd ? {} : { "upgrade-insecure-requests": null }),
      // Agar UI CDN script ishlatsa, devda inline ga ruxsat
      // The UI is inline script (index.html), so production needs the same allowance dev has.
      // A stricter nonce / external-file policy is a larger refactor.
      "script-src": ["'self'", "'unsafe-inline'", "https:"],
      "script-src-attr": ["'unsafe-inline'"],
    },
  };
  return helmet({ contentSecurityPolicy: csp, crossOriginEmbedderPolicy: false });
}

// Middlewares (tartib)
app.use(morgan('dev'));
app.use(makeHelmet());
// ✅ CORS_ORIGIN env var — comma-separated list of allowed frontend origins,
// e.g. "https://sherz-ai.vercel.app,https://sherz.example.com"
// Unset/empty = allow all origins (fine for local dev).
// Set this in Render's dashboard to lock it down once your Vercel domain is known.
const allowedOrigins = (process.env.CORS_ORIGIN || '')
  .split(',')
  .map(s => s.trim())
  .filter(Boolean);

console.log('[cors] CORS_ORIGIN allowlist:', allowedOrigins.length ? allowedOrigins : '(none set — allowing all origins)');

const corsOptions = {
  origin: (origin, callback) => {
    if (!origin) return callback(null, true); // server-to-server / curl / no Origin header
    // Any *.vercel.app origin is trusted automatically — Vercel issues a new
    // preview URL per branch/PR (e.g. sherz-ai-git-main-yourteam.vercel.app),
    // which a fixed CORS_ORIGIN list won't anticipate. This is the most
    // likely actual cause of "origin not allowed" against a Vercel frontend.
    if (/\.vercel\.app$/.test(new URL(origin).hostname)) return callback(null, true);
    if (isNativeOrigin(origin)) return callback(null, true);
    if (allowedOrigins.length === 0) return callback(null, true); // not configured — allow all
    if (allowedOrigins.includes(origin)) return callback(null, true);
    console.warn('[cors] blocked origin:', origin, '— add it to CORS_ORIGIN in Render if this is expected');
    return callback(new Error('Not allowed by CORS'));
  },
};

app.use(cors(corsOptions));
app.options(/.*/, cors(corsOptions)); // ✅ explicit preflight handling, belt-and-suspenders — RegExp form avoids path-to-regexp's string-wildcard parsing entirely
app.use(express.json());
app.use('/api', apiLimiter);


// So'rov logger (konsolga)
app.use((req, _res, next) => {
  console.log(`[REQ] ${req.method} ${req.originalUrl}`);
  next();
});

// ───────── Prisma & Safe storage fallback ─────────
const prisma = new PrismaClient(prismaOptions());   // batch: pooled Neon URL
startWarmup(prisma);   // batch: keeps the Neon compute awake

const MEM = { reminders: [], facts: [] }; // RAM fallback

function hasModel(modelName) {
  const m = prisma?.[modelName];
  return m && typeof m.create === 'function';
}
function uid(prefix = 'mem') {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

// ✅ AUTH ROUTES — mounted BEFORE the global JWT guard so /register and /login are public
app.use('/api/auth', authRouter(prisma));
app.use('/api/account', accountRouter(prisma));   // Security & data (devices, alerts, export, delete)
initSecurity(prisma);

// ── Google OAuth legacy redirect shim ────────────────────────────────────────
// .env has GOOGLE_REDIRECT=http://localhost:3000/google/oauth2callback
// This redirects it to the canonical /api/auth/google/callback handler in auth.js
// so you don't need to change the .env or the Google Console redirect URI.
app.get('/google/oauth2callback', (req, res) => {
  const qs = new URLSearchParams(req.query).toString();
  res.redirect('/api/auth/google/callback' + (qs ? '?' + qs : ''));
});
app.use('/api/tts', (req, res, next) => (req.path === '/health' ? next() : (isProd ? authRequired : optionalAuth)(req, res, next)), ttsRouter());

// ── DEV BOOTSTRAP: auto-login endpoint (returns JWT for user 'u1') ──────────
// Removes the need for a login UI during development.
// ALWAYS DISABLE THIS IN PRODUCTION by checking NODE_ENV.
// The issued token is real: it is verified by authRequired just like any other JWT.
app.post('/api/auth/dev-token', async (req, res) => {
  if (isProd) {
    return res.status(404).json({ ok: false, error: 'Not available in production' });
  }
  try {
    const { signJwt } = await import('./middleware/auth.js');
    // Upsert the dev user so req.user.id resolves to a real DB row
    const user = await prisma.user.upsert({
      where:  { id: 'u1' },
      update: {},
      create: { id: 'u1', name: 'Dev User', email: 'dev@sherz.local' },
    }).catch(() => ({ id: 'u1', name: 'Dev User', email: 'dev@sherz.local' }));

    const token = signJwt({ id: user.id, email: user.email, name: user.name });
    console.log('[dev-token] issued JWT for user:', user.id);
    return res.json({ ok: true, token, user: { id: user.id, email: user.email, name: user.name } });
  } catch (err) {
    console.error('[dev-token] error:', err.message);
    return res.status(500).json({ ok: false, error: 'dev-token failed: ' + err.message });
  }
});

// ✅ SECURITY: all /api/* routes require a valid JWT token.
// Public endpoints (/health, /handle-intent, static files) are outside /api/.
// Exempt: /api/stt/ping (UI status check, no data exposed)
app.use('/api', (req, res, next) => {
  // ── Always-public endpoints ──────────────────────────────────────
  if (req.path === '/stt/ping')          return next(); // STT health
  if (req.path === '/tts/health')        return next(); // TTS health
  if (req.path.startsWith('/auth/'))     return next(); // auth self-manages
  if (req.path === '/search/diag')       return next(); // search diagnostics
  if (req.path.startsWith('/google/'))   return next(); // Google OAuth callback
  if (req.path === '/helper/d/pair' || req.path === '/helper/d/poll' || req.path === '/helper/d/result') return next(); // helper program: authenticates with its own device token

  // ── DEV-only: skip auth if NODE_ENV !== 'production' ─────────────
  // This lets the browser use the app before the login UI is built.
  // Remove (or tighten) this block before going live.
  // ✅ FIX: still decode the token when one is sent, so req.user is set in dev too
  // (it used to be skipped entirely → `req.user.id` threw TypeError).
  if (!isProd) return optionalAuth(req, res, next);

  return authRequired(req, res, next);
});

// Reminders (SAFE) — one canonical model (see lib/reminders.js):
//   text, scheduledFor, timezone, status (pending|fired|cancelled|done), kind (reminder|todo|habit), notes, rrule
// Older code still says title / dueAt / channel; toDb()/fromDb() translate both ways.
async function reminderCreateSafe(data) {
  const d = toDb(data);
  if (!d.status) d.status = 'pending';
  if (!d.kind) d.kind = 'reminder';
  if (hasModel('reminder')) {
    if (!d.userId) throw new Error('reminder needs a userId');
    return fromDb(await prisma.reminder.create({ data: d }));
  }
  // In-memory fallback (no Prisma)
  const r = { id: uid('r'), createdAt: new Date(), timezone: DEFAULT_TZ, ...d };
  MEM.reminders.push(r);
  return fromDb(r);
}
async function reminderFindManySafe(opts = {}) {
  const where = whereToDb(opts.where || {});
  // A scoped query whose userId is missing must return nothing, never everyone's rows.
  if ('userId' in where && (where.userId === undefined || where.userId === null)) return [];
  const orderBy = opts.orderBy?.dueAt ? { scheduledFor: opts.orderBy.dueAt } : (opts.orderBy || { scheduledFor: 'asc' });
  if (hasModel('reminder')) {
    return (await prisma.reminder.findMany({ where, orderBy, ...(opts.take ? { take: opts.take } : {}) })).map(fromDb);
  }
  let list = MEM.reminders.filter((x) => Object.entries(where).every(([k, v]) =>
    v && typeof v === 'object' && !(v instanceof Date) ? (v.lte ? x[k] <= v.lte : true) : x[k] === v));
  list.sort((a, b) => a.scheduledFor - b.scheduledFor);
  return list.map(fromDb);
}
async function reminderFindUniqueSafe(where) {
  if (hasModel('reminder')) return fromDb(await prisma.reminder.findFirst({ where: whereToDb(where) }));
  return fromDb(MEM.reminders.find((x) => x.id === where.id && (!where.userId || x.userId === where.userId)) || null);
}
// where may carry userId → only that user's row can change (ownership check lives in the query)
async function reminderUpdateSafe({ where, data }) {
  const w = whereToDb(where);
  const d = toDb(data);
  delete d.userId;
  if (hasModel('reminder')) {
    const r = await prisma.reminder.updateMany({ where: w, data: d });
    if (!r.count) throw new Error('not found');
    return fromDb(await prisma.reminder.findFirst({ where: w }));
  }
  const i = MEM.reminders.findIndex((x) => x.id === w.id && (!w.userId || x.userId === w.userId));
  if (i < 0) throw new Error('not found');
  MEM.reminders[i] = { ...MEM.reminders[i], ...d };
  return fromDb(MEM.reminders[i]);
}
async function reminderDeleteSafe({ where }) {
  const w = whereToDb(where);
  if (hasModel('reminder')) return prisma.reminder.deleteMany({ where: w });
  const i = MEM.reminders.findIndex((x) => x.id === w.id && (!w.userId || x.userId === w.userId));
  if (i >= 0) MEM.reminders.splice(i, 1);
  return { count: i >= 0 ? 1 : 0 };
}

// Facts (SAFE)
async function factCreateSafe(data) {
  if (hasModel('fact')) return prisma.fact.create({ data });
  const f = { id: uid('f'), createdAt: new Date(), ...data };
  MEM.facts.push(f);
  return f;
}
async function factFindManySafe(opts = {}) {
  if (hasModel('fact')) return prisma.fact.findMany(opts);
  let list = [...MEM.facts];
  if (opts?.where?.userId) list = list.filter(x => x.userId === opts.where.userId);
  if (opts?.orderBy?.createdAt === 'desc') list.sort((a, b) => b.createdAt - a.createdAt);
  if (opts?.take) list = list.slice(0, opts.take);
  return list;
}
async function factDeleteSafe({ where }) {
  if (hasModel('fact')) return prisma.fact.delete({ where });
  const i = MEM.facts.findIndex(x => x.id === where.id);
  if (i >= 0) MEM.facts.splice(i, 1);
  return { ok: true };
}

// Short-term session memory
const SESSION = new Map(); // Map<userId, Map<key,{value,expireAt}>>
function stSet(userId, key, value, ttlMs = 15 * 60 * 1000) {
  const bucket = SESSION.get(userId) || new Map();
  bucket.set(key, { value, expireAt: Date.now() + ttlMs });
  SESSION.set(userId, bucket);
}
function stGet(userId, key) {
  const b = SESSION.get(userId);
  if (!b) return;
  const rec = b.get(key);
  if (!rec) return;
  if (Date.now() > rec.expireAt) {
    b.delete(key);
    return;
  }
  return rec.value;
}

// Skill metrics (oddiy)
const METRICS = { skills: Object.create(null) };
function skillScore(name) {
  const m = METRICS.skills[name] || { ok: 0, fail: 0, last: 0 };
  return (m.ok - m.fail) + (m.last ? 0.1 : 0);
}
function learnSkillHit(name, ok = true) {
  const m = METRICS.skills[name] || (METRICS.skills[name] = { ok: 0, fail: 0, last: 0 });
  ok ? m.ok++ : m.fail++;
  m.last = Date.now();
}
async function logSkillFact(userId, name, ok) {
  try {
    await factCreateSafe({
      userId,
      key: `learn:skill:${name}`,
      value: ok ? 'ok' : 'fail',
      type: 'learning',
      time: new Date().toISOString(),
      rating: ok ? 1 : -1
    });
  } catch { }
}

// RRule helper
function nextFromRRule(rruleStr, from = new Date(), timezone = DEFAULT_TZ) {
  try {
    const base = dayjs(from).tz(timezone).toDate();
    const rule = RRule.fromString(rruleStr);
    const next = rule.after(base, true);
    if (!next) return null;
    const d = dayjs(next).tz(timezone);
    return new Date(d.toDate().getTime());
  } catch (e) {
    console.error('RRULE parse error:', e);
    return null;
  }
}

// ───────── Upload (STT) ─────────
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024 } });

// ───────── Health ─────────
app.get('/health', (_req, res) => res.json({ ok: true }));

// ───────── Reminders API (every route is scoped to the signed-in user) ─────────
function reminderUserId(req) {
  if (req.user?.id) return String(req.user.id);
  if (!isProd) return String(req.body?.userId || req.query?.userId || 'u1'); // local testing only
  return null;
}
function reminderIdParam(req) {
  if (!hasModel('reminder')) return req.params.id;       // in-memory fallback uses string ids
  const n = Number(req.params.id);
  return Number.isInteger(n) ? n : null;
}
const REMINDER_STATUSES = new Set(['pending', 'fired', 'cancelled', 'done']);

app.post('/api/reminders', async (req, res) => {
  try {
    const userId = reminderUserId(req);
    if (!userId) return res.status(401).json({ ok: false, error: 'login required' });
    const { title, text, dueAt, scheduledFor, notes, channel, timezone, rrule } = req.body || {};
    const when = new Date(dueAt ?? scheduledFor);
    if (!(title || text) || Number.isNaN(when.getTime())) return res.status(400).json({ ok: false, error: 'title va dueAt shart' });
    const r = await reminderCreateSafe({
      userId, title: title ?? text, dueAt: when, notes: notes ?? null, channel: channel ?? 'local',
      timezone: timezone || DEFAULT_TZ, rrule: rrule || null,
    });
    res.json({ ok: true, reminder: r });
  } catch (e) {
    console.error(e);
    res.status(500).json({ ok: false, error: 'create failed' });
  }
});

app.get('/api/reminders', async (req, res) => {
  try {
    const userId = reminderUserId(req);
    if (!userId) return res.status(401).json({ ok: false, error: 'login required' });
    const where = { userId };
    const st = String(req.query.status || '');
    if (REMINDER_STATUSES.has(st)) where.status = st;
    const list = await reminderFindManySafe({ where, orderBy: { dueAt: 'asc' }, take: 200 });
    res.json({ ok: true, reminders: list });
  } catch (e) {
    console.error(e);
    res.status(500).json({ ok: false, error: 'list failed' });
  }
});

app.patch('/api/reminders/:id', async (req, res) => {
  try {
    const userId = reminderUserId(req);
    if (!userId) return res.status(401).json({ ok: false, error: 'login required' });
    const id = reminderIdParam(req);
    if (id === null) return res.status(400).json({ ok: false, error: 'bad id' });
    const { title, text, dueAt, notes, status, channel } = req.body || {};
    if (status && !REMINDER_STATUSES.has(status)) return res.status(400).json({ ok: false, error: 'bad status' });
    const data = {
      ...((title || text) ? { title: title || text } : {}),
      ...(notes !== undefined ? { notes } : {}),
      ...(dueAt ? { dueAt: new Date(dueAt), status: status || 'pending' } : {}),   // moving it re-arms it
      ...(status && !dueAt ? { status } : {}),
    };
    if (channel) data.kind = toDb({ channel }).kind;
    const r = await reminderUpdateSafe({ where: { id, userId }, data });
    res.json({ ok: true, reminder: r });
  } catch (e) {
    if (String(e.message) === 'not found') return res.status(404).json({ ok: false, error: 'not found' });
    console.error(e);
    res.status(500).json({ ok: false, error: 'update failed' });
  }
});

app.delete('/api/reminders/:id', async (req, res) => {
  try {
    const userId = reminderUserId(req);
    if (!userId) return res.status(401).json({ ok: false, error: 'login required' });
    const id = reminderIdParam(req);
    if (id === null) return res.status(400).json({ ok: false, error: 'bad id' });
    const r = await reminderDeleteSafe({ where: { id, userId } });
    if (!r.count) return res.status(404).json({ ok: false, error: 'not found' });
    res.json({ ok: true });
  } catch (e) {
    console.error(e);
    res.status(500).json({ ok: false, error: 'delete failed' });
  }
});

app.get('/api/reminders/:id/ics', async (req, res) => {
  try {
    const userId = reminderUserId(req);
    if (!userId) return res.status(401).send('Login required');
    const id = reminderIdParam(req);
    if (id === null) return res.status(400).send('Bad id');
    const r = await reminderFindUniqueSafe({ id, userId });
    if (!r) return res.status(404).send('Not found');

    const pad = n => String(n).padStart(2, '0');
    const fmt = d =>
      d.getUTCFullYear().toString() +
      pad(d.getUTCMonth() + 1) +
      pad(d.getUTCDate()) +
      'T' +
      pad(d.getUTCHours()) +
      pad(d.getUTCMinutes()) +
      pad(d.getUTCSeconds()) +
      'Z';
    const clean = (v) => String(v).replace(/[\r\n]+/g, ' ').replace(/[\;,]/g, (c) => '\\' + c);

    const dt = new Date(r.dueAt);
    const ics = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//SHERZ//Reminder//UZ',
      'CALSCALE:GREGORIAN',
      'METHOD:PUBLISH',
      'BEGIN:VEVENT',
      `UID:${r.id}@sherz.local`,
      `DTSTAMP:${fmt(new Date())}`,
      `DTSTART:${fmt(dt)}`,
      `DTEND:${fmt(new Date(dt.getTime() + 30 * 60 * 1000))}`,
      `SUMMARY:${clean(r.title)}`,
      r.notes ? `DESCRIPTION:${clean(r.notes)}` : 'DESCRIPTION:SHERZ reminder',
      'END:VEVENT',
      'END:VCALENDAR'
    ].join('\r\n');

    res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename=reminder-${r.id}.ics`);
    res.send(ics);
  } catch (e) {
    console.error(e);
    res.status(500).send('ICS error');
  }
});

// ───────── Facts API (batch yoki single) ─────────
app.use('/api/facts', (req, res, next) => { if (req.method !== 'GET') res.on('finish', () => { try { if (res.statusCode < 400 && req.user?.id) invalidateUser(req.user.id); } catch {} }); next(); });   // batch: voice memory cache sees the change on the next turn
app.post('/api/facts', async (req, res) => {
  try {
    const body = req.body;
    const items = Array.isArray(body) ? body : [body];
    const results = [];

    if (!hasModel('fact')) {
      for (const it of items) {
        const { key, value, type = null, time = null, rating = null } = it || {};
        const userId = req.user?.id || (!isProd ? (it && it.userId) || 'unknown' : null);   // facts-ownership: the signed-in person, never a userId taken from the body
        if (!userId) return res.status(403).json({ error: 'Forbidden' });
        if (!key || !value) return res.status(400).json({ error: 'key va value shart' });
        results.push(await factCreateSafe({ userId, key, value, type, time, rating }));
      }
      return res.status(201).json({ inserted: results.length, facts: results });
    }

    for (const it of items) {
      const { key, value } = it || {};
      const userId = req.user?.id || (!isProd ? it?.userId : null);   // facts-ownership: the signed-in person, never a userId taken from the body
      if (req.user?.id && it?.userId && it.userId !== req.user.id) return res.status(403).json({ error: 'Forbidden' });
      if (!userId || !key || !value) return res.status(400).json({ error: 'userId, key, value required' });

      const tagNames = (it.tags || []).map(t => String(t).trim()).filter(Boolean);
      const tagRecords = await Promise.all(
        tagNames.map(name =>
          prisma.factTag.upsert({ where: { name }, update: {}, create: { name } })
        )
      );

      const created = await prisma.fact.create({
        data: {
          userId,
          key: it.key,
          value: it.value,
          type: it.type ?? null,
          time: it.time ?? null,
          rating: it.rating ?? null,
          tags: { create: tagRecords.map(tr => ({ tagId: tr.id })) }
        },
        include: { tags: { include: { tag: true } } }
      });

      results.push(created);
    }
    res.status(201).json({ inserted: results.length, facts: results });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'internal_error', ...(isProd ? {} : { detail: String(e?.message || e) }) });   // fallback-fix: no internal error text in production
  }
});

app.get('/api/facts/:userId', async (req, res) => {
  // ✅ SECURITY: users can only read their own facts
  const factsMe = req.user?.id || (!isProd ? req.params.userId : null);   // ✅ FIX: dev w/o token no longer crashes
  if (!factsMe || req.params.userId !== factsMe) {
    return res.status(403).json({ ok: false, error: 'Forbidden' });
  }
  try {
    const facts = await factFindManySafe({
      where: { userId: req.params.userId },
      orderBy: { createdAt: 'desc' },
      take: 20
    });
    res.json({ ok: true, facts });
  } catch (e) {
    console.error(e);
    res.status(500).json({ ok: false, error: 'fact list failed' });
  }
});

app.delete('/api/facts/:id', async (req, res) => {
  try {
    // access-fix: only the owner can delete a fact (it used to delete by id for any signed-in person)
    const factsMe = req.user?.id || (!isProd ? '' : null);
    if (factsMe === null) return res.status(401).json({ ok: false, error: 'login required' });
    if (factsMe) {
      const gone = hasModel('fact')
        ? (await prisma.fact.deleteMany({ where: { id: req.params.id, userId: factsMe } })).count
        : (() => { const i = MEM.facts.findIndex(x => x.id === req.params.id && x.userId === factsMe); if (i >= 0) MEM.facts.splice(i, 1); return i >= 0 ? 1 : 0; })();
      if (!gone) return res.status(404).json({ ok: false, error: 'not found' });
      return res.json({ ok: true });
    }
    await factDeleteSafe({ where: { id: req.params.id } });   // dev only, no token
    res.json({ ok: true });
  } catch (e) {
    console.error(e);
    res.status(500).json({ ok: false, error: 'fact delete failed' });
  }
});

app.get('/api/facts/search', async (req, res) => {
  try {
    const q = (req.query.q || '').toString().trim();
    const tagsParam = (req.query.tags || '').toString().trim();
    const limit = Math.min(parseInt(req.query.limit || '50', 10), 100);
    // access-fix: a person can only search THEIR OWN facts (the userId in the URL is ignored when signed in; it used to be optional = everyone's memory)
    const factsMe = req.user?.id || (!isProd ? (req.query.userId || '').toString().trim() : null);
    if (!factsMe) return res.status(401).json({ error: 'login required' });
    if (req.user?.id && req.query.userId && String(req.query.userId) !== req.user.id) return res.status(403).json({ error: 'Forbidden' });
    const userId = factsMe;

    if (!hasModel('fact')) {
      let list = MEM.facts.filter(x => !userId || x.userId === userId);
      if (q) list = list.filter(x => (x.key + ' ' + x.value).toLowerCase().includes(q.toLowerCase()));
      return res.json({ count: Math.min(limit, list.length), facts: list.slice(0, limit) });
    }

    const where = {};
    if (userId) where.userId = userId;
    if (q)
      where.OR = [
        { key: { contains: q, mode: 'insensitive' } },
        { value: { contains: q, mode: 'insensitive' } }
      ];

    const tags = tagsParam ? tagsParam.split(',').map(s => s.trim()).filter(Boolean) : [];
    if (tags.length) where.tags = { some: { tag: { name: { in: tags } } } };

    const facts = await prisma.fact.findMany({
      where,
      orderBy: { updatedAt: 'desc' },
      take: limit,
      include: { tags: { include: { tag: true } } },
    });

    res.json({ count: facts.length, facts });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'internal_error', ...(isProd ? {} : { detail: String(e?.message || e) }) });   // fallback-fix: no internal error text in production
  }
});

// ───────── Habits helpers/parsers ─────────
const TIME_ALIASES = {
  'ertalab': '08:00',
  'tongda': '06:30',
  'tushda': '12:30',
  'peshinga': '12:30',
  'kechqurun': '19:00',
  'kechasi': '22:00'
};
function normalizeUz(str = '') {
  return String(str)
    .toLowerCase()
    .replaceAll('’', "'")
    .replaceAll('‘', "'")
    .replaceAll('“', '"')
    .replaceAll('”', '"')
    .replace(/\s+/g, ' ')
    .trim();
}
function extractClock(t) {
  const m1 = t.match(/\b(\d{1,2})\s*[:.]\s*(\d{2})\b/);
  if (m1) {
    const hh = Math.min(23, Math.max(0, parseInt(m1[1], 10)));
    const mm = Math.min(59, Math.max(0, parseInt(m1[2], 10)));
    return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
  }
  const m2 = t.match(/\bsoat\s*(\d{1,2})\b/);
  if (m2) {
    const hh = Math.min(23, Math.max(0, parseInt(m2[1], 10)));
    return `${String(hh).padStart(2, '0')}:00`;
  }
  return null;
}
function extractAlias(t) {
  for (const k of Object.keys(TIME_ALIASES)) {
    if (t.includes(k)) return TIME_ALIASES[k];
  }
  return null;
}
function parseHabitSentence(raw = '') {
  const text = normalizeUz(raw);
  if (!/^har\s+kuni\b/.test(text)) return null;
  const clock = extractClock(text) || extractAlias(text);
  if (!clock) return null;

  let action = text
    .replace(/^har\s+kuni\b/, '')
    .replace(/\bsoat\s*\d{1,2}[:.]\d{2}\b/, '')
    .replace(/\bsoat\s*\d{1,2}\b/, '')
    .replace(/\b(ertalab|tongda|tushda|peshinga|kechqurun|kechasi)\b/, '')
    .replace(/\b(qilaman|qilamiz|qilmoqchiman|qilay|qilayman|qilamanmi)\b/, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!action) action = 'odat';
  return { action, timeStr: clock };
}

function nextDueAtFromClock(clock) {
  const [h, m] = clock.split(':').map(Number);
  const now = new Date();
  const due = new Date(now.getFullYear(), now.getMonth(), now.getDate(), h, m, 0, 0);
  if (due <= now) due.setDate(due.getDate() + 1);
  return due;
}

// ───────── Context Memory / Profile helpers & skills ─────────

// Profil uchun bitta qiymat yozish (yoqtirgan taom, uyg'onish vaqti va hok.)
async function saveProfileValue(userId, key, value, extra = {}) {
  if (!userId) userId = 'unknown_user'; // ✅ never default to a shared userId
  return factCreateSafe({
    userId,
    key,
    value,
    type: extra.type || 'profile',
    time: new Date().toISOString(),
    rating: extra.rating ?? null,
  });
}

// Profilni o'qish (profile:* va pref:like/dislike:* larni yig'ib chiqamiz)
async function loadProfileSummary(userId) {
  const facts = await factFindManySafe({
    where: { userId },
    orderBy: { createdAt: 'desc' },
    take: 100,
  });

  const profile = {
    favoriteFoods: [],
    wakeTimes: [],
    workSchedules: [],
    interests: [],
    likes: [],
    dislikes: [],
    favoriteMusic: [],      // 🎧 qo‘shildi
    favoritePerson: [],     // ❤️ qo‘shildi
  };

  for (const f of facts) {
    const k = String(f.key || '');
    const v = String(f.value || '').trim();
    if (!k || !v) continue;

    if (k === 'profile:favorite_food') {
      profile.favoriteFoods.push(v);

    } else if (k === 'profile:wake_time') {
      profile.wakeTimes.push(v);

    } else if (k === 'profile:work_schedule') {
      profile.workSchedules.push(v);

    } else if (k === 'profile:interest') {
      profile.interests.push(v);

    } else if (k === 'profile:favorite_music') {     // 🎧 MUSIQA
      profile.favoriteMusic.push(v);
    } else if (k.startsWith('pref:like:')) {
      profile.likes.push(v);

    } else if (k.startsWith('pref:dislike:')) {
      profile.dislikes.push(v);
    }
  }

  const uniq = arr => Array.from(new Set(arr));
  profile.favoriteFoods = uniq(profile.favoriteFoods);
  profile.wakeTimes = uniq(profile.wakeTimes);
  profile.workSchedules = uniq(profile.workSchedules);
  profile.interests = uniq(profile.interests);
  profile.likes = uniq(profile.likes);
  profile.dislikes = uniq(profile.dislikes);
  profile.favoriteMusic = uniq(profile.favoriteMusic);     // qo‘shildi
  profile.favoritePerson = uniq(profile.favoritePerson);   // qo‘shildi

  return profile;
}

// "Mening yoqtirgan taomim osh", "uyg'onish vaqtim soat 7:30" va hok. ni ushlaydigan skill
async function runSkillProfileSet({ clean, lower, userId }) {
  const text = clean.trim();

  // 1) Yoqtirgan taom
  let m = text.match(/yoqtirgan\s+taom(im)?\s*(?:bu|:)?\s*(.+)$/i);
  if (m) {
    const food = m[2].trim();
    if (food) {
      await saveProfileValue(userId, 'profile:favorite_food', food);
      return { said: `Super, eslab qoldim: sening yoqtirgan taoming — ${food}.` };
    }
  }
  // 2) Uyg'onish vaqti
  if (/uyg[oʼo'’]nish\s+vaqt(im)?/i.test(text)) {
    const norm = normalizeUz(text);
    const clock = extractClock(norm) || extractAlias(norm);
    const value = clock || text.replace(/.*uyg[oʼo'’]nish\s+vaqt(im)?/i, '').replace(/^(bu|:)\s*/i, '').trim() || text;

    await saveProfileValue(userId, 'profile:wake_time', value);
    const humanTime = clock || value;
    return { said: `Eslab qoldim: odatda ${humanTime} atrofida uyg'onishingni yozib qo'ydim.` };
  }

  // 3) Ish jadvali / ish grafigi
  if (/ish\s+(jadvalim|grafigim)/i.test(text)) {
    const schedule = text
      .replace(/.*ish\s+(jadvalim|grafigim)/i, '')
      .replace(/^(bu|:)\s*/i, '')
      .trim() || text;

    await saveProfileValue(userId, 'profile:work_schedule', schedule);
    return { said: `Ish jadvalingni eslab qoldim: ${schedule}.` };
  }

  // 4) Qiziqadigan mavzular
  m =
    text.match(/men\s+(.+?)\s+mavzulariga\s+(judayam\s+)?qiziq(a(man|man)?|aman)/i) ||
    text.match(/men\s+(.+?)\s+ga\s+(judayam\s+)?qiziq(a(man|man)?|aman)/i);

  if (m) {
    const topic = m[1].trim();
    if (topic) {
      await saveProfileValue(userId, 'profile:interest', topic);
      return { said: `Zo'r, ${topic} mavzusiga qiziqishingni eslab qoldim.` };
    }
  }

  // 5) "Menga ... yoqadi"
  m = text.match(/menga\s+(.+?)\s+yoqadi\b/i);
  if (m) {
    const thing = m[1].trim();
    await saveProfileValue(userId, `pref:like:${thing.toLowerCase()}`, thing, {
      type: 'preference',
      rating: 1,
    });
    return { said: `Yodda tutdim: senga ${thing} yoqadi.` };
  }

// 6) "Menga ... yoqmaydi"
  m = text.match(/menga\s+(.+?)\s+yoqmaydi\b/i);
  if (m) {
    const thing = m[1].trim();
    await saveProfileValue(userId, `pref:dislike:${thing.toLowerCase()}`, thing, {
      type: 'preference',
      rating: -1,
    });
    return { said: `Tushundim, ${thing} yoqmasligini eslab qoldim.` };
  }

  // 7) Yoqtirgan musiqa  ✅ FUNKSIYA ICHIDA
  m = text.match(/yoqtirgan\s+musiqa(m)?\s*(?:bu|:)?\s*(.+)$/i);
  if (m) {
    const music = m[2].trim();
    if (music) {
      await saveProfileValue(userId, 'profile:favorite_music', music, {
        type: 'preference',
        rating: 1,
      });
      return { said: `Super, eslab qoldim: sening yoqtirgan musiqang — ${music}.` };
    }
  }
  // fallback
  return null;
}
// "Profilimni ko'rsat", "context memory" kabilar uchun skill
async function runSkillProfileShow({ userId }) {
  const profile = await loadProfileSummary(userId);

  const parts = [];

  if (profile.favoriteFoods.length) {
    parts.push(`🍽 Yoqtirgan taomlaring: ${profile.favoriteFoods.join(', ')}`);
  }
  if (profile.wakeTimes.length) {
    parts.push(`⏰ Odatdagi uyg'onish vaqting: ${profile.wakeTimes.join(', ')}`);
  }
  if (profile.workSchedules.length) {
    parts.push(`💼 Ish jadvaling: ${profile.workSchedules.join(' | ')}`);
  }
  if (profile.interests.length) {
    parts.push(`📚 Qiziqadigan mavzularing: ${profile.interests.join(', ')}`);
  }
  if (profile.likes.length) {
    parts.push(`✅ Senga yoqadigan narsalar: ${profile.likes.join(', ')}`);
  }
  if (profile.dislikes.length) {
    parts.push(`🚫 Senga yoqmaydigan narsalar: ${profile.dislikes.join(', ')}`);
  }
  if (profile.favoriteMusic && profile.favoriteMusic.length) {
  parts.push(`🎵 Yoqtirgan musiqalaring: ${profile.favoriteMusic.join(', ')}`);
  }
  if (!parts.length) {
    return {
      said:
        "Hali sen haqingda uzoq muddatli ma'lumotlar juda kam. " +
        "Masalan: \"yoqtirgan taomim osh\", \"uyg'onish vaqtim soat 7:00\", \"menga kofe yoqadi\" deb yozsang, eslab qolaman.",
    };
  }

  const text =
    "Sening context memory (uzoq muddatli profil) bo‘yicha biladiganlarim:\n\n" +
    parts.join('\n');

  return { said: text };
}

// ───────── To-do / Reja parser ─────────
function parseTodoSentence(raw = '') {
  if (!raw) return null;
  const lowerRaw = raw.toLowerCase();
  // Savol bo'lsa yoki 'kerak' / 'qilmoqchiman' yo'q bo'lsa — to-do emas
  if (lowerRaw.includes('?')) return null;
  if (!/\bkerak\b/i.test(lowerRaw) && !/\bqilmoqchiman\b/i.test(lowerRaw)) return null;

  const text = normalizeUz(raw);

  // Sana: bugun / ertaga / indinga
  let dayOffset = 0;
  if (/\bertaga\b/.test(text)) dayOffset = 1;
  if (/\bindinga\b/.test(text)) dayOffset = 2;
  const hasTodayWord = /\bbugun(gi)?\b/.test(text);

  // Soat: "soat 4", "soat 16:30", aliaslar
  const clock = extractClock(text) || extractAlias(text) || '18:00';
  const [hh, mm] = clock.split(':').map(Number);

  const now = new Date();
  const due = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() + dayOffset,
    hh,
    mm,
    0,
    0
  );

  // Action / vazifa matnini ajratamiz
  let action = text;
  action = action
    .replace(/\bbugun(gi)?\b/g, '')
    .replace(/\bertaga\b/g, '')
    .replace(/\bindinga\b/g, '')
    .replace(/\bsoat\s*\d{1,2}[:.]\d{2}\b/g, '')
    .replace(/\bsoat\s*\d{1,2}\b/g, '')
    .replace(/\b(ertalab|tongda|tushda|peshinga|kechqurun|kechasi)\b/g, '')
    .replace(/\b(qilishim\s*kerak|qilish\s*kerak|qilmoqchiman|qilaman|qilib\s*qo['’]yaman|qib\s*qo['’]yaman)\b/g, '')
    .replace(/\b(vazifa|reja|plan|to-do)\b/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!action) return null;

  return { title: action, dueAt: due, hasTodayWord };
}

// ───────── Skills: wiki/search helpers ─────────
const CSE_KEY = process.env.GOOGLE_API_KEY || process.env.GOOGLE_CSE_KEY || process.env.GOOGLE_KEY || '';
const CSE_CX = process.env.GOOGLE_CSE_ID || process.env.GOOGLE_CSE_CX || process.env.CSE_CX || '';
const SERPAPI_KEY = process.env.SERPAPI_KEY || '';

// fetch polyfill (guard)
if (typeof fetch === 'undefined') {
  const { default: nodeFetch } = await import('node-fetch');
  // @ts-ignore
  globalThis.fetch = nodeFetch;
}

// timeout helper
async function withTimeout(promise, ms = 8000) {
  const ctrl = new AbortController();
  const id = setTimeout(() => ctrl.abort('timeout'), ms);
  try {
    return await promise(ctrl.signal);
  } finally {
    clearTimeout(id);
  }
}

const WIKI_CACHE = new Map();
async function wikiSummary(title, preferLang = 'uz') {
  if (!title) return null;
  const key = `${preferLang}:${title.toLowerCase()}`;
  if (WIKI_CACHE.has(key)) return WIKI_CACHE.get(key);
  const langs = [preferLang, 'en'];
  for (const lang of langs) {
    try {
      const enc = encodeURIComponent(title);
      const j = await withTimeout(async (signal) => {
        const r = await fetch(`https://${lang}.wikipedia.org/api/rest_v1/page/summary/${enc}`, { signal });
        if (!r.ok) return null;
        return r.json();
      });
      const text = (j?.extract || '').replace(/\s+/g, ' ').trim();
      if (text) {
        const capped = text.length > 500 ? text.slice(0, 500) + '…' : text;
        WIKI_CACHE.set(key, capped);
        return capped;
      }
    } catch { }
  }
  return null;
}
function cleanSearchSnippet(s = '') {
  return (s || '')
    .replace(/^\s*\d+\s+(seconds?|minutes?|hours?|days?|weeks?|months?|years?)\s+ago\s+…\s*/i, '')
    .replace(/…/g, '...')
    .replace(/\s+/g, ' ')
    .trim();
}
function toTwoSentences(text, maxLen = 800) {
  if (!text) return '';
  let t = text.replace(/\s+/g, ' ').trim();
  const parts = t.split(/(?<=[.!?])\s+/).slice(0, 4);
  t = parts.join(' ');
  if (t.length > maxLen) t = t.slice(0, maxLen - 1).trimEnd() + '…';
  return t;
}
async function randomWikiFact(preferLang = 'uz') {
  const langs = [preferLang, 'en'];
  for (const lang of langs) {
    try {
      const j = await withTimeout(async (signal) => {
        const r = await fetch(`https://${lang}.wikipedia.org/api/rest_v1/page/random/summary`, { signal });
        if (!r.ok) return null;
        return r.json();
      });
      const text = (j?.extract || '').replace(/\s+/g, ' ').trim();
      if (text) return toTwoSentences(text, 300);
    } catch { }
  }
  return null;
}

// Provider: Google CSE
async function searchGoogleCSE(query, num = 5) {
  if (!(CSE_KEY && CSE_CX)) return [];
  const url = new URL('https://www.googleapis.com/customsearch/v1');
  url.searchParams.set('key', CSE_KEY);
  url.searchParams.set('cx', CSE_CX);
  url.searchParams.set('q', query);
  url.searchParams.set('num', String(num));
  url.searchParams.set('safe', 'active');
  try {
    const data = await withTimeout(async (signal) => {
      const r = await fetch(url.toString(), { signal });
      const j = await r.json();
      if (!r.ok) throw new Error(j?.error?.message || 'Google CSE error');
      return j;
    });
    return (data.items || []).map(it => ({
      title: it.title,
      link: it.link,
      snippet: (it.snippet || '').replace(/\s+/g, ' ').trim(),
      displayLink: it.displayLink || (it.link ? new URL(it.link).hostname : ''),
    }));
  } catch (e) {
    console.warn('Google CSE failed:', String(e));
    return [];
  }
}

// Provider: SerpAPI
async function searchSerpApi(query, num = 5) {
  if (!SERPAPI_KEY) return [];
  const url = new URL('https://serpapi.com/search.json');
  url.searchParams.set('engine', 'google');
  url.searchParams.set('q', query);
  url.searchParams.set('api_key', SERPAPI_KEY);
  url.searchParams.set('num', String(num));
  try {
    const data = await withTimeout(async (signal) => {
      const r = await fetch(url.toString(), { signal });
      const j = await r.json();
      if (!r.ok || j.error) throw new Error(j.error || 'SerpAPI error');
      return j;
    });
    return (data.organic_results || []).slice(0, num).map(it => ({
      title: it.title,
      link: it.link,
      snippet: (it.snippet || (it.snippet_highlighted_words || []).join(' ') || '').replace(/\s+/g, ' ').trim(),
      displayLink: it.displayed_link || (it.link ? new URL(it.link).hostname : ''),
    }));
  } catch (e) {
    console.warn('SerpAPI failed:', String(e));
    return [];
  }
}

// Autoselect + retry
async function webSearch(query, num = 5) {
  // 1) Google CSE
  let items = await searchGoogleCSE(query, num);
  if (items.length) return { provider: 'google_cse', items };

  // 2) SerpAPI fallback
  items = await searchSerpApi(query, num);
  if (items.length) return { provider: 'serpapi', items };

  // 3) no external provider → empty
  return { provider: 'none', items: [] };
}

// which Wikipedia to read: the language of the question itself (uz / ru / en); unknown → English. Never a hard-coded Uzbek.
const wikiLangOf = (text) => detectMsgLang(text) || 'en';

async function buildBriefAnswer(query, preferLang = null) {
  const wl = preferLang || wikiLangOf(query);
  // Wiki birinchi
  const wiki = await wikiSummary(query, wl);
  if (wiki) return toTwoSentences(wiki);

  // Web search (Google/SerpAPI)
  const { items } = await webSearch(query, 5);
  if (items.length) {
    const snippets = items
      .map(i => cleanSearchSnippet(i.snippet))
      .filter(Boolean)
      .slice(0, 2)
      .join(' ');
    const brief = toTwoSentences(snippets);
    if (brief) return brief;
  }

  // Random wiki (oxirgi fallback)
  const rnd = await randomWikiFact(wl);
  return rnd || null;
}

// ───────── Skills router (/handle-intent) ─────────
async function runSkillHabit({ clean, userId }) {
  const parsed = parseHabitSentence(clean);
  if (!parsed) return null;
  const { action, timeStr } = parsed;
  await factCreateSafe({
    userId,
    key: `habit:${action}`,
    value: timeStr,
    type: 'habit',
    time: timeStr,
    rating: 1
  });
  const dueAt = nextDueAtFromClock(timeStr);
  await reminderCreateSafe({
    title: `Odat: ${action}`,
    notes: `habit:daily @ ${timeStr}`,
    channel: 'habit',
    dueAt,
    userId
  });
  return {
    said: `Qabul qildim! "${action}" odatingni har kuni ${timeStr} da eslatib turaman. Birinchi eslatma ${dueAt.toLocaleString()} uchun qo‘yildi.`
  };
}

async function runSkillRemember({ clean, lower, userId }) {
  // batch: remember skill — only a command at the START ("remember: …", "remember that …") or "eslab qol …"; a question ("Can you remember my off day?") goes to the brain
  const m = /\?\s*$/.test(clean) ? null : clean.match(/(?:(?:^|\b)eslab\s*qol|^\s*(?:please\s+)?remember(?:\s+that)?)\b\s*[:\-]?\s*(.+)$/i);
  if (!m) return null;
  let factText = m[1].trim();
  if (!factText) return { said: 'Nimani eslab qolishim kerak?' };
  let key = 'note', value = factText;
  const kv = factText.match(/^([^:]+):\s*(.+)$/);
  if (kv) { key = kv[1].trim(); value = kv[2].trim(); }
  await factCreateSafe({ userId, key, value });
  const __what = key === 'note' ? value : `${key}: ${value}`;   // never show the internal label "note →"
  return { said: /^\s*(?:please\s+)?remember/i.test(clean) ? `Got it, I'll remember: ${__what}` : `Esladim: ${__what}` };
}

async function runSkillFactsList({ lower, userId }) {
  if (!/nimalarni\s+bilasan|men\s+haqimda/i.test(lower)) return null;
  const facts = await factFindManySafe({
    where: { userId },
    orderBy: { createdAt: 'desc' },
    take: 50
  });
  // ✅ FIX: filter out internal system/learning/state facts — never show these to user
  const userFacts = facts.filter(f =>
    f.type !== 'learning' &&
    f.type !== 'state' &&
    !String(f.key || '').startsWith('learn:') &&
    !String(f.key || '').startsWith('proactive_') &&
    !String(f.key || '').startsWith('last_state') &&
    !String(f.key || '').startsWith('feedback:')
  );
  if (!userFacts.length) return { said: 'Hali hech narsa eslab qolmaganmiz.' };
  return { said: userFacts.map(f => `• ${f.key}: ${f.value}`).join('\n') };
}

// ───────── Journal skills ─────────
async function runSkillJournalSave({ clean, lower, userId }) {
  // Trigger faqat kayfiyat/jurnal uchun: oddiy "bugun ..." rejani ushlamasin
  if (!/(bugungi\s+kunim\b|jurnalga\s+yoz|kundaligimga\s+yoz|jurnal\s+yoz)/i.test(lower)) return null;

  // Agar gap "bugungi kunim" bilan boshlangan bo'lsa, boshidan olib tashlaymiz
  let content = clean.replace(/^bugungi\s+kunim\s*/i, '').trim();
  if (!content) {
    return { said: "Bugungi kuning qanday o'tdi? Biroz batafsilroq yozib bera olasanmi?" };
  }

  await factCreateSafe({
    userId,
    key: 'journal',
    value: content,
    type: 'journal',
    time: new Date().toISOString(),
    rating: null
  });

  return { said: "Yaxshi, bugungi kuningni jurnalga yozib qo'ydim 😊" };
}

async function runSkillJournalSummary({ lower, userId }) {
  // Trigger: hafta / oxirgi 7 kun / jurnalni ko'rsat
  if (!/jurnal|kunlik\s+jurnal|hafta|oxirgi\s+7\s+kun/i.test(lower)) return null;

  const since = Date.now() - 7 * 24 * 60 * 60 * 1000; // oxirgi 7 kun
  const facts = await factFindManySafe({
    where: { userId },
    orderBy: { createdAt: 'desc' },
    take: 50
  });

  const journal = facts.filter(f => {
    const isJournal = f.type === 'journal' || f.key === 'journal';
    const t = f.createdAt ? new Date(f.createdAt).getTime() : Date.now();
    return isJournal && t > since;
  });

  if (!journal.length) {
    return { said: "Oxirgi 7 kun uchun jurnal topilmadi. Bugundan boshlab yozishni boshlashimiz mumkin 😊" };
  }

  const lines = journal
    .map(f => {
      const d = f.createdAt ? new Date(f.createdAt) : new Date();
      const dateStr = d.toLocaleDateString();
      return `• ${dateStr} — ${f.value}`;
    })
    .join('\n');

  return { said: `Oxirgi 7 kunlik jurnal yozuvlaring:\n${lines}` };
}

// ───────── To-do / Reja skills ─────────
async function runSkillTodoCreate({ clean, lower, userId }) {
  const parsed = parseTodoSentence(clean);
  if (!parsed) return null;

  const { title, dueAt } = parsed;

  const r = await reminderCreateSafe({
    title,
    notes: 'todo',
    channel: 'todo',
    status: 'todo_pending',
    dueAt,
    userId,
  });

  const whenStr = dueAt.toLocaleString();
  return {
    said: `Rejangni eslab qoldim: "${title}" — ${whenStr} uchun qo‘shdim.`
  };
}

async function runSkillTodoListToday({ userId }) {
  const all = await reminderFindManySafe({ where: { userId } });

  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
  const end = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);

  const todays = all
    .filter(r => {
      if (!r.dueAt) return false;
      const d = new Date(r.dueAt);
      if (d < start || d > end) return false;
      if (r.channel !== 'todo') return false;
      if (r.userId && userId && r.userId !== userId) return false;
      return true;
    })
    .sort((a, b) => new Date(a.dueAt) - new Date(b.dueAt));

  if (!todays.length) {
    return { said: 'Bugungi rejangda hali vazifalar yo‘q.' };
  }

  const lines = todays.map((t, i) => {
    const d = new Date(t.dueAt);
    const timeStr = d.toTimeString().slice(0, 5); // "HH:MM"
    const done = t.status === 'todo_done';
    const marker = done ? '✅' : '⏳';
    return `${i + 1}. ${marker} ${timeStr} — ${t.title}`;
  }).join('\n');

  return {
    said: `Bugungi rejang:\n${lines}`
  };
}

async function runSkillTodoMarkDone({ clean, lower, userId }) {
  // "montaj qilishni bajarildi deb belgilab qo'y"
  const m = clean.match(
    /(.+?)\s*(ni|ning)?\s*(bajarildi\s+deb\s+belgilab\s+qo['’]?y|bajarildi\s+deb\s+belgilab\s+qoy|bajarildi\s+deb\s+qoy|done\s+deb\s+belgilab\s+qo['’]?y|done\s+deb\s+qoy)/i
  );
  if (!m) return null;

  const namePart = m[1].trim();
  if (!namePart) {
    return { said: 'Qaysi vazifani bajarildi deb belgilashim kerak?' };
  }

  // Faqat shu foydalanuvchining TODO vazifalari
  const all = await reminderFindManySafe({ where: { userId } });
  const candidates = all.filter(r => {
    if (r.channel !== 'todo') return false;
    if (r.status === 'todo_done') return false;
    if (userId && r.userId && r.userId !== userId) return false;
    return true;
  });

  if (!candidates.length) {
    return { said: 'Hozircha bajarilmagan vazifalar topilmadi.' };
  }

  const lowerName = namePart.toLowerCase();
  const tokens = lowerName
    .split(/\s+/)
    .map(w => w.trim())
    .filter(w => w.length > 2);

  let best = null;
  for (const r of candidates) {
    const titleLower = String(r.title || '').toLowerCase();
    if (!titleLower) continue;

    // To‘liq fraza bo‘yicha moslik
    if (titleLower.includes(lowerName) || lowerName.includes(titleLower)) {
      best = r;
      break;
    }

    // Kamida bitta "montaj" kabi so‘z mos kelsa
    if (tokens.some(t => titleLower.includes(t))) {
      best = r;
      break;
    }
  }

  if (!best) {
    return {
      said: `"${namePart}" ga o‘xshash vazifa topmadim. Iltimos, matnini aniqroq aytib ko‘r.`
    };
  }

  await reminderUpdateSafe({
    where: { id: best.id },
    data: { status: 'todo_done' }
  });

  return { said: `"${best.title}" vazifasini bajarildi deb belgiladim.` };
}

// ───────── Daily Briefing helper & skill ─────────
function getTodayRange(tz = DEFAULT_TZ) {
  const now = dayjs().tz(tz);
  const start = now.startOf('day').toDate();
  const end = now.endOf('day').toDate();
  return { start, end };
}

async function collectTodayTodos(userId) {
  const all = await reminderFindManySafe({ where: { userId } });
  const { start, end } = getTodayRange(DEFAULT_TZ);

  return all
    .filter(r => {
      if (!r.dueAt) return false;
      const d = new Date(r.dueAt);
      if (d < start || d > end) return false;
      if (r.channel !== 'todo') return false;
      if (userId && r.userId && r.userId !== userId) return false;
      return true;
    })
    .sort((a, b) => new Date(a.dueAt) - new Date(b.dueAt));
}

async function collectTodayReminders(userId) {
  const all = await reminderFindManySafe({ where: { userId } });
  const { start, end } = getTodayRange(DEFAULT_TZ);

  return all
    .filter(r => {
      if (!r.dueAt) return false;
      const d = new Date(r.dueAt);
      if (d < start || d > end) return false;
      if (r.channel === 'todo') return false;
      if (userId && r.userId && r.userId !== userId) return false;
      return true;
    })
    .sort((a, b) => new Date(a.dueAt) - new Date(b.dueAt));
}

async function buildDailyBriefing({ userId = 'unknown_user' } = {}) {
  const { start } = getTodayRange(DEFAULT_TZ);
  const dateStr = start.toLocaleDateString('uz-UZ', {
    year: 'numeric',
    month: 'long',
    day: 'numeric'
  });

  const todos = await collectTodayTodos(userId);
  const reminders = await collectTodayReminders(userId);

  // Qiziq faktni mavjud skil orqali olamiz
  const factOut = await runSkillInterestingFact({
    clean: 'qiziq fakt ayt',
    lower: 'qiziq fakt ayt',
    userId
  });
  const factText = factOut?.said || null;

  // Havo haqida hozircha stub (keyin API qo'shamiz)
  const weatherText = "Havo ma'lumotlari hali ulanmagan. Keyinroq real ob-havo qo'shamiz.";

  const todosText = todos.length
    ? todos.map((t, i) => {
      const d = new Date(t.dueAt);
      const timeStr = d.toTimeString().slice(0, 5);
      return `${i + 1}. ${timeStr} — ${t.title}`;
    }).join('\n')
    : "Bugungi to-do ro'yxatingda vazifa yo'q.";

  const remText = reminders.length
    ? reminders.map((r, i) => {
      const d = new Date(r.dueAt);
      const timeStr = d.toTimeString().slice(0, 5);
      return `${i + 1}. ${timeStr} — ${r.title}`;
    }).join('\n')
    : "Bugungi eslatmalar yo'q.";

  const moodQuestion = "Bugungi kayfiyating qanday? 😊";
  const whatDoQuestion = "Bugun nima qilmoqchisan?";

  let text = "";
  text += `Salom! Bugun ${dateStr}.\n\n`;
  text += "📝 Bugungi rejalaring:\n" + todosText + "\n\n";
  text += "🔔 Bugungi eslatmalar:\n" + remText + "\n\n";
  text += "🌤 Havo:\n" + weatherText + "\n\n";
  if (factText) {
    text += "🔍 Qiziqarli fakt:\n" + factText + "\n\n";
  }
  text += moodQuestion + "\n";
  text += whatDoQuestion + "\n";

  return {
    date: dateStr,
    todos,
    reminders,
    weatherText,
    factText,
    moodQuestion,
    whatDoQuestion,
    text,
  };
}

async function runSkillDailyBriefing({ userId }) {
  const b = await buildDailyBriefing({ userId });
  return { said: b.text };
}

// ───────── Other skills ─────────
async function runSkillReminderSimple({ clean, lower, userId }) {
  if (!/eslat|remind|напомн/i.test(lower)) return null;
  // No time in the sentence → null, so the brain (reminder_add tool) handles it instead of a fake "done".
  const parsed = parseReminderRequest(clean || lower, new Date());
  if (!parsed || !userId) return null;
  try {
    await reminderCreateSafe({ userId, title: parsed.text, dueAt: parsed.when, channel: 'local', timezone: DEFAULT_TZ });
  } catch (e) {
    console.error('reminder save failed:', e?.message || e);
    return { said: reminderFailure(clean || lower) };
  }
  const hhmm = dayjs(parsed.when).tz(DEFAULT_TZ).format('HH:mm');
  return { said: reminderConfirmation(clean || lower, parsed.text, hhmm) };
}

async function runSkillInterestingFact({ clean, lower, userId }) {
  if (!/qiziq\s+fakt\s+ayt(?:\s+(.+))?|interesting\s+fact(?:\s+(.+))?/i.test(lower)) return null;
  const mUz = clean.match(/qiziq\s+fakt\s+ayt(?:\s+(.+))?/i);
  const mEn = clean.match(/interesting\s+fact(?:\s+(.+))?/i);
  const topic = (mUz?.[1] || mEn?.[1] || '').trim();
  const wl = mUz ? 'uz' : 'en';   // the phrase they used decides: "qiziq fakt ayt" → Uzbek, "interesting fact" → English
  let factText = null;
  if (topic) {
    factText = await wikiSummary(topic, wl) || await buildBriefAnswer(`interesting fact about ${topic}`, wl);
  } else {
    factText = await randomWikiFact(wl) || await buildBriefAnswer('random interesting fact', wl);
  }
  if (!factText) return { said: wl === 'uz' ? 'Uzr, hozir fakt topa olmadim.' : "Sorry, I couldn't find a fact right now." };
  stSet(userId, 'last:factTopic', topic || 'general', 30 * 60 * 1000);
  return { said: factText };
}

async function runSkillFeedbackLike({ lower, userId }) {
  if (!(/^\s*\byoqdi\b\.?\s*$/i.test(lower) || /^\s*\blike\b\s*$/i.test(lower))) return null;
  const topic = stGet(userId, 'last:factTopic') || 'general';
  await factCreateSafe({
    userId,
    key: `feedback:${topic}`,
    value: 'like',
    type: 'feedback',
    time: new Date().toISOString(),
    rating: 1
  });
  stSet(userId, 'pref:facts', { liked: true, tags: [topic] }, 60 * 60 * 1000);
  return { said: `Qabul qilindi! "${topic}" mavzusi yoqqanini eslab qoldim.` };
}

async function runSkillFeedbackDislike({ lower, userId }) {
  if (!(/^\s*\byoqmadi\b\.?\s*$/i.test(lower) || /^\s*\bdislike\b\s*$/i.test(lower))) return null;
  const topic = stGet(userId, 'last:factTopic') || 'general';
  await factCreateSafe({
    userId,
    key: `feedback:${topic}`,
    value: 'dislike',
    type: 'feedback',
    time: new Date().toISOString(),
    rating: -1
  });
  stSet(userId, 'pref:facts', { liked: false, tags: [] }, 60 * 60 * 1000);
  return { said: `Tushunarli. Keyingi safar "${topic}" o‘rniga boshqa mavzuni tanlayman.` };
}

// ✅ Tightened: explicit lookup-intent words ("haqida", "qidir", "google",
// etc.) still trigger immediately — those are unambiguous. But bare question
// words (kim/nima/qachon/qayerda/qancha/who/what/where/when) are extremely
// common in ordinary conversation ("nima qilyapsan?" / "qalaysan?") and were
// previously enough on their own to trigger a real web search + a second
// full OpenAI synthesis call before the message ever reached brain.llm.
// Those weak signals now also require an actual '?' AND at least 4 words,
// so they only fire for things that actually look like factual questions.
function shouldAttemptSearchQA(clean, lower) {
  const explicitLookupIntent =
    /\bhaqida\b/i.test(lower) || /\bqidir(ish|ib)?\b/i.test(lower) ||
    /\bsearch\b/i.test(lower) || /\bgoogle\b/i.test(lower) ||
    /\bizla\b/i.test(lower) || /\bfind\b/i.test(lower);

  if (explicitLookupIntent) return true;

  const hasQuestionWord =
    /\b(who|when|where|what|about|kim|nima|qachon|qayerda|qancha|ma(?:'|’)nosi)\b/i.test(lower);
  const hasQuestionMark = /[?？]/.test(clean);
  const substantial = clean.trim().split(/\s+/).filter(Boolean).length >= 3;

  return hasQuestionWord && hasQuestionMark && substantial;
}

async function runSkillSearchQA({ clean, lower }) {
  const hasSearchTrigger = shouldAttemptSearchQA(clean, lower);

  if (hasSearchTrigger) {
    const refined = clean
      .replace(/\bqidir(ish|ib)?\b/gi, ' ')
      .replace(/\bhaqida\b/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    const query = refined || clean;
    const brief = await buildBriefAnswer(query);

    // Junk filter — same as before
    const isJunk = !brief
      || brief.trim().length < 40
      || (brief.match(/\.\.\./g) || []).length >= 3
      || /^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d{1,2},\s+\d{4}/i.test(brief.trim())
      || /^\d{1,2}\s+(yan|fev|mar|apr|may|iyn|iyl|avg|sen|okt|noy|dek)/i.test(brief.trim());

    if (isJunk) {
      console.warn(`[search.qa] junk detected for query="${query}", falling through to brain.llm`);
      return null;
    }

    // ✅ KEY CHANGE: never return raw snippet — synthesize via LLM
    console.log(`[search.qa] snippet found for "${query}", synthesizing via LLM...`);

    try {
      const synthesis = await openai.chat.completions.create(
        {
          model: process.env.SHERZ_BRAIN_MODEL || 'gpt-6-luna',
          temperature: 0.5,
          messages: [
            {
              role: 'system',
              content: `Sen SHERZ — do'stona, aqlli, qisqa javob beradigan AI yordamchisan.
Sana quyida veb-qidiruv natijasi beriladi. Undan foydalanib, foydalanuvchiga natural, insoniy, va aniq javob ber.
QOIDALAR:
- Hech qachon xom snippet'ni copy-paste qilma
- TikTok, Twitter, Instagram kabi ijtimoiy tarmoq izlarini tilga olma
- Faqat real, foydali faktlarni ajrat
- Javob 2-4 jumladan iborat bo'lsin
- O'zbek yoki ingliz tilida, foydalanuvchi qaysi tilda yozgan bo'lsa shunda javob ber`,
            },
            {
              role: 'user',
              content: `Savol: "${query}"\n\nQidiruv natijasi:\n${brief}\n\nShu ma'lumotga asoslanib, qisqa va tabiiy javob ber.`,
            },
          ],
        },
        { timeout: 12000, maxRetries: 1 }
      );

      const synthesized = synthesis.choices[0]?.message?.content?.trim();

      if (!synthesized || synthesized.length < 10) {
        console.warn('[search.qa] LLM synthesis returned empty, falling through to brain.llm');
        return null;
      }

      console.log(`[search.qa] synthesis done: "${synthesized.slice(0, 80)}..."`);
      return { said: synthesized };

    } catch (err) {
      // If synthesis LLM call times out or fails, fall through to brain.llm
      console.warn('[search.qa] synthesis LLM failed, falling through to brain.llm:', err?.message);
      return null;
    }
  }

  return null;
}

function runSkillGreeting() { return { said: 'Salom, qanday yordam bera olaman?' }; }

// ── ensureGuestUser: isolated context/memory bootstrap for a guest_id ──
// Guarantees a real User row exists for that id BEFORE anything else
// touches it — without this, the first prisma.message.create()/fact write
// for a brand-new guest UUID hits a foreign-key constraint failure, since
// nothing upstream creates the row. Idempotent and cheap (upsert), safe to
// call on every request rather than just "the first".
async function ensureGuestUser(userId) {
  if (!userId || typeof userId !== 'string') {
    throw new Error('ensureGuestUser: userId is required');
  }
  try {
    const user = await prisma.user.upsert({
      where:  { id: userId },
      update: {}, // existing users/guests are left untouched — no data clobbered
      create: {
        id:   userId,
        name: userId.startsWith('guest_') ? 'Guest' : userId,
      },
    });
    return user;
  } catch (err) {
    console.error(`[ensureGuestUser] failed for userId=${userId}:`, err.message);
    // Non-fatal fallback — callers keep working with the id even if the
    // upsert itself failed (e.g. transient DB hiccup)
    return { id: userId, name: 'Guest' };
  }
}

// ── persistSkillTurn: message persistence for the SKILL-handled path ──
// runBrainFlow() already saves both sides of a turn internally (see its own
// prisma.message.create() calls) for messages that reach the LLM. But
// /api/chat and /api/chat-stream both return EARLY when a skill answers
// directly (runSkillCandidates returns truthy) — runBrainFlow is never
// called in that case, so that turn was never being saved at all. This
// covers that gap with the same ensureGuestUser-first, non-fatal-on-failure
// pattern runBrainFlow already uses, so both paths behave consistently.
async function persistSkillTurn(userId, userText, aiText, conversationId) {
  try {
    await ensureGuestUser(userId);
    await saveTurn(prisma, { userId, conversationId, userText, aiText });
  } catch (saveErr) {
    console.warn('[persistSkillTurn] message save failed (non-fatal):', saveErr.message);
  }
}

// ── Shared: skill-candidate matching (used by /handle-intent and /api/chat-stream) ──
// Pure extraction from /handle-intent — logic is byte-for-byte identical to
// before, just made callable from more than one route.
async function runSkillCandidates(clean, lower, userId) {
  const candidates = [
    // Odat skil
    { name: 'habit',            test: () => !!parseHabitSentence(clean),                           run: () => runSkillHabit({ clean, userId }) },

    // Context Memory / profilga yozish
    {
  name: 'profile.set',
  test: () =>
    /yoqtirgan\s+taomim/i.test(lower) ||
    /yoqtirgan\s+musiqa(m)?/i.test(lower) ||         // ← MUSIQA TRIGGER
    /uyg[oʼo'’]nish\s+vaqtim/i.test(lower) ||
    /ish\s+(jadvalim|grafigim)/i.test(lower) ||
    /menga\s+.+\s+yoqadi\b/i.test(lower) ||
    /menga\s+.+\s+yoqmaydi\b/i.test(lower) ||
    /qiziqaman\b/i.test(lower),

  run: () => runSkillProfileSet({ clean, lower, userId }),
},


    // Profilni ko'rsatish
    {
      name: 'profile.show',
      test: () =>
        /profilimni\s+ko['’]?rsat/i.test(lower) ||
        /\bprofilim\b/i.test(lower) ||
        /context\s+memory/i.test(lower) ||
        /uzoq\s+muddatli\s+xotira/i.test(lower),
      run: () => runSkillProfileShow({ userId })
    },

    // Eslab qolish / faktlar
    { name: 'remember',         test: () => /(?:^|\b)(?:eslab\s*qol|remember)\b/i.test(lower),     run: () => runSkillRemember({ clean, lower, userId }) },
    { name: 'facts.list',       test: () => /nimalarni\s+bilasan|men\s+haqimda/i.test(lower),      run: () => runSkillFactsList({ lower, userId }) },

    // To-do / reja skil-lari
    {
      name: 'todo.markDone',
      test: () => /(bajarildi\s+deb\s+belgilab\s+qo['’]y|bajarildi\s+deb\s+belgilab\s+qoy|bajarildi\s+deb\s+qoy|done\s+deb\s+belgilab\s+qo['’]y|done\s+deb\s+qoy)/i.test(lower),
      run: () => runSkillTodoMarkDone({ clean, lower, userId })
    },
    {
      name: 'todo.listToday',
      test: () => /(bugungi\s+reja|bugungi\s+plan|bugungi\s+rejani\s+ko['’]rsat|bugungi\s+rejam|bugungi\s+planim)/i.test(lower),
      run: () => runSkillTodoListToday({ userId })
    },
    { name: 'todo.create',      test: () => !!parseTodoSentence(clean),                           run: () => runSkillTodoCreate({ clean, lower, userId }) },

    // Jurnal
    {
      name: 'journal.save',
      // ✅ FIX: only trigger when user explicitly wants to save — not on plain "kayfiyat" mentions
      test: () => /(bugungi\s+kunim\b|jurnalga\s+yoz|kundaligimga\s+yoz)/i.test(lower),
      run: () => runSkillJournalSave({ clean, lower, userId })
    },
    {
      name: 'journal.summary',
      // ✅ FIX: require explicit "show journal" intent — not just the word "jurnal"
      test: () => /jurnal(ni)?\s+ko['']rsat|kunlik\s+jurnal|hafta\s+jurnal|oxirgi\s+7\s+kun/i.test(lower),
      run: () => runSkillJournalSummary({ lower, userId })
    },

    // Daily briefing
    {
      name: 'daily.briefing',
      test: () => /kunlik\s+sharh|daily\s+briefing|bugungi\s+sharh/i.test(lower),
      run: () => runSkillDailyBriefing({ userId })
    },

    // ✅ NEW: Conversational milestones — user asking about relationship
    // history/journey, not a points/badges system. See memory/milestones.js
    {
      name: 'milestone',
      test: () => /qachondan\s+beri|necha\s+kun(dan)?\s+beri|qancha\s+vaqt(dan)?\s+beri|bizning\s+tarix|qanday\s+o[‘’']zgardik|safarimiz|necha\s+marta\s+gaplash/i.test(lower),
      run: () => runSkillMilestone({ userId, prisma })
    },

    // Boshqa skill-lar
    { name: 'reminder.simple',  test: () => /eslat|remind|напомн/i.test(lower),                    run: () => runSkillReminderSimple({ clean, lower, userId }) },
    { name: 'fact.random',      test: () => /qiziq\s+fakt\s+ayt|interesting\s+fact/i.test(lower),  run: () => runSkillInterestingFact({ clean, lower, userId }) },
    {
      name: 'feedback.like',
      test: () => /^\s*\byoqdi\b\.?\s*$/i.test(lower) || /^\s*\blike\b\s*$/i.test(lower),
      run: () => runSkillFeedbackLike({ lower, userId })
    },
    {
      name: 'feedback.dislike',
      test: () => /^\s*\byoqmadi\b\.?\s*$/i.test(lower) || /^\s*\bdislike\b\s*$/i.test(lower),
      run: () => runSkillFeedbackDislike({ lower, userId })
    },

    // search.qa: tries wiki + web search for explicit search queries.
    // ✅ test() now mirrors the function's own trigger logic (shouldAttemptSearchQA)
    // instead of unconditionally matching everything — returns null for plain
    // conversation, which brain.llm handles below.
    { name: 'search.qa', test: () => false /* search-qa: retired — questions now go to the brain flow, which checks the web automatically (lib/webLookup.js) */, run: () => runSkillSearchQA({ clean, lower }) },
  ].sort((a, b) => skillScore(b.name) - skillScore(a.name));

  for (const c of candidates) {
    try {
      if (!c.test()) continue;
      const out = await c.run();
      if (out && out.said) {
        learnSkillHit(c.name, true);
        await logSkillFact(userId, c.name, true);
        return { said: out.said, skillName: c.name };
      } else {
        learnSkillHit(c.name, false);
        await logSkillFact(userId, c.name, false);
      }
    } catch (e) {
      console.error(`skill ${c.name} error:`, e);
      learnSkillHit(c.name, false);
      await logSkillFact(userId, c.name, false);
    }
  }
  return null; // no skill matched — caller falls through to brain.llm
}

// ── Quota/rate-limit detection + hard timeout guard ──
// Covers both: (a) OpenAI errors that DO surface with a 429 status, and
// (b) the OpenAI SDK's own internal retry/backoff on 429 silently eating
// many seconds before it ever rejects — which is what actually produces an
// "indefinitely hanging" SSE connection, not just an uncaught rejection.
const QUOTA_FALLBACK_MSG = "AI xizmatida balans yetarli emas yoki API ulanishida cheklov bor";
const TIMEOUT_FALLBACK_MSG = "Javob kechikdi. Iltimos, bir oz kutib, qayta urinib ko'ring.";
function isQuotaOrRateLimitError(err) {
  return err?.status === 429
    || err?.response?.status === 429
    || /\b429\b|quota|rate.?limit/i.test(err?.message || '');
}
function withFallbackTimeout(promise, ms, fallbackValue) {
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve(fallbackValue), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// ── Shared: LLM brain fallback flow (used by /handle-intent and /api/chat-stream) ──
// Pure extraction from /handle-intent's brain.llm block — same history load,
// same runBrain call, same persistence, same memory extraction, same error
// fallback strings. Accepts an optional onToken callback; when provided,
// runBrain streams real OpenAI tokens through it as they arrive.
// The user asked for a file, SHERZ asked a question, and this message just answers it → returns the original file request, else null.
async function docFollowUpFor(userId, clean, conversationId) {
  try {
    const history = await fetchContextForLLM(prisma, userId, { conversationId: (conversationId && conversationId !== 'new') ? conversationId : undefined });
    const h = (history || []).slice(-8);
    return docFollowUpRequest({ history: h, text: clean }) || await intentJudge({ history: h, text: clean });
  } catch { return null; }
}

const __guestKnown = new Set();   // people whose user row is known to exist (no database check per turn)
async function runBrainFlow(userId, clean, image, { onToken, expertMode = false, conversationId, conversation, docRequest = null, lang = null, voice = false, screen = null, control = false, langLock = false } = {}) {
    const __flowStart = Date.now();   // search-qa-fix3: lets the retry skip itself when the turn is already slow
  image = normalizeImage(image);   // null unless it is a genuine jpeg/png/webp/gif data URL within the size limit
  console.log(`[brain.llm] No specialist matched for userId=${userId}, routing to GPT brain`);
  try {
    // 🟢 Guest foydalanuvchini bazada tayyorlash (FK xatosini oldini olish uchun)
    // week2: guest check in parallel — started now, awaited just before the brain needs the user row; remembered per person after the first success
    const guestReady = __guestKnown.has(userId) ? null : ensureGuestUser(userId).then((u) => { if (u && u.createdAt) __guestKnown.add(userId); return u; });
    if (guestReady) guestReady.catch(() => {});   // never an "unhandled rejection"; the await below still reports a real failure

    // Load the NEWEST 20 turns (size-capped) for the context window.
    // (Was orderBy asc + take 20, which returned the OLDEST 20 messages ever.)
    // Which conversation is this? A Project turns on Work/Engineering mode (own, longer working memory);
    // the companion thread keeps the normal friend-mode brain.
    let conv = conversation || null;
    if (!conv) { try { conv = await resolveConversation(prisma, userId, conversationId); } catch (e) { /* non-fatal */ } }
    if (conv) conversationId = conv.id;
    if (conv) solutionsRuntime.onUserTurn({ userId, conv, text: clean });   // shared learning: "it worked" / "it didn't" (opt-in, fire-and-forget)
    const workMode = await loadWorkMode(prisma, userId, conv, clean);   // Project → Work mode; Work Space chat → + profile & matching skills

    let history = [];
    try {
      history = await fetchContextForLLM(prisma, userId, { conversationId: conv ? conv.id : undefined, ...(workMode ? WORK_CONTEXT : {}) });
    } catch (histErr) {
      console.warn('[brain.llm] history load failed (non-fatal):', histErr.message);
    }

    history = history.filter((m) => !isOldStart(m));
    const messages = [
      ...history,
      { role: 'user', content: clean || (image ? (image.meta && image.meta.kind === 'video' ? VIDEO_ONLY_PROMPT : IMAGE_ONLY_PROMPT) : clean) },
    ];
    if (expertMode && isScreenPicture(image)) messages[messages.length - 1].content = mediaContextFor(image) + '\n\n' + messages[messages.length - 1].content;      // (normal chat adds this line itself)

    if (guestReady) await guestReady;   // week2: the user row must exist before anything below writes for this person
    if (image && image.meta && image.meta.song && asksAboutVideoSound(clean)) {   // audio-id: the browser sent a clip and the music was recognised
      console.log('[media] video music identified by audio recognition');
      return { said: songReply(image.meta.song, lang || guessLang(clean)) };
    }
    if (image && image.meta && image.meta.kind === 'video' && !image.meta.transcript && !image.meta.song && asksAboutVideoSound(clean)) {   // audio-honest: the server never receives a video's sound
      console.log('[media] video sound question — answered honestly (no audio available)');
      return { said: noAudioReply(lang || guessLang(clean)) };
    }
    // Web lookup: does nothing unless the message asks for one (google / search / find / qidir / найди …). Never throws; never identifies a person from a face.
    let webContext = null;
    try { if (!isScreenPicture(image) && !(screen === 'can' && pointsAtSomething(clean) && !wantsWebLookup(clean))) webContext = await withFallbackTimeout(runWebLookup({ userId, text: clean, image, history, openai }), 15000, null); }   // a picture of the person's screen never goes to a search service and is not remembered for later
    catch (webErr) { console.warn('[web] lookup skipped:', webErr?.message || webErr); }
    // ✅ NEW: Expert Mode branches to runExpertTurn() here — everything
    // above (history load) and below (persistence, ActivitySignal, memory
    // compaction) stays identical for both paths; only which function
    // actually talks to the model differs.
    const directWeb = directAnswerFromWeb(webContext);   // a finished answer written from the search results → that is the reply
    if (directWeb && typeof onToken === 'function') { try { onToken(directWeb); } catch { /* ignore */ } }
    const brainResult = directWeb ? { content: directWeb } : expertMode
      ? await runExpertTurn({ userId, messages, prisma, image: Array.isArray(image) ? image[0] : (image ?? null), onToken, webContext, workMode, agentGate, helperHub, trust, runs: agentRuns, consent: agentConsent, autonomy: agentAutonomy, conventions, maxToolHops: 8, conversationId: conv ? conv.id : (conversationId || null), docRequest, lang, langLock })
      : await runBrain({ userId, messages, prisma, image: image ?? null, onToken, webContext, workMode, lang, langLock, voice, screen: image ? null : screen, control });
    if (brainResult?.control) console.log('[control] asked for by user ' + userId);
    if (brainResult?.look) return { said: '', look: true, conversationId };
    if (brainResult?.control) return { said: brainResult.content || '', control: brainResult.control, conversationId };      // not saved yet: the desktop app sends what really happened (/api/control/done)

    let said = brainResult?.content || brainResult?.said || null;
    if (said && !directWeb && !webContext && !expertMode && !image && Date.now() - __flowStart < 22000 && looksUnsure(said) && (isFactQuestion(clean) || wantsWebLookup(clean))) {   // search-qa: the answer admits it lacks the facts → look it up and answer from the results
      try {
        const retryAnswer = directAnswerFromWeb(await withFallbackTimeout(runWebLookup({ userId, text: clean, image: null, history, openai, force: true }), 12000, null));
        if (retryAnswer) { console.log('[web] replaced an unsure answer with a looked-up one'); said = retryAnswer; }
      } catch (retryErr) { console.warn('[web] retry skipped:', retryErr?.message || retryErr); }
    }
    // a made-up download link (sandbox:/…xlsx) must never reach the chat — nothing was created
    if (said && !expertMode && hasFakeFileLink(said)) said = stripFakeFileLinks(said) + '\n\n(Fayl hali yaratilmadi. Yaratish uchun yozing: «Excel fayl yaratib ber: …» — tayyor bo‘lganda haqiqiy yuklab olish tugmasi chiqadi.)';
    else if (said && !expertMode && hasFileCreationClaim(said)) said += FILE_NOT_CREATED_NOTE;
    if (brainResult?.meta?.timedOut || brainResult?.type === 'error') {   // fallback-fix: a timeout or an error is never saved as SHERZ's reply and never shows raw error text
      return { said: sysMsg(brainResult?.meta?.timedOut ? 'slow' : 'error', clean, lang) };
    }
    if (!said) {
      console.error('[brain.llm] runBrain returned empty content:', JSON.stringify(brainResult));
      return { said: sysMsg('empty', clean, lang) };
    }

    try {
      // ✅ FIX: Message.text is the real column (confirmed via schema.prisma) —
      // 'content' never existed on this model, hence "missing text: String" every time
      await saveTurn(prisma, { userId, conversationId, userText: image ? chatImageNote(clean, image) : clean, aiText: said });
    } catch (saveErr) {
      console.warn('[brain.llm] message save failed (non-fatal):', saveErr.message);
    }

    // ✅ NEW: ActivitySignal for the proactive engine's rhythm-gap detection.
    // Independent try/catch — must never block message persistence or the
    // reply itself if this fails. Note: this only fires for the brain.llm
    // path; a message fully handled by a skill (runSkillCandidates) doesn't
    // pass through here, so skill-only turns won't currently generate a
    // 'message_sent' signal — worth moving this to a shared spot both paths
    // hit if that gap matters for the rhythm-gap scoring.
    try {
      await prisma.activitySignal.create({
        data: {
          userId,
          kind: 'message_sent',
          metadata: { length: clean.length },
        },
      });
    } catch (signalErr) {
      console.warn('[brain.llm] activitySignal save failed (non-fatal):', signalErr.message);
    }

    if (clean) processUserMemory(userId, clean).catch(() => {});
    if (clean && !workMode && !expertMode) companion.learn({ userId, text: clean, emotion: brainResult?.userEmotion?.label }).catch(() => {});   // Companion growth: only plain Companion chats teach it — never Work Spaces or Projects

    // ✅ NEW: periodic conversation-chunk summarization (Option #2 — long-term
    // memory). Internally bails cheaply if there isn't enough uncompacted
    // history yet, so this is safe to call every turn.
    maybeCompactOldMessages({ userId, prisma }).catch(e =>
      console.warn('[memory-compaction] call failed (non-fatal):', e.message)
    );

    learnSkillHit('brain.llm', true);
    await logSkillFact(userId, 'brain.llm', true);
    return { said, control: brainResult?.control || null, plans: brainResult?.plans || [], consents: brainResult?.consents || [] };   // plans = Approval-Gate proposals waiting for the user

  } catch (brainErr) {
    console.error('[brain.llm] runBrain threw:', brainErr);
    learnSkillHit('brain.llm', false);
    await logSkillFact(userId, 'brain.llm', false);
    if (isQuotaOrRateLimitError(brainErr)) {
      return { said: sysMsg('busy', clean, lang) };
    }
    return { said: sysMsg('error', clean, lang) };
  }
}

// ✅ Reply tracking: a user message answers the last proactive ping, and a clear
// "Ha"/"Yo'q" answers the "go quiet?" ask. Fire-and-forget — it must never delay
// or break a chat turn.
function noteUserReplyForProactive(userId, text) {
  if (!userId || userId === 'anonymous') return;
  recordReplyToLastProactive({ prisma, userId, text }).catch((e) =>
    console.warn('⚠️ recordReplyToLastProactive skipped:', e?.message || e));
}

// Legacy & new: birlashtirilgan /handle-intent
app.post('/handle-intent', apiLimiter, isProd ? authRequired : optionalAuth, async (req, res) => {   // access-fix: was public + unlimited, every caller shared the user "anonymous"
  const { text = '' } = req.body || {};
  const userId = req.user?.id && req.user.id !== 'anonymous' ? req.user.id : (isProd ? null : 'u1'); // ✅ dev fallback
  if (!userId) return res.status(401).json({ ok: false, error: 'login required' });
  const clean = String(text || '').trim();
  const lower = clean.toLowerCase();

  if (!clean) return res.json({ ok: true, said: runSkillGreeting().said });

  noteUserReplyForProactive(userId, clean);
  const skillResult = await runSkillCandidates(clean, lower, userId);
  if (skillResult) {
    return res.json({ ok: true, said: skillResult.said });
  }

  // ── brain.llm: true LLM fallback — runs when NO specialist skill matched ──
  // This is the SHERZ GPT-4 brain. It has full memory context and emotion
  // awareness. It runs for all conversational input that specialists don't handle.
  const { said } = await runBrainFlow(userId, clean, req.body?.image, { lang: langFromBody(req.body), langLock: langLocked(req.body) });
  return res.json({ ok: true, said });
});

// Moslik uchun /api/ask → /handle-intent
// ── /api/chat alias: script.js calls this; proxies to /handle-intent ─────────
  // ── /api/auth/guest: issues a real JWT for a client-generated guest_id ──
// Safe in ALL environments (unlike /api/auth/dev-token, which stays
// deliberately disabled in production). This is the Master-Clone
// provisioning endpoint: each guest_id becomes its own isolated clone via
// ensureGuestUser (see previous message), then gets a real signed token so
// it can pass authRequired like any authenticated user.
app.post('/api/auth/guest', async (req, res) => {
  try {
    const guestId = String(req.body?.guestId || req.body?.userId || '').trim();
    if (!guestId || !guestId.startsWith('guest_')) {
      return res.status(400).json({ ok: false, error: 'guestId required (must start with "guest_")' });
    }

    const user = await ensureGuestUser(guestId); // provisions the isolated clone if new

    const { signJwt } = await import('./middleware/auth.js');
    const token = signJwt({ id: user.id, name: user.name });

    return res.json({ ok: true, token, user: { id: user.id, name: user.name } });
  } catch (err) {
    // ✅ Log the full error, not just .message — a bare message can be a
    // generic one-liner that doesn't distinguish "JWT_SECRET missing" from
    // "module import failed" from anything else. This is the exact line to
    // watch in Render's logs after the next request to this route.
    console.error('[auth/guest] error:', err.name, '-', err.message);
    console.error(err.stack);
    if (!process.env.JWT_SECRET) {
      console.error('[auth/guest] ⚠️ JWT_SECRET is not set in this environment — this is almost certainly the cause.');
    }
    return res.status(500).json({ ok: false, error: 'guest auth failed' });
  }
});

// ── GET /api/chat/history: one endless thread, cursor-paginated ──
// Query: ?limit=25 (max 100) &before=<nextCursor from the previous page>
// Returns the NEWEST page first; `messages` are oldest->newest within the page,
// plus { hasMore, nextCursor } for loading older pages as the user scrolls up.
// Identity comes from the verified token; the ?userId= fallback exists only
// outside production (it let anyone read anyone's history).
app.get('/api/chat/history', async (req, res) => {
  try {
    const userId = req.user?.id || (!isProd ? (req.query?.userId || 'u1') : null);
    if (!userId) {
      return res.status(401).json({ ok: false, error: 'login required' });
    }

    await ensureCompanion(prisma, userId);
    const page = await fetchPage(prisma, userId, {
      before: req.query?.before,
      limit:  req.query?.limit,
      conversationId: req.query?.conversationId || undefined,   // omit = whole history (legacy)
    });

    return res.json({ ok: true, ...page });
  } catch (e) {
    if (e instanceof RangeError) {
      return res.status(400).json({ ok: false, error: 'bad cursor' });
    }
    console.error('/api/chat/history error:', e);
    return res.status(500).json({ ok: false, error: 'history fetch failed' });
  }
});

// ── Conversations (sidebar): list / search / create / rename / delete ──
// Identity: verified token; outside production the ?userId= / body userId fallback matches the other routes.
const convUser = (req) => req.user?.id || (!isProd ? (req.query?.userId || req.body?.userId || 'u1') : null);

app.get('/api/conversations', async (req, res) => {
  try {
    const userId = convUser(req);
    if (!userId) return res.status(401).json({ ok: false, error: 'login required' });
    await ensureGuestUser(userId);
    const conversations = await listConversations(prisma, userId, { q: req.query?.q });
    return res.json({ ok: true, conversations });
  } catch (e) {
    console.error('/api/conversations list error:', e);
    return res.status(500).json({ ok: false, error: 'list failed' });
  }
});

app.post('/api/conversations', async (req, res) => {
  try {
    const userId = convUser(req);
    if (!userId) return res.status(401).json({ ok: false, error: 'login required' });
    await ensureGuestUser(userId);
    const conversation = await createProject(prisma, userId, { title: req.body?.title, description: req.body?.description });
    return res.status(201).json({ ok: true, conversation });
  } catch (e) {
    if (e instanceof RangeError) return res.status(400).json({ ok: false, error: e.message });
    console.error('/api/conversations create error:', e);
    return res.status(500).json({ ok: false, error: 'create failed' });
  }
});

app.patch('/api/conversations/:id', async (req, res) => {
  try {
    const userId = convUser(req);
    if (!userId) return res.status(401).json({ ok: false, error: 'login required' });
    const conversation = await updateConversation(prisma, userId, req.params.id, { title: req.body?.title, description: req.body?.description });
    if (!conversation) return res.status(404).json({ ok: false, error: 'not found' });
    return res.json({ ok: true, conversation });
  } catch (e) {
    if (e instanceof RangeError) return res.status(400).json({ ok: false, error: e.message });
    console.error('/api/conversations rename error:', e);
    return res.status(500).json({ ok: false, error: 'rename failed' });
  }
});

app.delete('/api/conversations/:id', async (req, res) => {
  try {
    const userId = convUser(req);
    if (!userId) return res.status(401).json({ ok: false, error: 'login required' });
    const removed = await deleteConversation(prisma, userId, req.params.id);
    if (!removed) return res.status(404).json({ ok: false, error: 'not found' });
    return res.json({ ok: true });
  } catch (e) {
    if (e instanceof RangeError) return res.status(400).json({ ok: false, error: e.message });
    console.error('/api/conversations delete error:', e);
    return res.status(500).json({ ok: false, error: 'delete failed' });
  }
});

// ── Delete chat messages: one (DELETE /api/messages/:id) or many (POST /api/messages/delete {ids}) ──
// Only the signed-in owner's rows can ever match; unknown / foreign ids are ignored, not reported.
const msgUser = (req) => req.user?.id || (!isProd ? (req.query?.userId || req.body?.userId || 'u1') : null);

app.delete('/api/messages/:id', async (req, res) => {
  try {
    const userId = msgUser(req);
    if (!userId) return res.status(401).json({ ok: false, error: 'login required' });
    const deleted = await deleteMessages(prisma, userId, [req.params.id]);
    if (!deleted.length) return res.status(404).json({ ok: false, error: 'not found' });
    return res.json({ ok: true, deleted });
  } catch (e) {
    if (e instanceof RangeError) return res.status(400).json({ ok: false, error: e.message });
    console.error('/api/messages delete error:', e);
    return res.status(500).json({ ok: false, error: 'delete failed' });
  }
});

app.post('/api/messages/delete', async (req, res) => {
  try {
    const userId = msgUser(req);
    if (!userId) return res.status(401).json({ ok: false, error: 'login required' });
    const deleted = await deleteMessages(prisma, userId, req.body?.ids);
    return res.json({ ok: true, deleted, count: deleted.length });
  } catch (e) {
    if (e instanceof RangeError) return res.status(400).json({ ok: false, error: e.message });
    console.error('/api/messages bulk delete error:', e);
    return res.status(500).json({ ok: false, error: 'delete failed' });
  }
});

import { chatImageMiddleware, normalizeImage, chatImageNote, IMAGE_ONLY_PROMPT, VIDEO_ONLY_PROMPT, isScreenPicture, mediaContextFor } from './lib/chatImage.js';
import { runWebLookup, tmpImageHandler, wantsWebLookup, directAnswerFromWeb, looksUnsure, isFactQuestion } from './lib/webLookup.js';   // web search for chat turns (only when the message asks for a lookup) // ✅ picture + text turns
import { prismaOptions, startWarmup } from './lib/db/warm.js';
import { sysMsg, guessLang } from './lib/sysMsg.js';
import { asksAboutVideoSound, noAudioReply, songReply, audioIdConfigured, identifySong } from './lib/audioId.js';   // audio-honest   // fallback messages in the person's language, never raw error text
const chatImage = chatImageMiddleware();
// audio-id: the browser cuts ~12 s of a video's sound (WAV) and asks who plays it. Needs AUDD_API_KEY; without it the reply is just { configured:false } and nothing is spent.
const audioClipUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 4 * 1024 * 1024, files: 1, fields: 4 } }).single('audio');
const audioIdDay = new Map();
app.post('/api/audio-id', (req, res) => {   // already behind the global /api auth gate
  audioClipUpload(req, res, async (err) => {
    try {
      if (err) return res.status(400).json({ ok: false, error: 'Could not read the audio clip.' });
      if (!audioIdConfigured()) return res.json({ ok: true, configured: false, song: null });
      const f = req.file;
      if (!f || !f.buffer || f.buffer.length < 20000 || f.buffer.slice(0, 4).toString('latin1') !== 'RIFF') return res.status(400).json({ ok: false, error: 'Send a WAV clip.' });
      const day = new Date().toISOString().slice(0, 10), k = String((req.user && req.user.id) || req.ip) + '|' + day;
      const used = audioIdDay.get(k) || 0;
      if (used >= (Number(process.env.AUDIO_ID_PER_DAY) || 10)) return res.status(429).json({ ok: false, error: 'Song recognition limit reached for today.' });
      audioIdDay.set(k, used + 1);
      if (audioIdDay.size > 5000) for (const kk of audioIdDay.keys()) if (!kk.endsWith('|' + day)) audioIdDay.delete(kk);
      const song = await identifySong(f.buffer, 'audio/wav');
      console.log(`[audio-id] user ${(req.user && req.user.id) || '-'}: ${song ? 'recognised' : 'no match'}`);
      return res.json({ ok: true, configured: true, song });
    } catch (e) { console.warn('[audio-id] failed:', e?.message || e); return res.json({ ok: true, configured: true, song: null }); }
  });
});

// ── Agent Approval Gate (Phase 1): plans are proposed, the USER approves, only then anything runs ──
const helperHub = makeHub({ prisma });
app.use('/api/helper', helperRouter({ hub: helperHub, isProd }));
const conventions = makeConventions({ prisma });             // Phase 3d: inferred naming/folder conventions + pinned rules
const trust = makeTrust({ prisma, conventions });                       // Phase 2: learns from approvals/edits/rejections (never bypasses the gate)
const agentConsent = makeConsent({ prisma });               // Phase 3: per-folder consent before file text reaches the model
const agentAutonomy = makeAutonomy({ prisma, consent: agentConsent, trust, helper: helperHub, isHalted: () => killSwitch.isEngaged('expert') });   // Phase 3c: per-tool auto-approval policy (all OFF by default)
const agentGate = makeGate({ prisma, isHalted: () => killSwitch.isEngaged('expert'), helper: helperHub, trust, autonomy: agentAutonomy });
const agentRuns = makeRuns({ prisma });                     // Phase 3: AgentRun — budgets, taint, self-correction

// Phase 3b: one follow-up model turn after a plan ran (or a folder was allowed). Same history, plus the system's result report.
async function agentBuildTurn({ userId, run, message }) {
  let conv = null; try { conv = await resolveConversation(prisma, userId, run.conversationId); } catch { /* non-fatal */ }
  const workMode = await loadWorkMode(prisma, userId, conv, run.goal || '');
  let history = [];
  try { history = await fetchContextForLLM(prisma, userId, { conversationId: conv ? conv.id : undefined, ...(workMode ? WORK_CONTEXT : {}) }); } catch (e) { console.warn('[agent.continue] history load failed (non-fatal):', e.message); }
  return runExpertTurn({ userId, messages: [...history, { role: 'user', content: message }], prisma, workMode, agentGate, helperHub, trust, runs: agentRuns, consent: agentConsent, autonomy: agentAutonomy, conventions, run, continuation: true, maxToolHops: 8, conversationId: conv ? conv.id : (run.conversationId || null) });
}
async function agentSaveReply({ userId, run, text }) {
  const conv = await resolveConversation(prisma, userId, run.conversationId);
  await prisma.message.create({ data: { userId, conversationId: conv.id, role: 'assistant', text } });
  await prisma.conversation.update({ where: { id: conv.id }, data: { updatedAt: new Date() } });
}
const spaceGeneratorLlm = async ({ system, user }) => {          // "Describe your role" → Work Space profile (JSON); the router falls back to a template if this throws
  const r = await openai.chat.completions.create({
    model: process.env.SHERZ_SPACE_GEN_MODEL || process.env.SHERZ_FAST_MODEL || 'gpt-6-luna',
    messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
    response_format: { type: 'json_object' }, temperature: 0.4, max_tokens: 700,
  }, { timeout: 20000 });
  return r.choices?.[0]?.message?.content || '';
};
const companionLlm = async ({ system, user }) => {          // extracts "teach me how to…" steps from a message (JSON); the module falls back to simple pattern rules if this throws
  const r = await openai.chat.completions.create({
    model: process.env.SHERZ_COMPANION_MODEL || process.env.SHERZ_FAST_MODEL || 'gpt-6-luna',
    messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
    response_format: { type: 'json_object' }, temperature: 0, max_tokens: 400,
  }, { timeout: 12000 });
  return r.choices?.[0]?.message?.content || '';
};
const companion = createCompanion({ prisma, llm: companionLlm });
const intentJudge = createIntentJudge({ llm: async ({ system, user }) => {
  const r = await openai.chat.completions.create({
    model: process.env.SHERZ_INTENT_MODEL || process.env.SHERZ_FAST_MODEL || 'gpt-6-luna',
    messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
    response_format: { type: 'json_object' }, temperature: 0, max_tokens: 40,
  }, { timeout: 4000 });
  return r.choices?.[0]?.message?.content || '';
} });

if (prisma.generatedFile) setFileStore(prismaFileStore(prisma));
else console.warn('[files] GeneratedFile model missing — using in-memory file store. Add prisma/Files.prisma.txt to schema.prisma and run: npx prisma db push');
app.use('/api/files', filesRouter({ isProd, ensureUser: ensureGuestUser }));   // Phase 5
app.use('/api/greeting', greetingRouter({ isProd, ensureUser: ensureGuestUser, service: createGreetingService({ openai, prisma }) }));   // fresh opening line for an empty chat
app.use('/api/spaces', spacesRouter({ prisma, isProd, ensureUser: ensureGuestUser, llm: spaceGeneratorLlm }));   // Phase 4
setCompanion(companion);
app.use('/api/companion', companionRouter({ companion, isProd, ensureUser: ensureGuestUser }));   // Brain panel: growth, learned style, rules, taught behaviors
// ── Web Push: needs prisma/PushSubscriptions.prisma.txt in schema.prisma + `npx prisma db push`, `npm i web-push`, and VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY / VAPID_SUBJECT in .env (npx web-push generate-vapid-keys) ──
const webPush = createWebPush({ prisma });
setPushNotifier(({ userId, text, meta }) => webPush.sendToUser(userId, { title: 'SHERZ', body: text, url: '/', tag: (meta && meta.boundaryDecision) || 'proactive' }));
if (!webPush.ready()) console.warn('[push] off — add the PushSubscription table and VAPID_* keys to enable notifications while the app is closed.');
app.use('/api/push', pushRouter({ service: webPush, isProd, ensureUser: ensureGuestUser }));
// ── Shared learning (opt-in, Work Space roles only): needs prisma/SharedSolutions.prisma.txt appended to schema.prisma + `npx prisma db push` ──
const solutionsService = createSharedSolutions({
  prisma,
  embed: async (text) => (await openai.embeddings.create({ model: process.env.OPENAI_EMBED_MODEL || 'text-embedding-3-small', input: text }, { timeout: 8000 })).data?.[0]?.embedding || null,
  llm: async ({ system, user }) => {
    const r = await openai.chat.completions.create({
      model: process.env.SHERZ_DISTILL_MODEL || process.env.SHERZ_FAST_MODEL || 'gpt-6-luna',
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
      response_format: { type: 'json_object' }, temperature: 0, max_tokens: 600,
    }, { timeout: 20000 });
    return r.choices?.[0]?.message?.content || '';
  },
});
const solutionsRuntime = createSolutionsRuntime({ prisma, service: solutionsService });
setSolutionsProvider(solutionsRuntime.provider);
if (!solutionsService.ready()) console.warn('[solutions] SharedSolution tables missing — shared learning is off. Append prisma/SharedSolutions.prisma.txt to schema.prisma and run: npx prisma db push && npx prisma generate');
app.use('/api/solutions', solutionsRouter({ service: solutionsService, isProd, ensureUser: ensureGuestUser }));
app.use('/api/agent', agentRouter({ gate: agentGate, trust, runs: agentRuns, consent: agentConsent, autonomy: agentAutonomy, conventions, evidence: (a) => skillDecision(prisma, a), buildTurn: agentBuildTurn, saveReply: agentSaveReply, isProd }));

app.post('/api/chat', chatImage, async (req, res) => {
  try {
    // Extract text from both naming conventions used by the frontend
    const text = String(req.body?.message || req.body?.text || '').trim();
    const userId = req.user?.id || (!isProd ? String(req.body?.userId || 'u1') : null);
    if (!userId) return res.status(401).json({ ok: false, error: 'login required' });
    const clean = text.trim();
    const lower = clean.toLowerCase();

    // ✅ Direct in-process call — was previously a self-fetch to
    // http://localhost:${PORT}/handle-intent, which is a fragile pattern to
    // carry into a hosted deployment. Uses the exact same shared logic
    // /handle-intent uses (runSkillCandidates/runBrainFlow), so behavior is
    // unchanged — just no internal HTTP hop.
    let said;
    let plans = [];
    let consents = [];
    let conversationId;
    let conversation;
    if (!clean && !req.body?.image) {
      said = runSkillGreeting().said;
    } else {
      // an owned id → that conversation (project or companion); omitted/unknown → the companion thread
      try { await ensureGuestUser(userId); conversation = await resolveConversation(prisma, userId, req.body?.conversationId); conversationId = conversation.id; }
      catch (convErr) { console.warn('[chat] conversation resolve failed (non-fatal):', convErr.message); }
      noteUserReplyForProactive(userId, clean);
      const docRequest = req.body?.image ? null : await docFollowUpFor(userId, clean, conversationId);   // answering SHERZ's question about a file → stay on that task
      const skillResult = (req.body?.image || docRequest) ? null : await runSkillCandidates(clean, lower, userId);
      if (skillResult) {
        said = skillResult.said;
        // ✅ NEW: this turn never reached runBrainFlow (which does its own
        // saving), so without this it was never persisted at all.
        await persistSkillTurn(userId, clean, said, conversationId);
      } else {
        const bf = await runBrainFlow(userId, clean, req.body?.image, { conversationId, conversation, docRequest, lang: langFromBody(req.body), langLock: langLocked(req.body), expertMode: !!docRequest || wantsDocFile(clean) });
        said = bf.said; plans = bf.plans || []; consents = bf.consents || [];
      }
    }

    return res.json({ ok: true, reply: said, said, conversationId, plans, consents });
  } catch (e) {
    console.error('/api/chat error:', e);
    res.status(500).json({ ok: false, error: 'chat failed' });
  }
});

// ── /api/chat-stream: real SSE token streaming ─────────
// Reuses the exact same runSkillCandidates/runBrainFlow that /handle-intent
// uses, so tone engine, facts, and memory logic are byte-for-byte identical
// to the non-streaming path — this endpoint only changes HOW the final text
// reaches the client, not how it's produced.
app.post('/api/chat-stream', chatImage, async (req, res) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders?.();

  const send = (event, data) => {
    try {
      res.write(`event: ${event}\n`);
      res.write(`data: ${JSON.stringify(data)}\n\n`);
    } catch (e) { /* client likely disconnected — ignore */ }
  };

  let closed = false;
  // ✅ FIX: listen on the RESPONSE. `req` 'close' also fires once the request body has been read (multer/busboy),
  // which set closed=true right away and silently dropped every chunk/ping/done of an image turn.
  res.on('close', () => { if (!res.writableEnded) closed = true; });

  const keepAlive = setInterval(() => { if (!closed) send('ping', {}); }, 15000);

  try {
    const text = String(req.body?.message || req.body?.text || '').trim();
    const userId = req.user?.id && req.user.id !== 'anonymous'
      ? req.user.id
      : (isProd ? null : (req.body?.userId || 'u1'));
    if (!userId) {   // access-fix: no shared "anonymous" user — a signed-out turn is refused
      send('error', { error: 'login required' }); send('done', { text: sysMsg('login', String(req.body?.message || req.body?.text || ''), langFromBody(req.body)) });
      return res.end();
    }
    const clean = text.trim();
    const lower = clean.toLowerCase();
    if (req.body?.image) console.log(`[chat-stream] image turn: user=${userId} textLen=${clean.length} image=${Math.round(String(req.body.image).length / 1024)}KB`);

    if (!clean && !req.body?.image) {
      const said = runSkillGreeting().said;
      send('chunk', { delta: said });
      send('done', { text: said });
      return res.end();
    }

    // which conversation is this turn part of? (owned id → that one; omitted/unknown → the companion thread)
    let conversationId;
    let conversation;
    try { await ensureGuestUser(userId); conversation = await resolveConversation(prisma, userId, req.body?.conversationId); conversationId = conversation.id; }
    catch (convErr) { console.warn('[chat-stream] conversation resolve failed (non-fatal):', convErr.message); }

    noteUserReplyForProactive(userId, clean);
    const docRequest = req.body?.image ? null : await docFollowUpFor(userId, clean, conversationId);   // answering SHERZ's question about a file ("Xarajatlar haqida") → stay on that task, no web lookup
    const skillResult = (req.body?.image || docRequest) ? null : await runSkillCandidates(clean, lower, userId);
    if (skillResult) {
      send('chunk', { delta: skillResult.said });
      // ✅ NEW: same gap as /api/chat — a skill-handled turn here never
      // reached runBrainFlow, so it was never being persisted.
      await persistSkillTurn(userId, clean, skillResult.said, conversationId);
      send('done', { text: skillResult.said, conversationId });
      return res.end();
    }

    // ✅ FIX (Issue 1): hard 25s ceiling on the brain call. runBrainFlow's own
    // catch already handles a 429 that surfaces as a rejection, but the
    // OpenAI SDK's internal retry/backoff on 429 can silently stall well
    // past that without ever rejecting — this is what was actually hanging
    // the SSE connection. On timeout we resolve with the same fallback
    // message instead of leaving the client waiting forever.
    // ✅ NEW: Expert Mode flag from the client — forwarded straight through
    // to runBrainFlow, which branches internally.
    // Phase 5: asking for an Excel/Word FILE switches Expert Mode on by itself (tools only exist there); the user still approves the plan.
    const autoDocs = wantsDocFile(clean) || !!docRequest;
    const expertMode = req.body?.expertMode === true || req.body?.expertMode === 'true' || autoDocs;
    if (autoDocs) console.log(`[docs] file request detected → Expert Mode on (user ${userId})`);

    // ✅ NEW: Expert Mode gets a longer ceiling — a multi-hop tool-calling
    // turn (web_fetch, code_analysis, etc. across up to 5 hops) can
    // legitimately take longer than the 25s tuned for a single normal-chat
    // call. Normal chat keeps the original 25s unchanged.
    let __deepTurn = false;
    try { const { pickDepth } = await import('./brain/depthRouter.js'); __deepTurn = pickDepth({ userId, userText: clean, workMode: !!workModeFor(conversation), expertMode, peek: true }).level === 'deep'; } catch (__e) { /* depth router is optional */ }
    if (__deepTurn && !closed && process.env.SHERZ_DEPTH_STATUS !== '0') send('status', { state: 'thinking', level: 'deep' });   // client may show a 'thinking' state
    const brainTimeoutMs = (expertMode || workModeFor(conversation) || __deepTurn) ? 90000 : (Number(process.env.SHERZ_CHAT_TIMEOUT_MS) || 40000);   // search-qa-fix3: a lookup + retry needs more than 25 s on a slow model call

    const { said, plans, consents, look, control } = await withFallbackTimeout(
      runBrainFlow(userId, clean, req.body?.image, {
        onToken: (delta) => { if (!closed) send('chunk', { delta }); },
        expertMode,
        conversationId,
        conversation,
        docRequest,
        lang: langLocked(req.body) ? langFromBody(req.body) : null,    // only when the language is locked; the website works as before
        langLock: langLocked(req.body),
        screen: screenMode(req.body),
        control: String(req.body?.canControl) === 'true',
      }),
      brainTimeoutMs,
      { said: sysMsg('slow', String(req.body?.message || req.body?.text || ''), langFromBody(req.body)) }
    );

    console.log(`[chat-stream] reply ready (${String(said || '').length} chars)${req.body?.image ? ' [image turn]' : ''}`);
    for (const p of (plans || [])) if (!closed) send('plan', p);   // Approve / Reject card in the chat
    for (const c of (consents || [])) if (!closed) send('consent', c);   // "May SHERZ read this folder?" card
    if (!closed) send('done', { text: said, conversationId, ...(look ? { look: true } : {}), ...(control ? { control } : {}) });

  } catch (e) {
    console.error('/api/chat-stream error:', e);
    // ✅ FIX (Issue 1): always resolve the stream with a 'done' event (not
    // just 'error') so the client's UI — which listens for 'done' to stop
    // its loading state — never hangs waiting on an event it doesn't handle.
    const fallback = sysMsg(isQuotaOrRateLimitError(e) ? 'busy' : 'error', String(req.body?.message || req.body?.text || ''), langFromBody(req.body));   // fallback-fix: never e.message
    if (!closed) {
      send('error', { error: fallback });
      send('done', { text: fallback });
    }
  } finally {
    clearInterval(keepAlive);
    if (!closed) { try { res.end(); } catch (e) {} }
  }
});

app.post('/api/ask', async (req, res) => {
  try {
    const text = String(req.body?.text || req.body?.message || '').trim();
    const userId = req.user?.id || (!isProd ? String(req.body?.userId || 'u1') : null);
    if (!userId) return res.status(401).json({ ok: false, error: 'login required' });
    const clean = text.trim();
    const lower = clean.toLowerCase();

    let said;
    if (!clean) {
      said = runSkillGreeting().said;
    } else {
      noteUserReplyForProactive(userId, clean);
      const skillResult = await runSkillCandidates(clean, lower, userId);
      said = skillResult ? skillResult.said : (await runBrainFlow(userId, clean, req.body?.image, { lang: langFromBody(req.body), langLock: langLocked(req.body) })).said
    }

    res.json({ ok: true, said });
  } catch (e) {
    console.error('/api/ask error:', e);
    res.status(500).json({ ok: false, error: 'ask failed' });
  }
});

const sttHits = new Map();   // cost-fix: speech-to-text is paid per minute of audio — at most STT_PER_HOUR (default 300) requests per person per hour
app.use('/api/stt', (req, res, next) => {
  if (req.method !== 'POST') return next();
  const k = String(req.user?.id || req.ip), now = Date.now(), lim = Number(process.env.STT_PER_HOUR) || 300;
  const hits = (sttHits.get(k) || []).filter((t) => now - t < 3600e3);
  if (hits.length >= lim) { sttHits.set(k, hits); return res.status(429).json({ ok: false, error: 'Too many voice requests — please try again a little later.' }); }
  hits.push(now); sttHits.set(k, hits);
  if (sttHits.size > 5000) for (const [u, v] of sttHits) if (!v.some((t) => now - t < 3600e3)) sttHits.delete(u);
  next();
});
app.use('/api/stt', sttRouter({ upload, getVocab: (uid) => (typeof sttVocab === 'function' ? sttVocab(uid) : '') }));   // before the old inline route below

// STT ping
app.get('/api/stt/ping', (_req, res) => {
  const ready = !!process.env.OPENAI_API_KEY;
  res.json({ ok: true, provider: ready ? 'openai-whisper' : 'none', ready });
});

// stt-vocab: names / places from the person's memory help Whisper spell them right
const sttVocabCache = new Map();   // userId -> { at, text }
async function sttVocab(userId) {
  try {
    if (!userId || !prisma?.fact) return '';
    const hit = sttVocabCache.get(userId); if (hit && Date.now() - hit.at < 60000) return hit.text;
    const rows = await Promise.race([
      prisma.fact.findMany({ where: { userId, OR: [{ type: null }, { type: { notIn: ['state', 'conversation_summary'] } }] }, orderBy: { updatedAt: 'desc' }, take: 60, select: { key: true, value: true } }),
      new Promise((r) => setTimeout(() => r(null), 400)),
    ]);
    if (!rows) return '';
    const SYS = /^(proactive|learn|last|skill|system|internal|tmp|cache|state|tone|memory_compaction)[_:]/i;
    const words = [];
    for (const f of rows) {
      if (SYS.test(String(f.key || ''))) continue;
      const v = String(f.value || '').trim();
      if (v.length >= 2 && v.length <= 30 && !/[.!?]\s/.test(v) && /\p{Lu}/u.test(v) && !words.includes(v)) words.push(v);   // short capitalised values = names, places, brands
    }
    const text = words.slice(0, 20).join(', ').slice(0, 240);
    sttVocabCache.set(userId, { at: Date.now(), text });
    return text;
  } catch { return ''; }
}

// STT endpoint (OpenAI Whisper)
app.post('/api/stt', upload.single('file'), async (req, res) => {
  try {
    const OPENAI_API_KEY = process.env.OPENAI_API_KEY || '';
    if (!OPENAI_API_KEY) return res.status(501).json({ ok: false, error: 'STT disabled (OPENAI_API_KEY yo‘q)' });

    const lang = (req.body?.lang || '').toString().slice(0, 5);
    const hint = (req.body?.hint || '').toString().slice(0, 5).toLowerCase();   // app language, only used to bias spelling
    let fileBuf = null, mime = null, filename = null;

    if (req.file?.buffer) {
      fileBuf = req.file.buffer;
      mime = req.file.mimetype || 'audio/webm';
      filename = req.file.originalname || `audio.${mime.split('/')[1] || 'webm'}`;
    } else if (req.body?.audio) {
      const m = String(req.body.audio).match(/^data:(audio\/[a-z0-9.+-]+);base64,(.+)$/i);
      if (!m) return res.status(400).json({ ok: false, error: 'audio (base64 data URL) noto‘g‘ri format' });
      mime = m[1];
      fileBuf = Buffer.from(m[2], 'base64');
      filename = `audio.${(mime.split('/')[1] || 'webm')}`;
    } else {
      return res.status(400).json({ ok: false, error: 'Fayl topilmadi: multipart "file" yoki JSON "audio" kerak' });
    }

    const fd = new FormData();
    const blob = new Blob([fileBuf], { type: mime || 'application/octet-stream' });
    fd.append('file', blob, filename);
    fd.append('model', 'whisper-1');
    // stt-no-language: never send `language` — whisper-1 rejects 'uz' (HTTP 400) and a forced language breaks mixed speech; Whisper auto-detects
    fd.append('response_format', 'verbose_json');
    const promptParts = [hint === 'uz' ? 'Assalomu alaykum. Bugun qanday ishlar qildik? Yaxshi, rahmat.' : '', await sttVocab(req.user?.id)].filter(Boolean);   // Uzbek (Latin) sample + the person's own names
    if (promptParts.length) fd.append('prompt', promptParts.join(' ').slice(0, 400));

    const r = await fetch('https://api.openai.com/v1/audio/transcriptions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${OPENAI_API_KEY}` },
      body: fd
    });
    const j = await r.json();
    if (!r.ok) {
      console.error('Whisper error:', j);
      return res.status(r.status).json({ ok: false, error: j.error?.message || 'whisper failed' });
    }

    return res.json({ ok: true, text: (j?.text || '').trim(), lang: (j?.language || lang || '').toString() });
  } catch (e) {
    console.error('STT error:', e);
    res.status(500).json({ ok: false, error: 'stt failed' });
  }
});

// picture search: SerpAPI fetches the picture from here for a few minutes (random 128-bit address, deleted right after the search). Outside /api on purpose — no login.
app.get('/media-tmp/:token', tmpImageHandler);

// ───────── Search diagnostics & manual endpoint ─────────
app.get('/api/search/diag', (_req, res) => {
  res.json({
    providers: {
      google_cse: !!(CSE_KEY && CSE_CX),
      serpapi: !!SERPAPI_KEY,
    },
    env: {
      GOOGLE_API_KEY: !!process.env.GOOGLE_API_KEY,
      GOOGLE_CSE_ID: !!process.env.GOOGLE_CSE_ID,
      SERPAPI_KEY: !!process.env.SERPAPI_KEY,
    }
  });
});

app.get('/api/search', async (req, res) => {
  if (isProd && (!req.user?.id || req.user.id === 'anonymous')) return res.status(401).json({ error: 'login required' });   // was open to anyone → anyone could burn the search quota
  try {
    const q = (req.query.q || '').toString().trim();
    if (!q) return res.status(400).json({ error: 'q is required' });
    const { provider, items } = await webSearch(q, 5);
    res.json({ provider, count: items.length, items });
  } catch (e) {
    console.error('search endpoint error:', e);
    res.status(500).json({ error: 'internal_error' });
  }
});

// ───────── Daily Briefing API ─────────
app.get('/api/daily-briefing', async (req, res) => {
  try {
    const userId = req.user?.id || (!isProd ? String(req.query?.userId || req.body?.userId || 'u1') : null); // ✅ FIX: JWT first, dev fallback
    if (!userId) return res.status(401).json({ ok: false, error: 'Unauthorized' });
    const briefing = await buildDailyBriefing({ userId });
    res.json({ ok: true, briefing });
  } catch (e) {
    console.error('daily-briefing error:', e);
    res.status(500).json({ ok: false, error: 'daily briefing failed' });
  }
});

// MVP custom endpoints (agar bo‘lsa)
registerMvpEndpoints(app, prisma);

// ✅ SSE ticket route (after the /api auth gate, so req.user is set)
streamTicketRoute(app, { isProd });
memoryRoute(app, prisma);

// ───────── Static ─────────
// perf: let browsers and the Cloudflare edge cache the site. HTML stays short-lived; sw.js and manifests are never cached.
// Rollback without a redeploy: SHERZ_STATIC_CACHE=0 in the environment restores the old revalidate-every-time behaviour.
app.use(express.static(path.join(__dirname, 'public'), {
  setHeaders(res, filePath) {
    if (process.env.SHERZ_STATIC_CACHE === '0') return;
    const f = String(filePath).replace(/\\/g, '/').toLowerCase();
    if (/\/(sw\.js|manifest\.json|manifest\.webmanifest)$/.test(f)) { res.setHeader('Cache-Control', 'no-cache'); return; }
    if (/\.html?$/.test(f)) { res.setHeader('Cache-Control', 'public, max-age=30, stale-while-revalidate=3600'); return; }
    if (/\.(js|css|png|jpe?g|gif|svg|webp|ico|woff2?|ttf)$/.test(f)) res.setHeader('Cache-Control', 'public, max-age=300, stale-while-revalidate=86400');
  },
}));

// 🔧 DEBUG: skill'ni to'g'ridan-to'g'ri test qilish uchun endpoint
app.post('/debug/run-skill', adminRequired, async (req, res) => {
  try {
    const { userId = req.user?.id || 'debug_user', name, args = {} } = req.body || {}; // ✅ prefer JWT

    if (!name) {
      return res.status(400).json({ ok: false, error: 'MISSING_SKILL_NAME' });
    }

    const result = await runSkill({
      userId,
      name,
      args,
      prisma,
    });

    res.json(result);
  } catch (err) {
    console.error('❌ /debug/run-skill error:', err);
    res.status(500).json({ ok: false, error: 'INTERNAL_ERROR', details: String(err.message || err) });
  }
});

// ───────── CRON (reminder trigger) ─────────
let stopCron = null;
let resumeCron = null; // ✅ Sprint 3: kill switch pauses/resumes the same task
// Delivers one due reminder: saved into the chat history (so it is there when the app opens),
// pushed live over SSE, and sent as a Web Push for when the app is closed.
async function deliverReminder({ userId, text, meta }) {
  const body = `⏰ ${text}`;
  let msgRow = null;
  if (hasModel('message')) msgRow = await prisma.message.create({ data: { userId, role: 'assistant', text: body } });   // throws → engine retries
  const id = `rem_${meta.reminderId}_${Date.parse(meta.scheduledFor)}`;               // stable → the client can drop duplicates
  try { ssePushToUser(userId, 'message', { id, role: 'assistant', content: body, meta: { ...meta, proactive: true, tone: 'neutral' }, ts: Date.now() }); } catch (e) { console.warn('[reminder] sse push failed:', e?.message || e); }
  try { Promise.resolve(webPush.sendToUser(userId, { title: 'SHERZ', body: text, url: '/', tag: 'reminder' })).catch(() => {}); } catch { /* never blocks delivery */ }
  return msgRow;
}
function startCron() {
  let running = false;   // a slow minute must not overlap the next one
  const task = cron.schedule('* * * * *', async () => {
    if (running || !hasModel('reminder')) return;
    running = true;
    try {
      const r = await runDueReminders({ prisma, deliver: deliverReminder, nextFromRRule });
      if (r.fired || r.failed) console.log('🔔 reminders:', JSON.stringify(r));
    } catch (e) { console.error('cron error', e); }
    finally { running = false; }
  });
  stopCron = () => task.stop();
  resumeCron = () => task.start();
}

// 🔍 DEBUG: Memory NLU + Fact saqlashni test qilish
app.get('/debug/memory-save-demo', adminRequired, async (req, res) => {
  try {
    const user = await prisma.user.upsert({
      where: { id: 'DEBUG_MEMORY_USER' },
      update: {},
      create: {
        id: 'DEBUG_MEMORY_USER',
        name: 'Debug Memory User',
      },
    });

    const text =
      "Mening eng sevimli taomim osh. Odatda ertalab 7:30 da uyg'onaman va latte ichishni yoqtiraman.";

    const nlu = await runNluForMemory(text);
    await saveMemoryFactsForUser(prisma, user.id, nlu.facts);

    return res.json({
      ok: true,
      user: user.id,
      extractedFacts: nlu.facts,
    });
  } catch (err) {
    console.error('debug/memory-save-demo error:', err);
    res.status(500).json({ ok: false, error: 'memory demo failed' });
  }
});

startCron();

// ───────── Sovereign admin layer: kill-switch runtime wiring + /admin routes ─────────
let proactiveRunnerHandle = null;
let backgroundHalted = killSwitch.isEngaged('background'); // true when booted with SHERZ_KILL_SWITCH=1

function startProactiveRunnerSafe() {
  if (proactiveRunnerHandle) return; // never run two tick chains
  proactiveRunnerHandle = startProactiveRunner({ prisma, timezone: DEFAULT_TZ });
}
function stopProactiveRunnerSafe() {
  if (!proactiveRunnerHandle) return;
  proactiveRunnerHandle.stop();
  proactiveRunnerHandle = null;
}

// Booted engaged: startCron() above already scheduled the task, so pause it.
if (backgroundHalted && stopCron) stopCron();

killSwitch.onChange((s) => {
  const halt = s.engaged && s.scopes.includes('background');
  if (halt === backgroundHalted) return; // only act on real transitions
  backgroundHalted = halt;
  if (halt) {
    stopProactiveRunnerSafe();
    if (stopCron) stopCron();
    console.warn('🛑 Kill switch: background halted (proactive runner + reminder cron).');
  } else {
    // A stopped runner can't be resumed (its `stopped` flag is one-way), so
    // releasing the switch starts a fresh one. Its first tick is 5-15 min out.
    startProactiveRunnerSafe();
    if (resumeCron) resumeCron();
    console.log('▶️ Kill switch released: background resumed.');
  }
});

warnIfAdminMisconfigured();
// Mounted at /admin, NOT /api: the /api gate skips auth entirely when
// NODE_ENV !== 'production', and admin must not inherit that.
app.use('/admin', adminRouter({
  prisma,
  resetFriendBrainState,
  getRuntimeStatus: () => ({
    proactiveRunner: proactiveRunnerHandle ? 'running' : 'stopped',
    reminderCron: backgroundHalted ? 'paused' : 'running',
    uptimeSec: Math.round(process.uptime()),
    nodeEnv: isProd ? 'production' : 'development',
  }),
}));

// ───────── SIMPLE TODO API (frontend uchun) ─────────

// Todo qo‘shish
app.post('/api/todo', async (req, res) => {
  try {
    const { text } = req.body || {};
    const userId = req.user?.id || (!isProd ? String(req.query?.userId || req.body?.userId || 'u1') : null); // ✅ FIX: JWT first, dev fallback
    if (!userId) return res.status(401).json({ ok: false, error: 'Unauthorized' });

    if (!text || !String(text).trim()) {
      return res
        .status(400)
        .json({ ok: false, error: 'text is required' });
    }

    const todo = await addTodo(prisma, userId.toString(), text.toString());

    return res.json({ ok: true, todo });
  } catch (e) {
    console.error('TODO create error:', e);
    return res
      .status(500)
      .json({ ok: false, error: 'todo_create_failed' });
  }
});

// Todo ro‘yxatini olish
app.get('/api/todos', async (req, res) => {
  try {
    const userId = req.user?.id || (!isProd ? String(req.query?.userId || req.body?.userId || 'u1') : null); // ✅ FIX: JWT first, dev fallback
    if (!userId) return res.status(401).json({ ok: false, error: 'Unauthorized' });

    const todos = await listTodos(prisma, userId, {
      includeDone: false,
      limit: 50,
    });

    return res.json({ ok: true, todos });
  } catch (e) {
    console.error('TODO list error:', e);
    return res
      .status(500)
      .json({ ok: false, error: 'todo_list_failed' });
  }
});


// ───────── Real-time voice (WebSocket /ws/voice) — voice-gateway ─────────
// One spoken turn = the same brain as /api/chat-stream (persona, memory, skills, safety, saving), with a spoken reply style.
// voice-speed: remember the user + conversation lookup (two database round trips) so later turns skip them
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
  try { await Promise.all([voicePrepare(userId, conversationId), prisma.$queryRaw`SELECT 1`]); } catch { /* the turn will retry */ }
}

let voiceGate = null;
app.post('/api/voice-screen', chatImage, (req, res) => {   // live voice: the picture SHERZ asked for (too big for the voice socket). Used once for the waiting question, never stored.
  const uid = req.user?.id || (!isProd ? String(req.body?.userId || 'u1') : null);
  if (!uid) return res.status(401).json({ ok: false, error: 'login required' });
  const image = normalizeImage(req.body?.image);
  if (!isScreenPicture(image)) return res.status(400).json({ ok: false, error: 'no picture' });
  return res.json({ ok: !!voiceGate?.screen(uid, image) });
});

app.post('/api/control/step', chatImage, controlRoute({ openai, isScreenPicture, isHalted: () => killSwitch.isEngaged('expert'), isProd }));
app.post('/api/control/done', controlDoneRoute({ isProd, save: (t) => saveTurn(prisma, t) }));      // the task and its real result become part of the conversation

async function voiceRunTurn({ userId, text, conversationId, lang, langLock = false, onToken, screen = null, image = null, control = false }) {
  return runWithTiming(async (tm) => {
    try {
      const clean = String(text || '').trim();
      const lower = clean.toLowerCase();
      let conversation, convId;
      try { ({ conversation, convId } = await voicePrepare(userId, conversationId)); }
      catch (convErr) { console.warn('[voice] conversation resolve failed (non-fatal):', convErr.message); }
      markTiming('conv_ready');
      noteUserReplyForProactive(userId, clean);
      const skillResult = image ? null : await runSkillCandidates(clean, lower, userId);
      markTiming('skills_done');
      if (skillResult) {
        onToken(skillResult.said);
        await persistSkillTurn(userId, clean, skillResult.said, convId);
        return { said: skillResult.said, conversationId: convId };
      }
      markTiming('flow_start');
      const r = await runBrainFlow(userId, clean, image, { onToken, expertMode: false, conversationId: convId, conversation, lang: lang || null, voice: true, langLock, screen, control });
      return { said: r.said, look: !!r.look, control: r.control || null, conversationId: convId };
    } finally {
      console.log('[voice-timing] ' + timingLine(tm));
    }
  });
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
    if (token) { const d = jwt.verify(token, process.env.JWT_SECRET); if (d?.sid && isSessionRevoked(d.sid)) return null; return d?.id ? d : null; }
  } catch { /* fall through */ }
  return isProd ? null : { id: 'u1' };                                    // same dev fallback as the HTTP routes
}


// ───────── Custom voice (ElevenLabs instant clone) — voice-clone ─────────
// one clone per person and per network address; the recording is never stored; the voice id never leaves the server
const voiceClone = createVoiceCloneService({
  store: prismaVoiceCloneStore(prisma),
  eleven: process.env.ELEVENLABS_API_KEY ? createElevenVoices({ apiKey: process.env.ELEVENLABS_API_KEY }) : null,
  secret: process.env.VOICE_CLONE_IP_SECRET || process.env.JWT_SECRET,
});
setVoiceResolver((uid) => voiceClone.voiceFor(uid));   // spoken replies use the person's active cloned voice
app.use('/api/voice-clone', voiceCloneRouter({ service: voiceClone, upload, verifyToken: voiceVerifyToken }));

// ───────── 404 & error handler ─────────
app.use(notFound);
app.use(errorHandler);

// ───────── Start ─────────
// -------- Start --------
const PORT = process.env.PORT || 3000;

(async () => {
  try {
    await prisma.$connect();
  } catch (err) {
    console.warn('Prisma connect warning:', err?.message || err);
  } finally {
    const voiceHttpServer = app.listen(PORT, '0.0.0.0', () => {
      voiceGate = attachVoiceGateway(voiceHttpServer, { verifyToken: voiceVerifyToken, runTurn: voiceRunTurn, onInterrupted: voiceOnInterrupted, warm: voiceWarm, getVoice: (uid) => voiceClone.voiceFor(uid), getVocab: (uid) => (typeof sttVocab === 'function' ? sttVocab(uid) : '') });  // voice-gateway
      console.log(
        `SHERZ server running: http://localhost:${PORT} (${isProd ? 'prod' : 'dev'})`
      );

      if (backgroundHalted) {
        console.warn('🛑 Kill switch engaged at boot — proactive runner NOT started.');
      } else {
        startProactiveRunnerSafe();
      }
    });
  }
})();


// Graceful shutdown
process.on('SIGINT', async () => {
  try {
    if (stopCron) stopCron();
    await prisma.$disconnect();
  } finally {
    process.exit(0);
  }
});
// crash guard: a rejected promise nobody awaited (a timer, a background job, a fire-and-forget save) is logged here
// instead of Node 22 treating it as fatal and dropping every active chat and voice socket.
// uncaughtException keeps Node's default (log + exit), so Render restarts into a clean state.
process.on('unhandledRejection', (reason) => {
  console.error('[unhandledRejection]', reason instanceof Error ? (reason.stack || reason.message) : reason);
});

process.on('SIGTERM', async () => {
  try {
    if (stopCron) stopCron();
    await prisma.$disconnect();
    } finally {
      process.exit(0);
    }
});

/// Har 1 soatda eskirgan mehmon foydalanuvchilarni o'chirib turadi
const guestPurgeTimer = setInterval(async () => {
  try {
    await purgeStaleGuests(prisma);
  } catch (err) {
    console.error('Error purging stale guests:', err);
  }
}, 60 * 60 * 1000);
guestPurgeTimer.unref(); // don't keep the process alive just for this timer