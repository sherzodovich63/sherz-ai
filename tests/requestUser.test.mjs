import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveUserId } from '../lib/requestUser.js';

const PROD = { isProd: true }, DEV = { isProd: false };

test('logged-in user always wins — a userId in body/query is ignored (prod and dev)', () => {
  for (const o of [PROD, DEV]) assert.equal(resolveUserId({ user: { id: 'alice' } }, 'bob', o), 'alice');
});
test('production, not logged in → null (route answers 401), whatever userId is claimed', () => {
  for (const req of [{}, { user: null }, { user: { id: 'anonymous' } }]) {
    assert.equal(resolveUserId(req, 'bob', PROD), null);
    assert.equal(resolveUserId(req, undefined, PROD), null);
  }
});
test('dev only: claimed id, else LOCAL_USER', () => {
  assert.equal(resolveUserId({}, ' u1 ', DEV), 'u1');
  assert.equal(resolveUserId({}, '', DEV), 'LOCAL_USER');
  assert.equal(resolveUserId({}, undefined, DEV), 'LOCAL_USER');
});
test('default mode follows NODE_ENV at call time', () => {
  const old = process.env.NODE_ENV;
  try {
    process.env.NODE_ENV = 'production'; assert.equal(resolveUserId({}, 'bob'), null);
    process.env.NODE_ENV = 'development'; assert.equal(resolveUserId({}, 'bob'), 'bob');
  } finally { process.env.NODE_ENV = old; }
});
