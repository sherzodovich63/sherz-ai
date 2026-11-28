// check-ai.mjs — is it billing, or is it our code?   Run in the project folder:
//     node --env-file=.env check-ai.mjs
// Three independent checks, each prints PASS or FAIL with the real reason.
import OpenAI from 'openai';
import { PrismaClient } from '@prisma/client';

const model = process.env.SHERZ_BRAIN_MODEL || 'gpt-4.1-mini';
const show = (ok, name, extra = '') => console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`);
const why = (e) => `status=${e?.status ?? '-'} code=${e?.code ?? e?.error?.code ?? '-'} msg=${String(e?.message || e).slice(0, 220)}`;

if (!process.env.OPENAI_API_KEY) { show(false, 'OPENAI_API_KEY', 'not set (did you run with --env-file=.env ?)'); process.exit(1); }
const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY, maxRetries: 0, timeout: 30000 });

// 1) plain chat — this is what normal conversation uses
let t = Date.now();
try {
  const r = await openai.chat.completions.create({ model, messages: [{ role: 'user', content: 'Say OK.' }], max_tokens: 5 });
  show(true, `1. plain chat (${model})`, `${Date.now() - t} ms, reply "${r.choices[0].message.content}"`);
} catch (e) { show(false, `1. plain chat (${model})`, why(e) + (e?.status === 429 ? '   <-- REAL billing/quota/rate-limit problem' : '')); }

// 2) the same call with the reminder tool — this is what a reminder message uses
t = Date.now();
try {
  const r = await openai.chat.completions.create({
    model, max_tokens: 80,
    messages: [{ role: 'user', content: 'Remind me in 2 minutes to drink water.' }],
    tools: [{ type: 'function', function: { name: 'reminder_add', description: 'Add a reminder', parameters: { type: 'object', properties: { text: { type: 'string' }, whenIso: { type: 'string' } }, required: ['text'], additionalProperties: false } } }],
    tool_choice: 'auto',
  });
  const call = r.choices[0].message.tool_calls?.[0];
  show(true, '2. chat with the reminder tool', `${Date.now() - t} ms, ${call ? 'tool call: ' + call.function.arguments : 'answered in text'}`);
} catch (e) { show(false, '2. chat with the reminder tool', why(e) + (e?.status === 429 ? '   <-- billing/quota/rate-limit' : '')); }

// 3) the database path a reminder takes (creates a row, reads it back, deletes it)
const prisma = new PrismaClient();
try {
  const row = await prisma.reminder.create({ data: { userId: '__check__', text: 'check', scheduledFor: new Date(Date.now() + 3600e3), timezone: 'Asia/Tashkent', status: 'pending', kind: 'reminder' } });
  const back = await prisma.reminder.findFirst({ where: { id: row.id, userId: '__check__', kind: 'reminder' } });
  await prisma.reminder.delete({ where: { id: row.id } });
  show(!!back, '3. database: create / read / delete a reminder (with the new "kind" field)');
} catch (e) { show(false, '3. database: reminder create/read/delete', String(e?.message || e).split('\n').filter(Boolean).slice(-3).join(' | ') + '   <-- run: npx prisma db push && npx prisma generate'); }
finally { await prisma.$disconnect(); }
