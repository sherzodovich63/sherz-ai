// tools/turn_closure.mjs — evals and training data for turn endings, from YOUR OWN conversations. Reads the database, never writes to it.
//   node tools/turn_closure.mjs export <userId> [limit]   → Downloads\closure-label.jsonl : fill "label" with habit | needed (and "better" if you would word the reply differently)
//   node tools/turn_closure.mjs score                     → how the current policy agrees with your labels
//   node tools/turn_closure.mjs dataset                   → Downloads\closure-pref.jsonl (chosen / rejected pairs) + closure-sft.jsonl; every 5th conversation is held out as *-eval
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import crypto from 'node:crypto';
import { splitClosing, signals, decide } from '../brain/turnClosure.js';
const dir = process.env.CLOSURE_DIR || path.join(os.homedir(), 'Downloads'), LABELS = path.join(dir, 'closure-label.jsonl');
const [cmd, userId, limit] = process.argv.slice(2);
const read = () => fs.readFileSync(LABELS, 'utf8').split(/\r?\n/).filter(Boolean).map((l, i) => { try { return JSON.parse(l); } catch { throw new Error(`closure-label.jsonl line ${i + 1} is not valid JSON`); } });
const write = (n, rows) => { const f = path.join(dir, n); fs.writeFileSync(f, rows.map((r) => JSON.stringify(r)).join('\n') + '\n'); console.log(`${rows.length} rows → ${f}`); };

/** rows: [{role,text,conversationId}] in time order → one record per reply that ends with a question */
export function records(rows) {
  const by = new Map(); for (const m of rows) { const k = m.conversationId || 'none'; (by.get(k) || by.set(k, []).get(k)).push({ role: m.role, content: m.text }); }
  const out = [];
  for (const [conv, ms] of by) ms.forEach((m, i) => {
    if (m.role !== 'assistant' || ms[i - 1]?.role !== 'user') return;
    const { body, closing } = splitClosing(m.content); if (!closing || !body) return;
    const context = ms.slice(Math.max(0, i - 8), i), s = signals({ userText: ms[i - 1].content, messages: context, text: m.content });
    out.push({ conv: crypto.createHash('sha256').update(conv).digest('hex').slice(0, 8), label: '', better: '', context, body, closing, policy: decide(s).act });
  });
  return out;
}
export function dataset(rows) {
  const pref = [], sft = [];
  for (const r of rows.filter((x) => ['habit', 'needed'].includes(x.label))) {
    const full = `${r.body} ${r.closing}`, good = r.better || (r.label === 'habit' ? r.body : full), bad = r.label === 'habit' ? full : r.body, held = parseInt(r.conv, 16) % 5 === 0;
    sft.push({ held, row: { messages: [...r.context, { role: 'assistant', content: good }] } });
    if (good !== bad) pref.push({ held, row: { prompt: r.context, chosen: [{ role: 'assistant', content: good }], rejected: [{ role: 'assistant', content: bad }] } });
  }
  return { pref, sft };
}
export function score(rows) {
  const l = rows.filter((r) => ['habit', 'needed'].includes(r.label)).map((r) => ({ ...r, act: decide(signals({ userText: r.context.at(-1)?.content, messages: r.context, text: `${r.body} ${r.closing}` })).act }));
  const n = (a, b) => l.filter((r) => r.label === a && r.act === b).length;
  return { labeled: l.length, habitDropped: n('habit', 'drop'), habitMissed: n('habit', 'keep'), neededKept: n('needed', 'keep'), neededLost: n('needed', 'drop') };
}
if (cmd === 'export') {
  if (!userId) { console.error('Give your own user id: node tools/turn_closure.mjs export <userId>'); process.exit(1); }
  if (fs.existsSync(LABELS)) { console.error('STOP: closure-label.jsonl already exists and may hold your labels. Rename it first.'); process.exit(1); }
  await import('dotenv/config'); const { PrismaClient } = await import('@prisma/client'); const prisma = new PrismaClient();
  try {
    const rows = (await prisma.message.findMany({ where: { userId, OR: [{ conversationId: null }, { conversation: { is: { kind: 'companion' } } }] }, orderBy: { createdAt: 'desc' }, take: Math.min(Number(limit) || 2000, 10000), select: { role: true, text: true, conversationId: true } })).reverse();
    const recs = records(rows), replies = rows.filter((m) => m.role === 'assistant').length;
    console.log(`${replies} replies, ${recs.length} end with a question (${replies ? Math.round(recs.length / replies * 100) : 0}%). The policy would drop ${recs.filter((r) => r.policy === 'drop').length}.`);
    write('closure-label.jsonl', recs);
  } finally { await prisma.$disconnect(); }
} else if (cmd === 'score') { const r = score(read()); console.log(r); console.log(r.neededLost ? `NOT READY: ${r.neededLost} needed question(s) would be lost.` : r.labeled < 100 ? 'No needed question lost, but label at least 100 before trusting this.' : 'Ready to try SHERZ_TURN_CLOSURE=on.'); }
else if (cmd === 'dataset') { const d = dataset(read()); for (const [k, v] of Object.entries(d)) { write(`closure-${k}.jsonl`, v.filter((x) => !x.held).map((x) => x.row)); write(`closure-${k}-eval.jsonl`, v.filter((x) => x.held).map((x) => x.row)); } }
else if (process.argv[1]?.endsWith('turn_closure.mjs')) console.log('Commands: export <userId> [limit] | score | dataset');
