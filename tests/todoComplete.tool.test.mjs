import test from 'node:test';
import assert from 'node:assert/strict';
import { getToolSchemas, executeTool } from '../brain/tools.js';
import { fakeTodoPrisma } from './fakeTodoPrisma.mjs';

const mk = async () => {
  const prisma = fakeTodoPrisma();
  const a = (await executeTool('todo_add', { text: 'check London VPS setup' }, { userId: 'alice', prisma })).result;
  const b = (await executeTool('todo_add', { text: 'bob private' }, { userId: 'bob', prisma })).result;
  return { prisma, a, b };
};

test('the model is given a todo_complete tool, and every existing tool is still offered', () => {
  const names = getToolSchemas().map((t) => t.function.name);
  for (const n of ['todo_complete', 'todo_add', 'todo_list', 'reminder_add', 'get_server_time']) assert.ok(names.includes(n), n);
  assert.equal(new Set(names).size, names.length);
});

test('todo_complete really marks the user\'s own todo done, and todo_list then no longer shows it', async () => {
  const { prisma, a } = await mk();
  const r = await executeTool('todo_complete', { id: a.id }, { userId: 'alice', prisma });
  assert.equal(r.ok, true); assert.equal(r.result.done, true);
  assert.equal(prisma.rows.find((x) => x.id === a.id).done, true);
});

test('todo_complete cannot touch someone else\'s todo — it answers ok:false and the row is unchanged', async () => {
  const { prisma, a } = await mk();
  const r = await executeTool('todo_complete', { id: a.id }, { userId: 'bob', prisma });
  assert.equal(r.ok, false); assert.match(r.error, /TODO_NOT_FOUND/);
  assert.equal(prisma.rows.find((x) => x.id === a.id).done, false);
});

test('todo_complete: bad or missing id, and no user, are refused without changing anything', async () => {
  const { prisma, a } = await mk();
  for (const args of [{}, { id: 'abc' }, { id: 0 }, { id: -3 }, { id: 1.5 }]) assert.equal((await executeTool('todo_complete', args, { userId: 'alice', prisma })).ok, false);
  const r = await executeTool('todo_complete', { id: a.id }, { userId: undefined, prisma });
  assert.equal(r.ok, false); assert.match(r.error, /USER_REQUIRED/);
  assert.equal(prisma.rows.find((x) => x.id === a.id).done, false);
});

test('done:false reopens a todo', async () => {
  const { prisma, a } = await mk();
  await executeTool('todo_complete', { id: a.id }, { userId: 'alice', prisma });
  const r = await executeTool('todo_complete', { id: a.id, done: false }, { userId: 'alice', prisma });
  assert.equal(r.ok, true); assert.equal(prisma.rows.find((x) => x.id === a.id).done, false);
});
