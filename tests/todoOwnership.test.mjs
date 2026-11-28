import test from 'node:test';
import assert from 'node:assert/strict';
import { addTodo, listTodos, completeTodo, updateTodo, deleteTodo } from '../brain/todoService.js';
import { fakeTodoPrisma } from './fakeTodoPrisma.mjs';

async function setup() {
  const p = fakeTodoPrisma();
  const a = await addTodo(p, 'alice', 'alice task');
  const b = await addTodo(p, 'bob', 'bob task');
  return { p, a, b };
}

test('a user can complete and edit their own todo', async () => {
  const { p, a } = await setup();
  const done = await completeTodo(p, 'alice', a.id, true);
  assert.equal(done.done, true); assert.equal(done.userId, 'alice');
  const edited = await updateTodo(p, 'alice', a.id, '  new text ');
  assert.equal(edited.text, 'new text');
});

test('completeTodo: another user cannot touch it, and the row is unchanged', async () => {
  const { p, a } = await setup();
  await assert.rejects(() => completeTodo(p, 'bob', a.id, true), /TODO_NOT_FOUND/);
  assert.equal(p.rows.find(r => r.id === a.id).done, false);
});

test('updateTodo: another user cannot rewrite it, and the text is unchanged', async () => {
  const { p, a } = await setup();
  await assert.rejects(() => updateTodo(p, 'bob', a.id, 'hacked'), /TODO_NOT_FOUND/);
  assert.equal(p.rows.find(r => r.id === a.id).text, 'alice task');
});

test('a missing todo and someone else\'s todo give the same answer (no id probing)', async () => {
  const { p, a } = await setup();
  const other = await completeTodo(p, 'bob', a.id).catch(e => e.message);
  const missing = await completeTodo(p, 'bob', 9999).catch(e => e.message);
  assert.equal(other, missing);
});

test('no user id → refused, never "everyone" (Prisma ignores an undefined filter)', async () => {
  const { p, a } = await setup();
  for (const bad of [undefined, null, '']) {
    await assert.rejects(() => completeTodo(p, bad, a.id, true), /USER_REQUIRED/);
    await assert.rejects(() => updateTodo(p, bad, a.id, 'x'), /USER_REQUIRED/);
  }
  assert.equal(p.rows.find(r => r.id === a.id).done, false);
  assert.equal(p.rows.find(r => r.id === a.id).text, 'alice task');
});

test('empty text is still refused', async () => {
  const { p, a } = await setup();
  await assert.rejects(() => updateTodo(p, 'alice', a.id, '   '), /EMPTY_TEXT/);
});

test('existing behaviour unchanged: add, list (own only), delete (own only)', async () => {
  const { p, a, b } = await setup();
  assert.deepEqual((await listTodos(p, 'alice')).map(t => t.text), ['alice task']);
  assert.deepEqual(await deleteTodo(p, 'bob', a.id), { deletedCount: 0 });
  assert.deepEqual(await deleteTodo(p, 'alice', a.id), { deletedCount: 1 });
  assert.equal((await listTodos(p, 'bob')).length, 1);
});
