const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createConsoleCredentials, targetFor } = require('../src/main/consoleCredentials');

test('console login belongs to one server, platform and API token and can be forgotten', () => {
  const store = createConsoleCredentials();
  const connection = { url: 'https://server.test:3000', token: 'test-token' };
  const target = targetFor(connection, 'linux');
  const login = { username: 'user', password: 'test-password', userPassword: 'test-account-password' };
  assert.equal(store.load(target), null);
  store.save(target, login);
  assert.deepEqual(store.load(targetFor({ ...connection }, 'linux')), login);
  assert.equal(store.load(targetFor(connection, 'win32')), null);
  assert.equal(store.load(targetFor({ ...connection, token: 'other' }, 'linux')), null);
  assert.equal(store.load(targetFor({ ...connection, url: 'https://other.test' }, 'linux')), null);
  assert.doesNotMatch(target, /test-token|server\.test/);
  store.forget(target);
  assert.equal(store.load(target), null);
});
