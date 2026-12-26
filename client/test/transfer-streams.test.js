const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { createApp } = require('../../server/src/server');
const {
  downloadServerFile,
  uploadServerFile
} = require('../src/main/serverClient');

async function createTestServer(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sfh-stream-server-'));
  const app = createApp({
    host: '127.0.0.1',
    port: 0,
    rootDir: root,
    apiToken: 'stream-test-token',
    maxUploadSize: 64 * 1024 * 1024,
    nodeEnv: 'test'
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
    await fs.rm(root, { recursive: true, force: true });
  });
  return {
    root,
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    token: 'stream-test-token'
  };
}

async function createSparseFile(filePath, size) {
  const file = await fs.open(filePath, 'w');
  try {
    await file.truncate(size);
  } finally {
    await file.close();
  }
}

test('stream limits throttle upload and download payloads and allow explicit replacement', async t => {
  const { root, baseUrl, token } = await createTestServer(t);
  const local = await fs.mkdtemp(path.join(os.tmpdir(), 'sfh-rate-'));
  t.after(() => fs.rm(local, { recursive: true, force: true }));
  const localPath = path.join(local, 'data.bin');
  const bytesPerSecond = 64 * 1024;
  await fs.writeFile(localPath, Buffer.alloc(bytesPerSecond / 2, 1));
  const upload = { baseUrl, token, localPath, directoryPath: '/' };
  await assert.rejects(uploadServerFile({ ...upload, maxUploadBytes: 1 }), error => error.kind === 'size_limit');
  const start = performance.now();
  await uploadServerFile({ ...upload, bytesPerSecond });
  assert.ok(performance.now() - start >= 470);
  const downloadStart = performance.now();
  await downloadServerFile({ baseUrl, token, filePath: '/data.bin', localPath: path.join(local, 'result'), bytesPerSecond });
  assert.ok(performance.now() - downloadStart >= 470);
  await fs.writeFile(localPath, 'replacement');
  await assert.rejects(uploadServerFile(upload), error => error.status === 409);
  await uploadServerFile({ ...upload, overwrite: true });
  assert.equal(await fs.readFile(path.join(root, 'data.bin'), 'utf8'), 'replacement');
});

test('download preserves arbitrary binary content and Unicode names across formats', async (t) => {
  const { root, baseUrl, token } = await createTestServer(t);
  const destination = await fs.mkdtemp(path.join(os.tmpdir(), 'sfh-formats-'));
  t.after(() => fs.rm(destination, { recursive: true, force: true }));
  const bytes = Buffer.from([0, 255, 128, 15, 0, 127]);
  for (const name of ['фото.png', 'архив.zip', 'video.mp4', 'file.unknown', 'README']) {
    await fs.writeFile(path.join(root, name), bytes);
    const localPath = path.join(destination, name);
    await downloadServerFile({ baseUrl, token, filePath: '/' + name, localPath });
    assert.deepEqual(await fs.readFile(localPath), bytes);
  }
});

test('upload and download use streams for large files and report actual byte counts', async (t) => {
  const { root, baseUrl, token } = await createTestServer(t);
  const localRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'sfh-stream-local-'));
  t.after(() => fs.rm(localRoot, { recursive: true, force: true }));
  await fs.mkdir(path.join(root, 'uploads'));
  const sourcePath = path.join(localRoot, 'large.bin');
  const size = 8 * 1024 * 1024;
  await createSparseFile(sourcePath, size);
  const uploadProgress = [];
  const uploaded = await uploadServerFile({
    baseUrl,
    token,
    localPath: sourcePath,
    directoryPath: '/uploads',
    onProgress: (progress) => uploadProgress.push(progress.transferredBytes)
  });
  assert.deepEqual(uploaded, { path: '/uploads/large.bin', size });
  assert.equal((await fs.stat(path.join(root, 'uploads', 'large.bin'))).size, size);
  assert.ok(uploadProgress.length > 1);
  assert.equal(uploadProgress.at(-1), size);

  const unicodeSource = path.join(localRoot, 'файл данные.txt');
  await fs.writeFile(unicodeSource, 'unicode upload');
  const unicodeUpload = await uploadServerFile({
    baseUrl,
    token,
    localPath: unicodeSource,
    directoryPath: '/uploads'
  });
  assert.equal(unicodeUpload.path, '/uploads/файл данные.txt');
  assert.equal(
    await fs.readFile(path.join(root, 'uploads', 'файл данные.txt'), 'utf8'),
    'unicode upload'
  );
  await assert.rejects(uploadServerFile({
    baseUrl,
    token,
    localPath: unicodeSource,
    directoryPath: '/uploads'
  }), (error) => error.status === 409);

  const destination = path.join(localRoot, 'downloaded.bin');
  const downloadProgress = [];
  const downloaded = await downloadServerFile({
    baseUrl,
    token,
    filePath: '/uploads/large.bin',
    localPath: destination,
    onProgress: (progress) => downloadProgress.push(progress.transferredBytes)
  });
  assert.deepEqual(downloaded, { transferredBytes: size, totalBytes: size });
  assert.equal((await fs.stat(destination)).size, size);
  assert.ok(downloadProgress.length > 1);
  assert.equal(downloadProgress.at(-1), size);

  const folderTarget = path.join(localRoot, 'folder-download');
  await assert.rejects(downloadServerFile({
    baseUrl,
    token,
    filePath: '/uploads',
    localPath: folderTarget
  }), (error) => error.status === 400);
  await assert.rejects(fs.stat(folderTarget), (error) => error.code === 'ENOENT');
});

test('cancelling upload and download closes streams and removes partial files', async (t) => {
  const { root, baseUrl, token } = await createTestServer(t);
  const localRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'sfh-stream-cancel-'));
  t.after(() => fs.rm(localRoot, { recursive: true, force: true }));
  await fs.mkdir(path.join(root, 'uploads'));
  const sourcePath = path.join(localRoot, 'cancel-upload.bin');
  await createSparseFile(sourcePath, 32 * 1024 * 1024);

  const uploadController = new AbortController();
  let uploadProgressSeen = false;
  await assert.rejects(uploadServerFile({
    baseUrl,
    token,
    localPath: sourcePath,
    directoryPath: '/uploads',
    signal: uploadController.signal,
    onProgress: () => {
      if (uploadProgressSeen) return;
      uploadProgressSeen = true;
      uploadController.abort();
    }
  }), (error) => error.kind === 'cancelled');
  assert.equal(uploadProgressSeen, true);
  await waitForUploadCleanup(root);
  await assert.rejects(fs.stat(path.join(root, 'uploads', 'cancel-upload.bin')),
    (error) => error.code === 'ENOENT');

  const serverFile = path.join(root, 'uploads', 'cancel-download.bin');
  await createSparseFile(serverFile, 32 * 1024 * 1024);
  const partialPath = path.join(localRoot, 'cancel-download.partial');
  const downloadController = new AbortController();
  let downloadProgressSeen = false;
  await assert.rejects(downloadServerFile({
    baseUrl,
    token,
    filePath: '/uploads/cancel-download.bin',
    localPath: partialPath,
    signal: downloadController.signal,
    onProgress: () => {
      if (downloadProgressSeen) return;
      downloadProgressSeen = true;
      downloadController.abort();
    }
  }), (error) => error.kind === 'cancelled');
  assert.equal(downloadProgressSeen, true);
  await assert.rejects(fs.stat(partialPath), (error) => error.code === 'ENOENT');
});

async function waitForUploadCleanup(root) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const leftovers = (await fs.readdir(root)).filter(
      (name) => name.startsWith('.server-file-hub-upload-')
    );
    if (!leftovers.length) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail('The server left an upload staging directory after cancellation.');
}

