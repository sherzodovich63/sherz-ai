import test from 'node:test';
import assert from 'node:assert/strict';
import { parseReminderRequest as p, reminderConfirmation as c } from '../lib/reminderParse.js';
const NOW = new Date(2026, 10, 18, 15, 37, 0);
const mins = (r) => Math.round((r.when - NOW) / 60000);

test('the exact sentence from the screenshot', () => {
  const r = p('remind me after 2 minutes drinking wate', NOW);
  assert.equal(mins(r), 2); assert.equal(r.text, 'Drinking wate');
});
test('English variants', () => {
  assert.equal(mins(p('Remind me in 10 minutes to call mom', NOW)), 10);
  assert.equal(p('Remind me in 10 minutes to call mom', NOW).text, 'Call mom');
  assert.equal(mins(p('remind me to stretch in 1 hour', NOW)), 60);
  assert.equal(mins(p('remind me in an hour to eat', NOW)), 60);
  assert.equal(mins(p('remind me 5 minutes later to stand up', NOW)), 5);
});
test('Uzbek', () => {
  const r = p('2 daqiqadan keyin suv ichishni eslat', NOW);
  assert.equal(mins(r), 2); assert.equal(r.text, 'Suv ichishni');
  assert.equal(mins(p('menga 1 soatdan keyin eslatib qo‘y dori ichish', NOW)), 60);
});
test('Russian', () => {
  const r = p('напомни через 5 минут выпить воды', NOW);
  assert.equal(mins(r), 5); assert.equal(r.text, 'Выпить воды');
});
test('clock time: later today, or tomorrow when already past', () => {
  assert.equal(p('remind me at 18:30 to call', NOW).when.getHours(), 18);
  const t = p('remind me at 09:00 to run', NOW).when; assert.equal(t.getDate(), 19);
});
test('no time or not a reminder → null (brain handles it)', () => {
  assert.equal(p('remind me to call mom', NOW), null);
  assert.equal(p('eslatmalarimni ko‘rsat', NOW), null);
  assert.equal(p('how are you after 2 minutes', NOW), null);
  assert.equal(p('', NOW), null);
});
test('confirmation follows the language', () => {
  assert.match(c('remind me in 2 minutes x', 'X', '15:39'), /^Done/);
  assert.match(c('2 daqiqadan keyin eslat', 'X', '15:39'), /^Xo‘p/);
  assert.match(c('напомни через 2 минуты', 'X', '15:39'), /^Хорошо/);
});

import { reminderFailure as f } from '../lib/reminderParse.js';
test('reminderFailure: answers in the request language and never mentions billing', () => {
  assert.match(f('remind me in 5 minutes to stretch'), /couldn't save that reminder/);
  assert.match(f('5 daqiqadan keyin eslat'), /saqlab bo/);
  assert.match(f('напомни через 5 минут'), /Не удалось сохранить/);
  for (const s of ['remind me in 5 min', '5 daqiqadan keyin eslat', 'напомни через 5 минут']) assert.doesNotMatch(f(s), /balans|quota|billing|баланс/i);
});
