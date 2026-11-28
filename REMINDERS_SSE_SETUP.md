# Reminders + realtime stream fix — setup

**What this fixes**
0. Typing *"remind me after 2 minutes drinking water"* only got the reply "Eslatma tayyor (lokal)…" and nothing was saved: a placeholder skill answered every message containing "remind"/"eslat" and never created a reminder. It now parses the time (English, Uzbek, Russian; "after 2 minutes", "2 daqiqadan keyin", "через 5 минут", "at 18:30"), saves the reminder, and confirms with the real time. A sentence with no time is passed to the brain instead of getting a fake confirmation.
1. Reminders now actually fire. The old scheduler looked for `status: 'scheduled'` and the columns `title`/`dueAt`; reminders are created as `pending` with `text`/`scheduledFor`, so nothing ever matched, and even a match only wrote a log line. Now a due reminder is saved into the chat, pushed live, and sent as a Web Push (for when the app is closed).
2. `GET /api/reminders` returned **every user's reminders** to any signed-in user. All reminder routes (list, create, edit, delete, calendar export) are now scoped to the signed-in user.
3. The live stream trusted `?userId=` from the browser. It now uses a one-time signed ticket, so a user id from the client is ignored. `streamRoute` is registered once instead of twice.

**Needs the account-safety update first** (`isSessionRevoked` is imported from `lib/security.js`). You already have it.

## Step 1 — copy files (from this zip, same folders)
- `lib/reminders.js`, `lib/reminderParse.js`, `lib/sseTicket.js`, `routes/stream.js` (replaces the old one)
- `public/index.html` (replaces the old one: the app side of the stream)
- `tests/reminders.test.mjs`, `tests/reminderParse.test.mjs`, `tests/fakeReminderPrisma.mjs`

`routes/stream.js` imports `../realtime/sseHub.js` exactly as before; nothing changes there.

## Step 2 — database (additive, no data is touched)
In `prisma/schema.prisma`, inside `model Reminder`, replace:

```
  status       String    @default("pending") // pending | fired | cancelled
  createdAt    DateTime  @default(now())
  firedAt      DateTime?
```
with:
```
  status       String    @default("pending") // pending | fired | cancelled | done
  kind         String    @default("reminder") // reminder | todo | habit
  notes        String?
  rrule        String?
  createdAt    DateTime  @default(now())
  firedAt      DateTime?
```
and after `@@index([userId, status])` add:
```
  @@index([status, scheduledFor])
```
Then (same as last time, **not** `migrate dev`):
```
npx prisma db push
npx prisma generate
```
Do this **before** restarting the server: the new scheduler filters on `kind`.

## Step 3 — server.js (14 edits)
Edits 1–3 and 7–14 are exact SEARCH/REPLACE. Edits 4, 5, 6 replace a whole block: select from the first line shown to the last line shown, delete it, paste the new code.

### Edit 1 — Imports
**Search:**
```js
import { streamRoute } from './routes/stream.js';
```
**Replace with:**
```js
import { streamRoute, streamTicketRoute } from './routes/stream.js';
import { ssePushToUser } from './realtime/sseHub.js';
import { runDueReminders, toDb, fromDb, whereToDb } from './lib/reminders.js';
```

### Edit 2 — Stream route: register once, with ticket auth
**Search:**
```js
app.set('trust proxy', 1); // ✅ Render/Vercel sit behind a reverse proxy — needed for correct req.ip/req.secure and rate limiting
streamRoute(app);
```
**Replace with:**
```js
app.set('trust proxy', 1); // ✅ Render/Vercel sit behind a reverse proxy — needed for correct req.ip/req.secure and rate limiting
streamRoute(app, { isProd, isSessionRevoked });   // GET /api/stream — authenticates itself with a one-time ticket
```

### Edit 3 — Second streamRoute(app) becomes the ticket route
**Search:**
```js
// ✅ SSE stream route (proactive realtime uchun)
streamRoute(app);
memoryRoute(app, prisma);
```
**Replace with:**
```js
// ✅ SSE ticket route (after the /api auth gate, so req.user is set)
streamTicketRoute(app, { isProd });
memoryRoute(app, prisma);
```

### Edit 4 — Reminder storage layer (replace whole block)
Replace everything from the line
```
// Reminders (SAFE)
```
up to and including the line
```
}
```
(the old block, in full, is 77 lines) with:

```js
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
```

### Edit 5 — Reminders API routes (replace whole block)
Replace everything from the line
```
// ───────── Reminders API ─────────
```
up to and including the line
```
});
```
(the old block, in full, is 101 lines) with:

```js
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
```

### Edit 6 — Cron: fire real reminders and deliver them (replace whole function)
Replace everything from the line
```
function startCron() {
```
up to and including the line
```
}
```
(the old block, in full, is 29 lines) with:

```js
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
```

### Edit 7 — Habit skill: reminder needs the user
**Search:**
```js
    notes: `habit:daily @ ${timeStr}`,
    channel: 'habit',
    dueAt
  });
```
**Replace with:**
```js
    notes: `habit:daily @ ${timeStr}`,
    channel: 'habit',
    dueAt,
    userId
  });
```

### Edit 8 — Today todo list: only this user
**Search:**
```js
async function runSkillTodoListToday({ userId }) {
  const all = await reminderFindManySafe({});
```
**Replace with:**
```js
async function runSkillTodoListToday({ userId }) {
  const all = await reminderFindManySafe({ where: { userId } });
```

### Edit 9 — Mark todo done: only this user
**Search:**
```js
  // Barcha TODO vazifalarni olamiz
  const all = await reminderFindManySafe();
```
**Replace with:**
```js
  // Faqat shu foydalanuvchining TODO vazifalari
  const all = await reminderFindManySafe({ where: { userId } });
```

### Edit 10 — Briefing todos: only this user
**Search:**
```js
async function collectTodayTodos(userId) {
  const all = await reminderFindManySafe({});
```
**Replace with:**
```js
async function collectTodayTodos(userId) {
  const all = await reminderFindManySafe({ where: { userId } });
```

### Edit 11 — Briefing reminders: only this user
**Search:**
```js
async function collectTodayReminders(userId) {
  const all = await reminderFindManySafe({});
```
**Replace with:**
```js
async function collectTodayReminders(userId) {
  const all = await reminderFindManySafe({ where: { userId } });
```

### Edit 12 — Import the reminder parser

**Search:**
```js
import { runDueReminders, toDb, fromDb, whereToDb } from './lib/reminders.js';
```
**Replace with:**
```js
import { runDueReminders, toDb, fromDb, whereToDb } from './lib/reminders.js';
import { parseReminderRequest, reminderConfirmation } from './lib/reminderParse.js';
```

### Edit 13 — Reminder skill: really create the reminder (it used to just say "ready")

**Search:**
```js
async function runSkillReminderSimple({ lower }) {
  if (!/eslat|remind/i.test(lower)) return null;
  return { said: 'Eslatma tayyor (lokal). Kalendar navbatda.' };
}
```
**Replace with:**
```js
async function runSkillReminderSimple({ clean, lower, userId }) {
  if (!/eslat|remind|напомн/i.test(lower)) return null;
  // No time in the sentence → null, so the brain (reminder_add tool) handles it instead of a fake "done".
  const parsed = parseReminderRequest(clean || lower, new Date());
  if (!parsed || !userId) return null;
  await reminderCreateSafe({ userId, title: parsed.text, dueAt: parsed.when, channel: 'local', timezone: DEFAULT_TZ });
  const hhmm = dayjs(parsed.when).tz(DEFAULT_TZ).format('HH:mm');
  return { said: reminderConfirmation(clean || lower, parsed.text, hhmm) };
}
```

### Edit 14 — Router: pass the user and the original text to the reminder skill

**Search:**
```js
{ name: 'reminder.simple',  test: () => /eslat|remind/i.test(lower),                           run: () => runSkillReminderSimple({ lower }) },
```
**Replace with:**
```js
{ name: 'reminder.simple',  test: () => /eslat|remind|напомн/i.test(lower),                    run: () => runSkillReminderSimple({ clean, lower, userId }) },
```

## Step 4 — tests
```
node --test tests/reminders.test.mjs tests/reminderParse.test.mjs
```
Expect 21 passing. (They cover firing, no double-delivery, retry, missed/late reminders, daily habits, ticket security.)

## Step 5 — try it
1. Restart the server (`npm start`). The log should show the server start with no `Unknown argument` errors.
2. Rebuild the app as usual (sync-web, cap sync, assembleDebug) and install.
3. Tell SHERZ: *"Remind me in 2 minutes to drink water."* Within about a minute after the time, a message starting with ⏰ appears in the chat, even if you switched to another app (Web Push needs VAPID keys; the in-app message does not).
4. Server log shows `🔔 reminders: {"fired":1,...}`.
5. Open `/api/reminders` signed in as two different accounts: each sees only its own.

## Notes
- Recurring: a daily habit (and any reminder with an `rrule`) is moved to its next time after it fires. If the server was off for days it skips ahead instead of firing a backlog.
- A reminder missed while the server was down is delivered once when it comes back, marked `late` in its meta.
- Development only: outside production the old `?userId=` still works for the stream so local testing is unchanged. In production it is refused.
- Not changed: `script.js` has an old second stream client that only runs when the login layer is missing, so it never runs in the app.
