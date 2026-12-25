const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { normalizeServerUrl } = require('../src/main/serverClient');
const { createConnectionStore } = require('../src/main/connectionStore');

test('normalizes valid server URL', () => {
  assert.equal(normalizeServerUrl(' http://192.168.1.100:3000/ '), 'http://192.168.1.100:3000');
});

test('rejects invalid, credentialed and path-bearing URLs', () => {
  assert.throws(() => normalizeServerUrl('192.168.1.100:3000'), /полный адрес/);
  assert.throws(() => normalizeServerUrl('ftp://192.168.1.100'), /полный адрес/);
  assert.throws(() => normalizeServerUrl('http://user:pass@host'), /Неверный адрес/);
  assert.throws(() => normalizeServerUrl('http://host/api'), /параметры/);
});

test('connection store encrypts tokens and never includes them in saved connections', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'sfh-electron-store-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));

  const safeStorage = {
    isEncryptionAvailable: () => true,
    encryptString: (value) => Buffer.from(`encrypted:${value}`),
    decryptString: (buffer) => buffer.toString('utf8').replace(/^encrypted:/, '')
  };
  const store = createConnectionStore(directory, safeStorage);
  const saved = await store.saveConnection({
    name: 'Домашний',
    url: 'http://127.0.0.1:3000',
    token: 'top-secret'
  });

  const publicText = await fs.readFile(path.join(directory, 'connections.json'), 'utf8');
  assert.equal(publicText.includes('top-secret'), false);
  assert.deepEqual(saved, {
    id: saved.id,
    name: 'Домашний',
    url: 'http://127.0.0.1:3000'
  });

  const loaded = await store.connectSaved(saved.id);
  assert.equal(loaded.token, 'top-secret');

  await store.deleteConnection(saved.id);
  assert.deepEqual(await store.getSavedConnections(), []);
});

test('connection store refuses open-token storage when encryption is unavailable', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'sfh-electron-store-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));

  const store = createConnectionStore(directory, {
    isEncryptionAvailable: () => false,
    encryptString: () => { throw new Error('must not be called'); },
    decryptString: () => ''
  });

  await assert.rejects(
    store.saveConnection({ name: 'Test', url: 'http://127.0.0.1:3000', token: 'secret' }),
    (error) => error.kind === 'storage_unavailable'
  );
  assert.deepEqual(await store.getSavedConnections(), []);
});

test('main window and preload keep Electron security boundaries', async () => {
  const windowSource = await fs.readFile(path.join(__dirname, '../src/main/window.js'), 'utf8');
  const preloadSource = await fs.readFile(path.join(__dirname, '../src/preload/preload.js'), 'utf8');
  assert.match(windowSource, /contextIsolation:\s*true/);
  assert.match(windowSource, /nodeIntegration:\s*false/);
  assert.match(windowSource, /sandbox:\s*true/);
  assert.doesNotMatch(preloadSource, /ipcRenderer\.(send|sendSync)/);
  assert.doesNotMatch(preloadSource, /ipcRenderer\.(on|once|addListener)/);
  assert.match(preloadSource, /contextBridge\.exposeInMainWorld/);
});
