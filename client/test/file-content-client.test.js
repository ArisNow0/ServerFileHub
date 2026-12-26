const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const {
  readFileText,
  readImagePreview,
  saveFileText,
  validateTextFileResponse
} = require('../src/main/serverClient');
const { createApp } = require('../../server/src/server');

test('ServerClient reads, saves, detects conflicts, and previews through authenticated APIs', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sfh-content-client-'));
  const token = 'private-content-client-token';
  await fs.writeFile(path.join(root, 'note.txt'), 'initial text');
  await fs.writeFile(path.join(root, 'image.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  const server = createApp({
    host: '127.0.0.1',
    port: 0,
    rootDir: root,
    apiToken: token,
    nodeEnv: 'test'
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
    await fs.rm(root, { recursive: true, force: true });
  });

  const connection = {
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    token
  };
  const opened = await readFileText({ ...connection, filePath: '/note.txt' });
  assert.equal(opened.content, 'initial text');
  assert.equal(opened.writable, true);
  const saved = await saveFileText({
    ...connection,
    filePath: '/note.txt',
    content: 'saved text',
    version: opened.version
  });
  assert.equal(await fs.readFile(path.join(root, 'note.txt'), 'utf8'), 'saved text');

  await fs.writeFile(path.join(root, 'note.txt'), 'changed elsewhere');
  await assert.rejects(saveFileText({
    ...connection,
    filePath: '/note.txt',
    content: 'stale overwrite',
    version: saved.version
  }), (error) => error.status === 409 && error.apiCode === 'FILE_CHANGED');
  assert.equal(await fs.readFile(path.join(root, 'note.txt'), 'utf8'), 'changed elsewhere');

  const image = await readImagePreview({ ...connection, filePath: '/image.png' });
  assert.equal(image.mimeType, 'image/png');
  assert.equal(Buffer.from(image.base64, 'base64').length, image.size);
  assert.equal(Buffer.from(image.base64, 'base64').toString('hex'), '89504e47');
});

test('ServerClient validates text responses and refuses traversal before sending requests', async (t) => {
  assert.throws(() => validateTextFileResponse({
    path: '/note.txt',
    name: 'note.txt',
    content: 'wrong',
    version: '"sha256:' + 'a'.repeat(64) + '"',
    size: 4,
    writable: true
  }, '/note.txt'), (error) => error.kind === 'api');

  let fetchCalled = false;
  t.mock.method(globalThis, 'fetch', async () => {
    fetchCalled = true;
    throw new Error('must not be reached');
  });
  await assert.rejects(readFileText({
    baseUrl: 'http://127.0.0.1:3000',
    token: 'private-token',
    filePath: '/../outside'
  }), (error) => error.kind === 'invalid_request');
  assert.equal(fetchCalled, false);
});

test('image preview limits streamed bytes and reports network errors', async (t) => {
  const response = new Response(new Uint8Array(8 * 1024 * 1024 + 1), {
    status: 200,
    headers: { 'Content-Type': 'image/png' }
  });
  t.mock.method(globalThis, 'fetch', async () => response);
  await assert.rejects(readImagePreview({
    baseUrl: 'http://127.0.0.1:3000',
    token: 'token',
    filePath: '/large.png'
  }), (error) => error.status === 413 && error.apiCode === 'FILE_TOO_LARGE');

  t.mock.restoreAll();
  t.mock.method(globalThis, 'fetch', async () => {
    throw new Error('network failure');
  });
  await assert.rejects(readImagePreview({
    baseUrl: 'http://127.0.0.1:3000',
    token: 'token',
    filePath: '/image.png'
  }), (error) => error.kind === 'connection');

  t.mock.restoreAll();
  t.mock.method(globalThis, 'fetch', async () => {
    throw new Error('network failure');
  });
  await assert.rejects(saveFileText({
    baseUrl: 'http://127.0.0.1:3000',
    token: 'token',
    filePath: '/note.txt',
    content: 'replacement',
    version: `"sha256:${'a'.repeat(64)}"`
  }), (error) => error.kind === 'connection');
});
