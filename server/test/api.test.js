const { test } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createApp } = require('../src/server');
const { version } = require('../package.json');
const { HttpError } = require('../src/lib/errors');

test('health returns application status and version', async () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sfh-api-'));
  try {
    const response = await request(createApp({ host: '127.0.0.1', port: 3000, rootDir, apiToken: 'test-secret', nodeEnv: 'test' }))
      .get('/api/health').expect(200);
    assert.deepEqual(response.body, { status: 'ok', version });
  } finally {
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});

test('server info requires a bearer token', async () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sfh-api-'));
  const app = createApp({ host: '127.0.0.1', port: 3000, rootDir, apiToken: 'test-secret', nodeEnv: 'test' });
  try {
    await request(app).get('/api/server/info').expect(401);
    await request(app).get('/api/server/info?overview=1').expect(401);
    await request(app).get('/api/server/info').set('Authorization', 'Bearer wrong').expect(401);
    await request(app).get('/api/server/info').set('Authorization', 'Bearer test-secret').expect(200);

    const response = await request(app).get('/api/server/info').set('Authorization', 'Bearer test-secret').expect(200);
    assert.equal(response.body.version, version);
    assert.equal(response.body.nodeVersion, process.version);
    assert.equal(response.body.platform, process.platform);
    assert.equal(response.body.architecture, process.arch);
    assert.equal(typeof response.body.uptime, 'number');
    assert.equal(response.body.rootDir, fs.realpathSync(rootDir));
    assert.equal('apiToken' in response.body, false);
  } finally {
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});

test('tokens of different lengths are rejected without timing assumptions', async () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sfh-api-'));
  const app = createApp({ rootDir, apiToken: 'long-secret-token', port: 3000, host: '127.0.0.1', nodeEnv: 'test' });
  try {
    await request(app).get('/api/server/info').set('Authorization', 'Bearer x').expect(401);
  } finally {
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});

test('does not accept tokens from query parameters', async () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sfh-api-'));
  const app = createApp({ rootDir, apiToken: 'test-secret', port: 3000, host: '127.0.0.1', nodeEnv: 'test' });
  try {
    await request(app).get('/api/server/info?token=test-secret').expect(401);
  } finally {
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});

test('unknown route and parsing errors use the common format', async () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sfh-api-'));
  const app = createApp({ rootDir, apiToken: 'test-secret', port: 3000, host: '127.0.0.1', nodeEnv: 'test' });
  try {
    const unknown = await request(app).get('/missing').expect(404);
    assert.equal(unknown.body.error, 'NOT_FOUND');
    assert.equal(typeof unknown.body.message, 'string');

    const malformed = await request(app).post('/api/health').set('Content-Type', 'application/json').send('{').expect(400);
    assert.equal(malformed.body.error, 'BAD_REQUEST');
    const large = await request(app).post('/api/health').send({ value: 'x'.repeat(70000) }).expect(413);
    assert.equal(large.body.error, 'PAYLOAD_TOO_LARGE');
  } finally {
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});

test('unknown error statuses fall back to the internal error', () => {
  const error = new HttpError(999);
  assert.equal(error.status, 500);
  assert.equal(error.code, 'INTERNAL_SERVER_ERROR');
});

test('HTTP errors may expose a specific safe error code', () => {
  const error = new HttpError(413, 'Not enough space.', 'INSUFFICIENT_STORAGE');
  assert.equal(error.status, 413);
  assert.equal(error.code, 'INSUFFICIENT_STORAGE');
});
