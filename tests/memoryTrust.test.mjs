import { fileURLToPath } from 'node:url';
// tests/memoryTrust.test.mjs — "what did SHERZ remember for this answer?": the label builder, and the wiring from memory search to the chat line.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { summarizeUsedFacts } from '../lib/memoryUsed.js';

const read = (p) => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8');

test('labels: key + value, trimmed, de-duplicated, at most three, empty values skipped', () => {
  const out = summarizeUsedFacts([
    { id: 7, key: 'pref:coffee', value: 'qahva shakarsiz' },
    { id: 8, key: 'tip:buy-milk', value: 'sut olish kerak' },
    { id: 9, key: 'pref:coffee', value: 'Qahva shakarsiz' },                 // duplicate
    { id: 10, key: 'x', value: '   ' },                                       // nothing to show
    { id: 11, key: 'city', value: 'Toshkentda yashaydi ' + 'juda uzoq matn '.repeat(10) },
    { id: 12, key: 'extra', value: 'fourth' },
  ]);
  assert.equal(out.length, 3);
  assert.deepEqual(out[0], { id: '7', label: 'coffee: qahva shakarsiz' });
  assert.equal(out[1].label, 'buy milk: sut olish kerak');
  assert.ok(out[2].label.length <= 24 + 2 + 60 && out[2].label.endsWith('…'));
});

test('labels: any fact shape is accepted and nothing ever throws', () => {
  assert.deepEqual(summarizeUsedFacts(null), []);
  assert.deepEqual(summarizeUsedFacts('x'), []);
  assert.deepEqual(summarizeUsedFacts([null, 5, 'a', {}]), []);
  assert.deepEqual(summarizeUsedFacts([{ text: 'only text' }]), [{ id: null, label: 'only text' }]);
  assert.deepEqual(summarizeUsedFacts([{ key: 'note', value: 'plain note' }]), [{ id: null, label: 'plain note' }]);
  assert.equal(summarizeUsedFacts([{ value: 'a' }, { value: 'b' }, { value: 'c' }, { value: 'd' }], 2).length, 2);
});

test('wiring: memory search → system context → brain meta → runBrainFlow → the stream\'s "done" event → the chat line', () => {
  assert.match(read('brain/systemContext.js'), /faza5Used = summarizeUsedFacts\(relevantFacts\)/);
  assert.match(read('brain/systemContext.js'), /memoryUsed: faza5MemoryBlock \? faza5Used : \[\]/);
  assert.match(read('brain/brain.js'), /memoryInjected, memoryUsed \} = fullContext/);
  assert.match(read('brain/brain.js'), /used: memoryUsed \|\| \[\]/);
  assert.match(read('server.js'), /memory: brainResult\?\.meta\?\.faza5\?\.used \|\| \[\]/);
  assert.match(read('server.js'), /send\('done', \{ text: said, conversationId, memory: memory \|\| \[\] \}\)/);
  assert.match(read('public/index.html'), /memUsed = payload\.memory/);
  assert.match(read('public/index.html'), /window\.__sherzMemUsed\(wrap, memUsed\)/);
  assert.match(read('public/index.html'), /<script src="\/memory-used\.js" defer><\/script>/);
  assert.match(read('public/i18n.js'), /'Remembered', 'Eslab qolganim'/);
});

test('install script: running it again on the patched files changes nothing and reports "already done"', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'memtrust-'));
  for (const f of ['brain/systemContext.js', 'brain/brain.js', 'server.js', 'public/index.html', 'public/i18n.js', 'public/sherz-modern.css']) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.copyFileSync(new URL('../' + f, import.meta.url), path.join(dir, f));
  }
  const r = spawnSync(process.execPath, [fileURLToPath(new URL('../apply_memory_trust.mjs', import.meta.url))], { cwd: dir, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!/✓/.test(r.stdout), 'nothing new was changed');
  assert.equal((r.stdout.match(/already done/g) || []).length, 15);
  assert.ok(!fs.readdirSync(path.join(dir, 'brain')).some((f) => f.endsWith('.bak-memtrust')), 'no backup is written when nothing changes');
});

test('install script: a file whose anchor line is missing is reported, not silently skipped', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'memtrust-'));
  fs.mkdirSync(path.join(dir, 'brain'), { recursive: true }); fs.writeFileSync(path.join(dir, 'brain/systemContext.js'), 'export const x = 1;\n');
  const r = spawnSync(process.execPath, [fileURLToPath(new URL('../apply_memory_trust.mjs', import.meta.url))], { cwd: dir, encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /brain\/systemContext\.js: import — the line to change was not found/);
});
