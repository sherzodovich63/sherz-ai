import test from 'node:test';
import assert from 'node:assert/strict';
import { foreignKind, mixingProfile } from '../lib/codeSwitch.js';
import { mixingDirective, withReplyGuards } from '../brain/replyGuards.js';

const mixed = ['Bugun meeting bor, deadline ham yaqin', 'Ertaga meetingga tayyorlanishim kerak', 'Deadlinega ulgurmayapman, juda stress', 'Shu project qiyin ekan'];
const clean = ['Bugun ob-havo qanday bo‘ladi?', 'Ertaga soat nechada uchrashamiz?', 'Men juda charchadim, hech narsa qilgim kelmayapti', 'Onamga qo‘ng‘iroq qilishim kerak'];

test('foreignKind: borrowed words vs native words', () => {
  assert.equal(foreignKind('meetingga', 'uz'), 'en');
  assert.equal(foreignKind('deadline-ga', 'uz'), 'en');
  assert.equal(foreignKind('kitob', 'uz'), null);
  assert.equal(foreignKind('ishlayapman', 'uz'), null);
});
test('profile: stems unify (deadline / Deadlinega) and habits are found', () => {
  const p = mixingProfile(mixed);
  assert.equal(p.base, 'uz');
  assert.ok(['light', 'heavy'].includes(p.level));
  const w = Object.fromEntries(p.words.map((x) => [x.word, x.count]));
  assert.ok(w.meeting >= 2 && w.deadline >= 2, JSON.stringify(p.words));
});
test('profile: clean writer → none; too little text → none', () => {
  assert.equal(mixingProfile(clean).level, 'none');
  assert.equal(mixingProfile(['meeting bor']).level, 'none');
  assert.equal(mixingProfile([]).level, 'none');
});
test('directive: mirrors only their words, clean when they are clean', () => {
  const d = mixingDirective(mixingProfile(mixed));
  assert.match(d, /meeting/); assert.match(d, /Do NOT add foreign words/);
  const c = mixingDirective(mixingProfile(clean));
  assert.match(c, /clean language/); assert.doesNotMatch(c, /Mirror/);
  assert.equal(mixingDirective(mixingProfile(['Salom'])), '');
});
test('withReplyGuards adds the style from the history, original prompt first', () => {
  const messages = mixed.map((t) => ({ role: 'user', content: t }));
  const out = withReplyGuards('BASE', { messages });
  assert.ok(out.startsWith('BASE')); assert.match(out, /mixed speech/);
  assert.doesNotMatch(withReplyGuards('BASE', { userText: 'Salom' }), /LANGUAGE STYLE/);
});
