import test from 'node:test';
import assert from 'node:assert/strict';
import { languageFactForChat as f, languageFactForMessages as fm } from '../lib/langDetect.js';

test('short but plainly English commands now carry the English fact', () => {
  for (const t of ['Add a todo: test one', "Mark todo 'test one' as done", 'Show my todos', 'Add a todo: check London VPS setup', 'delete my last note please'])
    assert.match(f(t), /message is English/, t);
});

test('Russian is recognised too', () => assert.match(f('привет как дела'), /message is Russian/));

test('Uzbek never turns into English or Russian — including Uzbek with English tech words', () => {
  for (const t of ["Yangi vazifa qo'shdim", 'men bugun ishga bordim', 'VPS sozlash kerak', 'ok mayli', 'check qil', 'deploy qilish kerak', 'Salom my friend', 'mening todo larim', 'bugun deadline bor', 'menga todo kerak', "Mark qilib qo'y done", 'bugun meeting bor', "my todo larimni ko'rsat", "my todo larimni ko'rsat please", 'add qil todo ni', 'show qil mening vazifalarimni', 'Assalomu alaykum, bugun qanday ishlar qildik?']) {
    const r = f(t);
    assert.ok(!/message is English|message is Russian\./.test(r), `${t} → ${r}`);
  }
});

test('no signal → empty string (the prompt keeps its normal language rule)', () => {
  for (const t of ['', 'ok', '👍', '12345', 'hi']) assert.equal(f(t), '');
});

test('messages-array helper reads the NEWEST user turn, including vision-array content', () => {
  assert.match(fm([{ role: 'user', content: 'Yangi vazifa qo\'shdim' }, { role: 'assistant', content: 'x' }, { role: 'user', content: 'Show my todos' }]), /English/);
  assert.match(fm([{ role: 'user', content: [{ type: 'text', text: 'Show my todos' }, { type: 'image_url', image_url: { url: 'x' } }] }]), /English/);
  assert.equal(fm([]), ''); assert.equal(fm(null), '');
});
