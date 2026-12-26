const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsPromises = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const request = require('supertest');
const { createApp } = require('../src/server');
const { MAX_TEXT_FILE_BYTES, MAX_IMAGE_PREVIEW_BYTES } = require('../src/services/fileService');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sfh-content-'));
const token = 'content-test-token';
const app = createApp({
  host: '127.0.0.1',
  port: 3000,
  rootDir: fs.realpathSync(root),
  apiToken: token,
  nodeEnv: 'test'
});

after(() => fs.rmSync(root, { recursive: true, force: true }));

function auth() {
  return `Bearer ${token}`;
}

function readFile(filePath) {
  return request(app)
    .get('/api/files/read')
    .query({ path: filePath })
    .set('Authorization', auth());
}

function writeFile(filePath, content, version) {
  return request(app)
    .put('/api/files/write')
    .query({ path: filePath })
    .set('Authorization', auth())
    .set('Content-Type', 'text/plain; charset=utf-8')
    .set('If-Match', version)
    .send(content);
}

test('read returns UTF-8 text and a strong content version', async () => {
  await fsPromises.writeFile(path.join(root, 'hello.txt'), 'Привет, ServerFileHub');
  const response = await readFile('/hello.txt').expect(200);
  assert.equal(response.body.path, '/hello.txt');
  assert.equal(response.body.name, 'hello.txt');
  assert.equal(response.body.content, 'Привет, ServerFileHub');
  assert.equal(response.body.version, response.headers.etag);
  assert.match(response.body.version, /^"sha256:[a-f0-9]{64}"$/);
  assert.equal(response.body.size, Buffer.byteLength('Привет, ServerFileHub'));
});

test('write uses the opened version and rejects a stale save without overwriting', async () => {
  await fsPromises.writeFile(path.join(root, 'conflict.txt'), 'opened');
  const opened = await readFile('/conflict.txt').expect(200);

  const saved = await writeFile('/conflict.txt', 'saved', opened.body.version).expect(200);
  assert.match(saved.body.version, /^"sha256:[a-f0-9]{64}"$/);
  assert.equal(await fsPromises.readFile(path.join(root, 'conflict.txt'), 'utf8'), 'saved');

  await fsPromises.writeFile(path.join(root, 'conflict.txt'), 'external change');
  const conflict = await writeFile('/conflict.txt', 'must not replace', saved.body.version).expect(409);
  assert.equal(conflict.body.error, 'FILE_CHANGED');
  assert.equal(await fsPromises.readFile(path.join(root, 'conflict.txt'), 'utf8'), 'external change');
  assert.deepEqual((await fsPromises.readdir(root)).filter((name) => name.endsWith('.tmp')), []);
});

test('read rejects missing files, directories, binary bytes, and invalid UTF-8', async () => {
  await fsPromises.mkdir(path.join(root, 'folder'));
  await fsPromises.writeFile(path.join(root, 'binary.txt'), Buffer.from([0x61, 0x00, 0x62]));
  await fsPromises.writeFile(path.join(root, 'control.txt'), Buffer.from([0x61, 0x01, 0x62]));
  await fsPromises.writeFile(path.join(root, 'invalid.txt'), Buffer.from([0xc3, 0x28]));
  await fsPromises.writeFile(path.join(root, 'utf16.txt'), Buffer.from([0xff, 0xfe, 0x61, 0x00]));

  const directory = await readFile('/folder').expect(409);
  assert.equal(directory.body.error, 'CONFLICT');
  const binary = await readFile('/binary.txt').expect(400);
  assert.equal(binary.body.error, 'BINARY_FILE');
  const controlBytes = await readFile('/control.txt').expect(400);
  assert.equal(controlBytes.body.error, 'BINARY_FILE');
  const invalidEncoding = await readFile('/invalid.txt').expect(400);
  assert.equal(invalidEncoding.body.error, 'UNSUPPORTED_ENCODING');
  const utf16 = await readFile('/utf16.txt').expect(400);
  assert.equal(utf16.body.error, 'UNSUPPORTED_ENCODING');
  const missing = await readFile('/missing.txt').expect(404);
  assert.equal(missing.body.error, 'NOT_FOUND');
});

test('read rejects files larger than the editor limit', async () => {
  const largePath = path.join(root, 'large.txt');
  const handle = await fsPromises.open(largePath, 'w');
  await handle.truncate(MAX_TEXT_FILE_BYTES + 1);
  await handle.close();

  const response = await readFile('/large.txt').expect(413);
  assert.equal(response.body.error, 'FILE_TOO_LARGE');
});

test('write enforces the size limit and validates the version and encoding', async () => {
  await fsPromises.writeFile(path.join(root, 'limited.txt'), 'initial');
  const opened = await readFile('/limited.txt').expect(200);

  const large = await writeFile('/limited.txt', 'x'.repeat(MAX_TEXT_FILE_BYTES + 1), opened.body.version)
    .expect(413);
  assert.equal(large.body.error, 'PAYLOAD_TOO_LARGE');

  const missingVersion = await writeFile('/limited.txt', 'replacement', '')
    .expect(400);
  assert.equal(missingVersion.body.error, 'BAD_REQUEST');

  const invalidEncoding = await request(app)
    .put('/api/files/write')
    .query({ path: '/limited.txt' })
    .set('Authorization', auth())
    .set('Content-Type', 'text/plain; charset=utf-16le')
    .set('If-Match', opened.body.version)
    .send('no')
    .expect(400);
  assert.equal(invalidEncoding.body.error, 'UNSUPPORTED_ENCODING');
});

test('content endpoints reject root, traversal, and symbolic links', async (t) => {
  await readFile('/').expect(403);
  await readFile('../outside').expect(403);
  await writeFile('/', 'must not write', `"sha256:${'a'.repeat(64)}"`).expect(403);
  await writeFile('../outside', 'must not write', `"sha256:${'a'.repeat(64)}"`).expect(403);
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'sfh-content-outside-'));
  const link = path.join(root, 'outside-link.txt');
  try {
    await fsPromises.writeFile(path.join(outside, 'secret.txt'), 'outside');
    try {
      fs.symlinkSync(path.join(outside, 'secret.txt'), link, 'file');
    } catch (error) {
      if (error.code === 'EPERM') {
        t.skip('Creating symbolic links requires OS permissions');
        return;
      }
      throw error;
    }

    const linked = await readFile('/outside-link.txt').expect(403);
    assert.equal(linked.body.error, 'FORBIDDEN');
    await writeFile('/outside-link.txt', 'must not write', `"sha256:${'a'.repeat(64)}"`).expect(403);
    assert.equal(await fsPromises.readFile(path.join(outside, 'secret.txt'), 'utf8'), 'outside');
  } finally {
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test('read reports read-only files and write respects filesystem permissions', async (t) => {
  if (process.platform === 'win32' || typeof process.getuid === 'function' && process.getuid() === 0) {
    t.skip('Permission behavior depends on POSIX permissions and non-root execution');
    return;
  }
  const filePath = path.join(root, 'readonly.txt');
  await fsPromises.writeFile(filePath, 'read only');
  await fsPromises.chmod(filePath, 0o444);
  try {
    const opened = await readFile('/readonly.txt').expect(200);
    assert.equal(opened.body.writable, false);
    const denied = await writeFile('/readonly.txt', 'overwrite', opened.body.version).expect(403);
    assert.equal(denied.body.error, 'FORBIDDEN');
    assert.equal(await fsPromises.readFile(filePath, 'utf8'), 'read only');
  } finally {
    await fsPromises.chmod(filePath, 0o600);
  }
});

test('image preview returns bounded binary data with a detected extension type', async () => {
  const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  await fsPromises.writeFile(path.join(root, 'preview.PNG'), pngBytes);
  const response = await request(app)
    .get('/api/files/preview')
    .query({ path: '/preview.PNG' })
    .set('Authorization', auth())
    .expect(200);
  assert.equal(response.headers['content-type'], 'image/png');
  assert.equal(response.headers['x-content-type-options'], 'nosniff');
  assert.deepEqual(response.body, pngBytes);

  await request(app)
    .get('/api/files/preview')
    .query({ path: '/preview.txt' })
    .set('Authorization', auth())
    .expect(400);

  const largePath = path.join(root, 'large.png');
  const handle = await fsPromises.open(largePath, 'w');
  await handle.truncate(MAX_IMAGE_PREVIEW_BYTES + 1);
  await handle.close();
  const tooLarge = await request(app)
    .get('/api/files/preview')
    .query({ path: '/large.png' })
    .set('Authorization', auth())
    .expect(413);
  assert.equal(tooLarge.body.error, 'FILE_TOO_LARGE');
});

test('read endpoint remains protected and all errors use the common response format', async () => {
  const unauthorized = await request(app).get('/api/files/read?path=/hello.txt').expect(401);
  assert.deepEqual(Object.keys(unauthorized.body).sort(), ['error', 'message']);
});
