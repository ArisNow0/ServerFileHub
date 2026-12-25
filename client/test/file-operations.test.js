const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const {
  copyFile,
  createDirectory,
  createFile,
  deleteFile,
  isSameOrDescendantPath,
  moveFile,
  renameFile
} = require('../src/main/serverClient');
const { createApp } = require('../../server/src/server');

test('ServerClient sends each mutation with a Bearer header and JSON body', async (t) => {
  const calls = [];
  const responses = [
    { path: '/backup' },
    { path: '/backup/empty.txt' },
    { path: '/backup/renamed.txt' },
    { path: '/backup/renamed.txt', deleted: true },
    { source: '/backup/renamed.txt', destination: '/archive/renamed.txt' },
    { source: '/archive/renamed.txt', destination: '/moved/renamed.txt' }
  ];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push({ url: String(url), options });
    return new Response(JSON.stringify(responses[calls.length - 1]), {
      status: calls.length === 1 || calls.length === 2 || calls.length === 5 ? 201 : 200,
      headers: { 'Content-Type': 'application/json' }
    });
  });
  const connection = {
    baseUrl: 'http://127.0.0.1:3000',
    token: 'main-process-token'
  };

  await createDirectory({ ...connection, directoryPath: '/', name: 'backup' });
  await createFile({ ...connection, directoryPath: '/backup', name: 'empty.txt' });
  await renameFile({ ...connection, filePath: '/backup/empty.txt', newName: 'renamed.txt' });
  await deleteFile({ ...connection, filePath: '/backup/renamed.txt' });
  await copyFile({
    ...connection,
    sourcePath: '/backup/renamed.txt',
    destinationDirectory: '/archive'
  });
  await moveFile({
    ...connection,
    sourcePath: '/archive/renamed.txt',
    destinationDirectory: '/moved'
  });

  assert.deepEqual(calls.map(({ url, options }) => ({
    url,
    method: options.method,
    body: options.body,
    authorization: options.headers.Authorization,
    contentType: options.headers['Content-Type']
  })), [
    {
      url: 'http://127.0.0.1:3000/api/files/mkdir',
      method: 'POST',
      body: JSON.stringify({ path: '/backup' }),
      authorization: 'Bearer main-process-token',
      contentType: 'application/json'
    },
    {
      url: 'http://127.0.0.1:3000/api/files/create',
      method: 'POST',
      body: JSON.stringify({ path: '/backup/empty.txt' }),
      authorization: 'Bearer main-process-token',
      contentType: 'application/json'
    },
    {
      url: 'http://127.0.0.1:3000/api/files/rename',
      method: 'POST',
      body: JSON.stringify({ path: '/backup/empty.txt', newName: 'renamed.txt' }),
      authorization: 'Bearer main-process-token',
      contentType: 'application/json'
    },
    {
      url: 'http://127.0.0.1:3000/api/files/delete',
      method: 'DELETE',
      body: JSON.stringify({ path: '/backup/renamed.txt', recursive: false }),
      authorization: 'Bearer main-process-token',
      contentType: 'application/json'
    },
    {
      url: 'http://127.0.0.1:3000/api/files/copy',
      method: 'POST',
      body: JSON.stringify({ source: '/backup/renamed.txt', destination: '/archive/renamed.txt' }),
      authorization: 'Bearer main-process-token',
      contentType: 'application/json'
    },
    {
      url: 'http://127.0.0.1:3000/api/files/move',
      method: 'POST',
      body: JSON.stringify({ source: '/archive/renamed.txt', destination: '/moved/renamed.txt' }),
      authorization: 'Bearer main-process-token',
      contentType: 'application/json'
    }
  ]);
  assert.ok(calls.every(({ url }) => !url.includes('token=')));
});

test('ServerClient rejects unsafe names and copy/move into the same path or descendants', async () => {
  await assert.rejects(
    createDirectory({
      baseUrl: 'http://127.0.0.1:3000',
      token: 'token',
      directoryPath: '/',
      name: `${'é'.repeat(128)}`
    }),
    (error) => error.kind === 'invalid_request'
  );
  for (const operation of [copyFile, moveFile]) {
    await assert.rejects(operation({
      baseUrl: 'http://127.0.0.1:3000',
      token: 'token',
      sourcePath: '/folder',
      destinationDirectory: '/folder/child'
    }), (error) => error.kind === 'conflict');
    await assert.rejects(operation({
      baseUrl: 'http://127.0.0.1:3000',
      token: 'token',
      sourcePath: '/folder/item.txt',
      destinationDirectory: '/folder'
    }), (error) => error.kind === 'conflict');
  }
  assert.equal(isSameOrDescendantPath('/folder', '/folder/child'), true);
  assert.equal(isSameOrDescendantPath('/folder', '/folderish/child'), false);
});

test('file operations work end-to-end with the server inside a temporary root', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sfh-client-operations-'));
  const token = 'client-operation-test-token';
  const app = createApp({
    host: '127.0.0.1',
    port: 0,
    rootDir: root,
    apiToken: token,
    nodeEnv: 'test'
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
    await fs.rm(root, { recursive: true, force: true });
  });

  const connection = {
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    token
  };
  await createDirectory({ ...connection, directoryPath: '/', name: 'source' });
  await createDirectory({ ...connection, directoryPath: '/', name: 'target' });
  await createDirectory({ ...connection, directoryPath: '/', name: 'moving' });
  await createFile({ ...connection, directoryPath: '/source', name: 'original.txt' });
  await fs.writeFile(path.join(root, 'source', 'original.txt'), 'temporary fixture');

  assert.deepEqual(await renameFile({
    ...connection,
    filePath: '/source/original.txt',
    newName: 'renamed.txt'
  }), { path: '/source/renamed.txt' });
  assert.deepEqual(await copyFile({
    ...connection,
    sourcePath: '/source/renamed.txt',
    destinationDirectory: '/target'
  }), {
    source: '/source/renamed.txt',
    destination: '/target/renamed.txt'
  });
  assert.equal(await fs.readFile(path.join(root, 'target', 'renamed.txt'), 'utf8'), 'temporary fixture');

  await assert.rejects(copyFile({
    ...connection,
    sourcePath: '/source/renamed.txt',
    destinationDirectory: '/target'
  }), (error) => error.status === 409);
  assert.deepEqual(await copyFile({
    ...connection,
    sourcePath: '/source',
    destinationDirectory: '/target'
  }), { source: '/source', destination: '/target/source' });
  assert.equal(
    await fs.readFile(path.join(root, 'target', 'source', 'renamed.txt'), 'utf8'),
    'temporary fixture'
  );

  await createFile({ ...connection, directoryPath: '/source', name: 'move.txt' });
  assert.deepEqual(await moveFile({
    ...connection,
    sourcePath: '/source/move.txt',
    destinationDirectory: '/moving'
  }), { source: '/source/move.txt', destination: '/moving/move.txt' });
  assert.deepEqual(await moveFile({
    ...connection,
    sourcePath: '/source',
    destinationDirectory: '/moving'
  }), { source: '/source', destination: '/moving/source' });
  assert.deepEqual(await renameFile({
    ...connection,
    filePath: '/moving/source',
    newName: 'renamed-source'
  }), { path: '/moving/renamed-source' });

  assert.deepEqual(await deleteFile({
    ...connection,
    filePath: '/target/renamed.txt'
  }), { path: '/target/renamed.txt', deleted: true });
  assert.deepEqual(await deleteFile({
    ...connection,
    filePath: '/target/source',
    recursive: true
  }), { path: '/target/source', deleted: true });
  assert.deepEqual(await deleteFile({
    ...connection,
    filePath: '/moving/renamed-source',
    recursive: true
  }), { path: '/moving/renamed-source', deleted: true });
  assert.deepEqual(await deleteFile({
    ...connection,
    filePath: '/moving/move.txt'
  }), { path: '/moving/move.txt', deleted: true });
});
