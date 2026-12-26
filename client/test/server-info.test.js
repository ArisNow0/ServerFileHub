const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { version } = require('../../server/package.json');
const { createApp } = require('../../server/src/server');
const {
  connectToServer,
  validateServerInfoResponse
} = require('../src/main/serverClient');

test('ServerClient reads the actual server info response through Bearer auth', async (t) => {
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sfh-server-info-'));
  const server = createApp({
    host: '127.0.0.1',
    port: 0,
    rootDir,
    apiToken: 'server-info-test-token',
    maxUploadSize: 1048576,
    nodeEnv: 'test'
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
    await fs.rm(rootDir, { recursive: true, force: true });
  });

  const result = await connectToServer({
    url: `http://127.0.0.1:${server.address().port}`,
    token: 'server-info-test-token',
    timeoutMs: 2000
  });

  assert.equal(result.info.version, version);
  assert.equal(result.info.nodeVersion, process.version);
  assert.equal(result.info.platform, process.platform);
  assert.equal(result.info.architecture, process.arch);
  assert.equal(result.info.maxUploadSize, 1048576);
  assert.equal(result.info.rootDir, await fs.realpath(rootDir));
  assert.ok(Number.isFinite(result.info.uptimeSeconds));
  assert.deepEqual(Object.keys(result.info).sort(), [
    'architecture',
    'maxUploadSize',
    'nodeVersion',
    'platform',
    'resumableTransfers',
    'rootDir',
    'uptime',
    'uptimeSeconds',
    'version'
  ]);

  const { info } = await connectToServer({
    url: result.baseUrl, token: 'server-info-test-token', overview: true, timeoutMs: 2000
  });
  const metrics = info.overview;
  assert.equal(metrics.hostname, os.hostname());
  assert.equal(metrics.ramTotal, os.totalmem());
  assert.ok(metrics.ramAvailable >= 0 && metrics.ramAvailable <= metrics.ramTotal);
  assert.ok(metrics.diskTotal > 0);
  assert.ok(metrics.diskUsed >= 0 && metrics.diskUsed <= metrics.diskTotal);
  assert.ok(metrics.cpuPercent >= 0 && metrics.cpuPercent <= 100);
  if (process.platform === 'win32') {
    assert.equal(metrics.networkScope, 'api');
    assert.ok(metrics.inbound >= 0 && metrics.outbound >= 0);
    assert.equal(metrics.loadAverage, undefined);
  }
});

test('overview accepts only bounded metrics and excludes nested secrets', () => {
  const { overview } = validateServerInfoResponse({
    overview: { cpuPercent: 101, loadAverage: [1, -1, 2], ramTotal: 4096, diskUsed: -1,
      inbound: 0, outbound: 'invalid', networkScope: 'host', apiToken: 'private' }
  });
  assert.deepEqual(overview, { ramTotal: 4096, inbound: 0, networkScope: 'host' });
});

test('ServerClient accepts incomplete info and drops unknown or mistyped fields', () => {
  assert.deepEqual(validateServerInfoResponse({
    version: '1.2.3',
    nodeVersion: '',
    platform: 'linux',
    architecture: 'x64',
    uptime: 42,
    uptimeSeconds: -1,
    rootDir: 123,
    apiToken: 'must-not-leak'
  }), {
    version: '1.2.3',
    platform: 'linux',
    architecture: 'x64',
    uptime: 42
  });
  assert.throws(() => validateServerInfoResponse([]), /некорректную информацию/);
});
