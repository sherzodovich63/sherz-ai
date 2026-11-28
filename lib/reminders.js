// lib/reminders.js
// ─────────────────────────────────────────────────────────────────
// SHERZ — one canonical reminder model + the engine that fires them.
//
// DB (prisma.reminder): text, scheduledFor, timezone, status, firedAt, userId
//   + kind  ('reminder' | 'todo' | 'habit')
//   + notes, rrule (optional)
// status: pending | fired | cancelled | done
//
// Older code (skills, /api/reminders, the sidebar) speaks title / dueAt /
// channel / 'todo_pending'. toDb() / fromDb() translate, so nothing else
// has to change and nothing writes a column that does not exist.
// ─────────────────────────────────────────────────────────────────

const STATUSES = new Set(['pending', 'fired', 'cancelled', 'done']);
const DAY_MS = 24 * 3600 * 1000;

export function kindFromLegacy(channel, notes) {
  if (channel === 'todo') return 'todo';
  if (channel === 'habit' || /habit:daily/i.test(notes || '')) return 'habit';
  return 'reminder';
}

export function statusFromLegacy(s) {
  if (s === 'todo_pending' || s === 'scheduled') return 'pending';
  if (s === 'todo_done') return 'done';
  return STATUSES.has(s) ? s : 'pending';
}

/** legacy/loose input → canonical DB row data */
export function toDb(input = {}) {
  const out = {};
  const text = input.text ?? input.title;
  if (text !== undefined) out.text = String(text).trim();
  const when = input.scheduledFor ?? input.dueAt;
  if (when !== undefined) out.scheduledFor = when instanceof Date ? when : new Date(when);
  if (input.userId !== undefined) out.userId = String(input.userId);
  if (input.timezone) out.timezone = String(input.timezone);
  if (input.notes !== undefined) out.notes = input.notes === null ? null : String(input.notes);
  if (input.rrule !== undefined) out.rrule = input.rrule || null;
  if (input.kind || input.channel !== undefined || input.notes !== undefined) {
    out.kind = input.kind || kindFromLegacy(input.channel, input.notes);
  }
  if (input.status !== undefined) out.status = statusFromLegacy(input.status);
  if (input.firedAt !== undefined) out.firedAt = input.firedAt;
  return out;
}

/** canonical DB row → row that still carries the legacy names */
export function fromDb(row) {
  if (!row) return row;
  const kind = row.kind || 'reminder';
  return {
    ...row,
    title: row.text,
    dueAt: row.scheduledFor,
    channel: kind === 'reminder' ? 'local' : kind,
    status: kind === 'todo' ? (row.status === 'done' ? 'todo_done' : 'todo_pending') : row.status,
    _status: row.status,
  };
}

/** legacy where → canonical where */
export function whereToDb(where = {}) {
  const w = { ...where };
  if (w.dueAt !== undefined) { w.scheduledFor = w.dueAt; delete w.dueAt; }
  if (w.channel !== undefined) { w.kind = kindFromLegacy(w.channel); delete w.channel; }
  if (typeof w.status === 'string') {
    if (w.status === 'todo_pending') { w.kind = 'todo'; w.status = 'pending'; }
    else if (w.status === 'todo_done') { w.kind = 'todo'; w.status = 'done'; }
    else if (w.status === 'scheduled') w.status = 'pending';
  }
  return w;
}

// ── the engine ───────────────────────────────────────────────────

function defaultNext(r, from) {
  return new Date(new Date(from).getTime() + DAY_MS);
}

/**
 * Next time a recurring reminder should fire, strictly after `now`.
 * Never returns a time in the past (server was off for days → skip ahead).
 */
export function nextOccurrence(r, now, { nextFromRRule } = {}) {
  let base = new Date(r.scheduledFor);
  for (let i = 0; i < 800; i++) {
    let next = null;
    if (r.rrule && nextFromRRule) {
      next = nextFromRRule(r.rrule, new Date(base.getTime() + 1000), r.timezone);
    } else if ((r.kind || 'reminder') === 'habit') {
      next = defaultNext(r, base);
    }
    if (!next) return null;
    if (next.getTime() > now.getTime()) return next;
    if (next.getTime() <= base.getTime()) return null; // rule is not advancing
    base = next;
  }
  return null;
}

/**
 * Fire every due reminder once.
 *   prisma  – the PrismaClient
 *   deliver – async ({ userId, text, meta }) → must throw if the message could not be stored
 *   now     – injectable clock
 * Safe to run on two instances: a reminder is CLAIMED with a conditional update
 * (pending → fired) and only the instance whose update changed a row delivers it.
 */
export async function runDueReminders({ prisma, deliver, now = new Date(), nextFromRRule, log = console, batch = 50 }) {
  const due = await prisma.reminder.findMany({
    where: { status: 'pending', kind: { in: ['reminder', 'habit'] }, scheduledFor: { lte: now } },
    orderBy: { scheduledFor: 'asc' },
    take: batch,
  });
  const result = { fired: 0, skipped: 0, failed: 0, rescheduled: 0 };

  for (const r of due) {
    const claim = await prisma.reminder.updateMany({
      where: { id: r.id, status: 'pending' },
      data: { status: 'fired', firedAt: now },
    });
    if (!claim.count) { result.skipped++; continue; }   // another instance got it

    const lateMs = now.getTime() - new Date(r.scheduledFor).getTime();
    try {
      await deliver({
        userId: r.userId,
        text: r.text,
        meta: {
          reminder: true,
          reminderId: r.id,
          kind: r.kind || 'reminder',
          scheduledFor: new Date(r.scheduledFor).toISOString(),
          late: lateMs > 10 * 60 * 1000,
        },
      });
      result.fired++;
    } catch (e) {
      result.failed++;
      log.error?.('[reminders] delivery failed', r.id, e?.message || e);
      // Retry next minute, but give up after a day so one bad row cannot loop forever.
      if (lateMs < DAY_MS) {
        await prisma.reminder.updateMany({ where: { id: r.id, status: 'fired' }, data: { status: 'pending', firedAt: null } });
      }
      continue;
    }

    const next = nextOccurrence(r, now, { nextFromRRule });
    if (next) {
      await prisma.reminder.updateMany({
        where: { id: r.id, status: 'fired' },
        data: { status: 'pending', scheduledFor: next },
      });
      result.rescheduled++;
    }
  }
  return result;
}
