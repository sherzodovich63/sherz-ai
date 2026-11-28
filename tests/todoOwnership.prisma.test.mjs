// Runs the SAME ownership checks against the REAL Prisma client.
// Safe: uses two throw-away user ids (zz_own_test_*) and deletes only their rows. Never touches real users.
// Run from project root:  node --env-file=.env --test tests/todoOwnership.prisma.test.mjs
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { PrismaClient } from '@prisma/client';
import { addTodo, completeTodo, updateTodo, deleteTodo } from '../brain/todoService.js';

const prisma = new PrismaClient();
const A = 'zz_own_test_alice_' + Date.now();
const B = 'zz_own_test_bob_' + Date.now();
after(async () => {
  await prisma.todo.deleteMany({ where: { userId: { in: [A, B] } } });
  await prisma.$disconnect();
});

test('real Prisma: owner works, other user is refused, rows untouched, return value is the updated row', async () => {
  const t = await addTodo(prisma, A, 'alice task');

  const done = await completeTodo(prisma, A, t.id, true);
  assert.equal(done.id, t.id); assert.equal(done.done, true); assert.equal(done.userId, A);
  const edited = await updateTodo(prisma, A, t.id, ' edited ');
  assert.equal(edited.text, 'edited');

  await assert.rejects(() => completeTodo(prisma, B, t.id, false), /TODO_NOT_FOUND/);
  await assert.rejects(() => updateTodo(prisma, B, t.id, 'hacked'), /TODO_NOT_FOUND/);
  assert.deepEqual(await deleteTodo(prisma, B, t.id), { deletedCount: 0 });

  const row = await prisma.todo.findUnique({ where: { id: t.id } });
  assert.equal(row.done, true); assert.equal(row.text, 'edited');

  for (const bad of [undefined, null, '']) {
    await assert.rejects(() => completeTodo(prisma, bad, t.id, false), /USER_REQUIRED/);
    await assert.rejects(() => updateTodo(prisma, bad, t.id, 'x'), /USER_REQUIRED/);
  }
  assert.equal((await prisma.todo.findUnique({ where: { id: t.id } })).done, true);
});
