const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadConfig, ConfigError } = require('../src/config');

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'sfh-config-'));
after(() => fs.rmSync(directory, { recursive: true, force: true }));
const missingFile = path.join(directory, 'missing.env');
const config = (env) => loadConfig({ env, envFile: missingFile });

test('reads settings from an env file', () => {
  const envFile = path.join(directory, 'test.env');
  const envDirectory = JSON.stringify(directory.replaceAll('\\', '/'));
  fs.writeFileSync(envFile, `HOST=127.0.0.1\nPORT=3210\nROOT_DIR=${envDirectory}\nAPI_TOKEN=test-secret\nNODE_ENV=test\n`);
  const result = loadConfig({ env: {}, envFile });
  assert.equal(result.host, '127.0.0.1');
  assert.equal(result.port, 3210);
  assert.equal(result.rootDir, path.resolve(directory));
  assert.equal(result.nodeEnv, 'test');
  assert.equal(result.apiToken, 'test-secret');
  assert.equal(result.maxUploadSize, 10737418240);
});

test('uses defaults and respects environment overrides', () => {
  const result = config({ ROOT_DIR: directory, API_TOKEN: 'test-secret' });
  assert.equal(result.port, 3000);
  assert.equal(result.host, '0.0.0.0');
  const envFile = path.join(directory, 'override.env');
  fs.writeFileSync(envFile, 'PORT=3210\nAPI_TOKEN=test-secret\n');
  assert.equal(loadConfig({ env: { ROOT_DIR: directory, PORT: '4321', API_TOKEN: 'test-secret' }, envFile }).port, 4321);
});

test('requires an existing absolute directory', () => {
  for (const root of [undefined, '', 'relative', path.join(directory, 'missing')]) {
    assert.throws(() => config({ ROOT_DIR: root, API_TOKEN: 'test-secret' }), ConfigError);
  }
  const file = path.join(directory, 'file');
  fs.writeFileSync(file, '');
  assert.throws(() => config({ ROOT_DIR: file, API_TOKEN: 'test-secret' }), ConfigError);
});

test('rejects invalid ports and environment names', () => {
  for (const port of ['', '0', '65536', '-1', '1.5', '3000abc']) {
    assert.throws(() => config({ ROOT_DIR: directory, PORT: port, API_TOKEN: 'test-secret' }), ConfigError);
  }
  assert.throws(() => config({ ROOT_DIR: directory, API_TOKEN: 'test-secret', NODE_ENV: 'unknown' }), ConfigError);
  assert.throws(() => config({ ROOT_DIR: directory, API_TOKEN: 'test-secret', HOST: '' }), ConfigError);
});

test('requires a non-empty API token', () => {
  assert.throws(() => config({ ROOT_DIR: directory }), ConfigError);
  assert.throws(() => config({ ROOT_DIR: directory, API_TOKEN: '' }), ConfigError);
  assert.throws(() => config({ ROOT_DIR: directory, API_TOKEN: '   ' }), ConfigError);
});

test('validates upload size', () => {
  for (const size of ['', '0', '-1', '1.5', '1MB']) {
    assert.throws(() => config({ ROOT_DIR: directory, API_TOKEN: 'test-secret', MAX_UPLOAD_SIZE: size }), ConfigError);
  }
  assert.equal(config({ ROOT_DIR: directory, API_TOKEN: 'test-secret', MAX_UPLOAD_SIZE: '2048' }).maxUploadSize, 2048);
});

test('console is opt-in and requires a separate password and paired TLS paths', () => {
  const env = { ROOT_DIR: directory, API_TOKEN: 'api-token-test' };
  assert.equal(config(env).consolePassword, '');
  assert.throws(() => config({ ...env, CONSOLE_PASSWORD: env.API_TOKEN }), ConfigError);
  assert.throws(() => config({ ...env, CONSOLE_PASSWORD: 'short' }), ConfigError);
  assert.throws(() => config({ ...env, TLS_KEY_FILE: 'key.pem' }), ConfigError);
  assert.equal(config({ ...env, CONSOLE_PASSWORD: 'console-test-password' }).consolePassword, 'console-test-password');
});
