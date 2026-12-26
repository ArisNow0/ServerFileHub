const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {
  createTransferManager,
  publicTransferError
} = require('../src/main/transferManager');

const connection = { url: 'http://127.0.0.1:3000', token: 'main-only-token' };

async function waitFor(predicate) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail('Timed out waiting for the transfer manager.');
}

test('distinguishes an oversized upload from insufficient server storage', () => {
  assert.equal(
    publicTransferError({ status: 413 }, 'upload'),
    'The upload exceeds the server file-size limit.'
  );
  assert.equal(
    publicTransferError({ status: 413, apiCode: 'INSUFFICIENT_STORAGE' }, 'upload'),
    'There is not enough free space on the server.'
  );
});

test('uploads selected through the system dialog become private, observable completed records', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sfh-transfer-manager-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const first = path.join(root, 'one.txt');
  const second = path.join(root, 'two.txt');
  await fs.writeFile(first, 'one');
  await fs.writeFile(second, 'second');
  const started = [];
  const snapshots = [];
  const manager = createTransferManager({
    getConnection: () => connection,
    getMainWindow: () => ({ id: 'main' }),
    getDownloadsPath: () => root,
    dialog: {
      showOpenDialog: async (_window, options) => {
        assert.deepEqual(options.properties, ['openFile', 'multiSelections']);
        return { canceled: false, filePaths: [first, second] };
      }
    },
    fileSystem: fs,
    uploadFile: async (request) => {
      started.push({
        localPath: request.localPath,
        directoryPath: request.directoryPath,
        token: request.token
      });
      const size = (await fs.stat(request.localPath)).size;
      request.onProgress({ transferredBytes: size, totalBytes: size });
      return { path: `${request.directoryPath}/${path.basename(request.localPath)}`, size };
    },
    onChange: (records) => snapshots.push(records),
    logger: { error() {} }
  });

  const result = await manager.startUpload('/incoming', connection);
  assert.equal(result.cancelled, false);
  await waitFor(() => manager.getSnapshot().every((record) => record.status === 'completed'));

  const records = manager.getSnapshot();
  assert.equal(records.length, 2);
  assert.deepEqual(records.map((record) => record.name).sort(), ['one.txt', 'two.txt']);
  assert.ok(records.every((record) => record.direction === 'upload'
    && record.status === 'completed'
    && record.serverPath.startsWith('/incoming/')));
  assert.ok(records.every((record) => !Object.hasOwn(record, 'localPath')
    && !JSON.stringify(record).includes('main-only-token')));
  assert.equal(started.length, 2);
  assert.ok(started.every((request) => request.directoryPath === '/incoming'
    && request.token === connection.token));
  assert.ok(snapshots.length > 0);
});

test('downloads use one Save Dialog per file, reject folders, and preserve result history', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sfh-transfer-manager-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const savePaths = [];
  const manager = createTransferManager({
    getConnection: () => connection,
    getMainWindow: () => ({ id: 'main' }),
    getDownloadsPath: () => root,
    dialog: {
      showSaveDialog: async (_window, options) => {
        savePaths.push(options.defaultPath);
        if (options.defaultPath.endsWith('cancel.txt')) return { canceled: true };
        return {
          canceled: false,
          filePath: path.join(root, path.basename(options.defaultPath))
        };
      }
    },
    statObject: async ({ filePath }) => {
      if (filePath === '/folder') return { name: 'folder', type: 'directory', size: null };
      if (filePath === '/missing.txt') {
        const error = new Error();
        error.status = 404;
        throw error;
      }
      return { name: path.posix.basename(filePath), type: 'file', size: 4 };
    },
    downloadFile: async ({ localPath, onProgress }) => {
      const payload = 'data';
      await fs.writeFile(localPath, payload, { flag: 'wx' });
      onProgress({ transferredBytes: payload.length, totalBytes: payload.length });
      return { transferredBytes: payload.length, totalBytes: payload.length };
    },
    fileSystem: fs,
    logger: { error() {} }
  });

  const result = await manager.startDownloads(
    ['/remote/file.txt', '/folder', '/missing.txt', '/remote/cancel.txt'],
    connection
  );
  await waitFor(() => manager.getSnapshot().some(
    (record) => record.serverPath === '/remote/file.txt' && record.status === 'completed'
  ));
  const records = manager.getSnapshot();
  assert.equal(records.length, 4);
  assert.equal(records.find((record) => record.serverPath === '/remote/file.txt').status, 'completed');
  assert.equal(records.find((record) => record.serverPath === '/folder').status, 'failed');
  assert.equal(records.find((record) => record.serverPath === '/folder').error,
    'Folders and unsupported objects cannot be downloaded as files.');
  assert.equal(records.find((record) => record.serverPath === '/missing.txt').status, 'failed');
  assert.equal(records.find((record) => record.serverPath === '/remote/cancel.txt').status, 'cancelled');
  assert.equal(savePaths.length, 2);
  assert.equal(await fs.readFile(path.join(root, 'file.txt'), 'utf8'), 'data');
  assert.deepEqual(await manager.clearCompleted(), records.filter((record) => record.status !== 'completed'));
  assert.equal(result.transferIds.length, 4);
});

test('queued and active transfer cancellation waits for active stream cleanup', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sfh-transfer-manager-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const files = ['first.bin', 'second.bin'];
  const paths = [];
  for (const name of files) {
    const localPath = path.join(root, name);
    await fs.writeFile(localPath, 'x');
    paths.push(localPath);
  }
  let activeStarted;
  const started = new Promise((resolve) => { activeStarted = resolve; });
  let cleanupComplete = false;
  const manager = createTransferManager({
    getConnection: () => connection,
    getMainWindow: () => ({ id: 'main' }),
    getDownloadsPath: () => root,
    dialog: {
      showOpenDialog: async () => ({ canceled: false, filePaths: paths })
    },
    fileSystem: fs,
    maxConcurrent: 1,
    uploadFile: ({ signal }) => new Promise((_resolve, reject) => {
      activeStarted();
      signal.addEventListener('abort', () => {
        cleanupComplete = true;
        reject(Object.assign(new Error(), { kind: 'cancelled' }));
      }, { once: true });
    }),
    logger: { error() {} }
  });

  const startedTransfers = await manager.startUpload('/', connection);
  await started;
  const activeId = manager.getSnapshot().find((record) => record.status === 'active').id;
  const queuedId = manager.getSnapshot().find((record) => record.status === 'queued').id;
  assert.deepEqual(await manager.cancel(queuedId), { cancelled: true, status: 'cancelled' });
  assert.deepEqual(await manager.cancel(activeId), { cancelled: true, status: 'cancelled' });
  assert.equal(cleanupComplete, true);
  assert.ok(manager.getSnapshot().every((record) => record.status === 'cancelled'));
  assert.equal(startedTransfers.transferIds.length, 2);
  await manager.stop();
});

