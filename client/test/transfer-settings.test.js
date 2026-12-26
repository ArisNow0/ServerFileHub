const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createTransferSettings, defaults } = require('../src/main/transferSettings');
const { createTransferManager } = require('../src/main/transferManager');

async function temporaryFolder(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sfh-settings-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}

async function waitFor(check) {
  for (let i = 0; i < 200; i++) {
    if (check()) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.fail('Transfer did not reach the expected state');
}

test('settings survive restart and invalid or corrupt settings fall back to defaults', async t => {
  const root = await temporaryFolder(t);
  const store = await createTransferSettings(root);
  assert.deepEqual(store.get(), defaults);
  const next = { ...defaults, maxConcurrent: 5, downloadDirectory: root, retries: 2, uploadRate: 1024 };
  await store.save(next);
  assert.deepEqual((await createTransferSettings(root)).get(), next);
  assert.throws(() => store.save({ ...next, apiToken: 'secret' }));
  assert.throws(() => store.save({ ...next, maxConcurrent: -1 }));
  assert.throws(() => store.save({ ...next, downloadDirectory: '../invalid' }));
  const filename = path.join(root, 'transfer-settings.json');
  for (const value of ['bad json', '{"maxConcurrent": 100}']) {
    await fs.writeFile(filename, value);
    assert.deepEqual((await createTransferSettings(root)).get(), defaults);
  }
});

test('queue adjusts slots, starts waiting work on error and prevents duplicate retry', async t => {
  const root = await temporaryFolder(t);
  const files = ['one', 'two', 'three'].map(name => path.join(root, name));
  for (const file of files) await fs.writeFile(file, 'data');
  const connection = { url: 'http://localhost', token: 'private' };
  const settings = { ...defaults, maxConcurrent: 1 };
  const jobs = [];
  const manager = createTransferManager({
    getSettings: () => settings, getConnection: () => connection, logger: { error() {} },
    uploadFile: () => {
      const job = Promise.withResolvers();
      jobs.push(job);
      return job.promise;
    }
  });
  const { transferIds } = await manager.uploadFiles(files, '/', connection);
  assert.equal(jobs.length, 1);
  settings.maxConcurrent = 2;
  manager.applySettings();
  assert.equal(jobs.length, 2);
  jobs[0].reject({ status: 500 });
  await waitFor(() => jobs.length === 3);
  assert.equal(manager.retry(transferIds[0]), true);
  assert.equal(manager.retry(transferIds[0]), false);
  settings.maxConcurrent = 1;
  jobs[1].resolve();
  await waitFor(() => manager.getSnapshot().some(job => job.status === 'completed'));
  assert.equal(jobs.length, 3);
  jobs[2].resolve();
  await waitFor(() => jobs.length === 4);
  assert.equal(manager.clearHistory().length, 1);
  jobs[3].resolve();
  await waitFor(() => manager.getSnapshot()[0].status === 'completed');
  assert.equal(manager.clearHistory(transferIds[0]).length, 0);
});

test('retry delay releases the slot and cancellation prevents a second request', async t => {
  const root = await temporaryFolder(t);
  const file = path.join(root, 'file');
  await fs.writeFile(file, 'data');
  const connection = { url: 'http://localhost', token: 'private' };
  let attempts = 0;
  const manager = createTransferManager({
    getSettings: () => ({ ...defaults, maxConcurrent: 1, retries: 1, retryDelay: 1 }),
    getConnection: () => connection, logger: { error() {} },
    uploadFile: async () => { if (++attempts !== 2) throw { status: 503 }; }
  });
  t.after(() => manager.stop());
  await manager.uploadFiles([file], '/', connection);
  await waitFor(() => manager.getSnapshot()[0].retryAt);
  await waitFor(() => manager.getSnapshot()[0].status === 'completed');
  assert.equal(attempts, 2);
  const { transferIds } = await manager.uploadFiles([file], '/', connection);
  await waitFor(() => manager.getSnapshot().some(job => job.retryAt));
  await manager.cancel(transferIds[0]);
  await new Promise(resolve => setTimeout(resolve, 1050));
  assert.equal(attempts, 3);
});

test('limits, download folder and collision policies apply to actual queue jobs', async t => {
  const root = await temporaryFolder(t);
  const file = path.join(root, 'file.txt');
  await fs.writeFile(file, 'data');
  const connection = { url: 'http://localhost', token: 'private' };
  const settings = { ...defaults, maxUploadBytes: 3, downloadDirectory: root, collision: 'rename' };
  let serverLimit = 10;
  let answer = 0;
  const calls = [];
  const manager = createTransferManager({
    getSettings: () => settings, getServerLimit: () => serverLimit,
    getConnection: () => connection, getMainWindow: () => ({}), logger: { error() {} },
    dialog: {
      showSaveDialog: async (_, options) => ({ filePath: options.defaultPath }),
      showMessageBox: async () => ({ response: answer })
    },
    statObject: async () => ({ type: 'file', size: 3 }),
    downloadFile: async ({ localPath }) => {
      await fs.writeFile(localPath, 'new');
      return { transferredBytes: 3 };
    },
    uploadFile: async req => {
      calls.push([req.remoteName, req.overwrite]);
      if (req.remoteName === 'file.txt' && !req.overwrite) throw { status: 409 };
    }
  });
  const upload = async () => {
    const { transferIds } = await manager.uploadFiles([file], '/', connection);
    const job = () => manager.getSnapshot().find(entry => entry.id === transferIds[0]);
    await waitFor(() => job().finishedAt);
    return job();
  };
  assert.match((await upload()).error, /3 bytes/);
  settings.maxUploadBytes = 0;
  serverLimit = 2;
  assert.match((await upload()).error, /2 bytes/);
  assert.equal(calls.length, 0);
  serverLimit = 10;
  assert.equal((await upload()).serverPath, '/file (1).txt');
  settings.collision = 'overwrite';
  assert.equal((await upload()).status, 'cancelled');
  answer = 1;
  assert.equal((await upload()).status, 'completed');
  assert.deepEqual(calls.at(-1), ['file.txt', true]);
  settings.collision = 'rename';
  await manager.startDownloads(['/file.txt'], connection);
  await waitFor(() => manager.getSnapshot().some(job => job.direction === 'download' && job.status === 'completed'));
  assert.equal(await fs.readFile(file, 'utf8'), 'data');
  assert.equal(await fs.readFile(path.join(root, 'file (1).txt'), 'utf8'), 'new');
});
