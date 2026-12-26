const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const vm = require('node:vm');
const { normalizeServerUrl } = require('../src/main/serverClient');
const { createConnectionStore } = require('../src/main/connectionStore');

test('clicking a saved server connects by ID and updates its status', async () => {
  const page = await fs.readFile(path.join(__dirname, '../src/renderer/pages/serverfilehub_connection.html'), 'utf8');
  const source = await fs.readFile(path.join(__dirname, '../src/renderer/scripts/connection.js'), 'utf8');
  const action = page.match(/<template id="saved-server-template">\s*<button[^>]+data-action="([^"]+)"/)[1];
  const fields = new Map();
  const get = key => {
    if (!fields.has(key)) fields.set(key, { dataset: {}, querySelector: get });
    return fields.get(key);
  };
  const button = { dataset: { action }, querySelector: get };
  const list = get('saved-servers-list');
  list.replaceChildren = () => {};
  list.append = child => { list.child = child; };
  list.querySelectorAll = () => list.child ? [list.child] : [];
  get('saved-server-template').content = { firstElementChild: { cloneNode: () => button } };
  const document = {
    getElementById: get,
    addEventListener: (type, handler) => { document[type] = handler; }
  };
  const state = { connectionStatus: 'disconnected' };
  const status = () => get('[data-saved-status]').textContent;
  const calls = [];
  const window = {
    serverFileHubUI: {
      getState: () => state, subscribeState: fn => fn(state), initPage: async () => {},
      notify() {}, navigate: async page => calls.push(page)
    },
    serverFileHub: {
      getSavedConnections: async () => [{ id: 'saved-1', name: 'Server', url: 'http://localhost:3000' }],
      connectSaved: async id => {
        calls.push(id, status());
        state.connectionStatus = 'connected';
        state.serverUrl = 'http://localhost:3000';
        return { info: {} };
      }
    }
  };
  vm.runInNewContext(source, { document, window, URL, Element: Object });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(status(), 'Disconnected');
  await document.click({ target: { closest: () => button } });
  assert.deepEqual(calls, ['saved-1', 'Connecting…', 'files']);
  assert.equal(status(), 'Connected');
});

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
  assert.match(preloadSource, /ipcRenderer\.on\('app:state-changed', listener\)/);
  assert.doesNotMatch(preloadSource, /ipcRenderer\.on\([^'"]/);
  assert.doesNotMatch(preloadSource, /ipcRenderer\.invoke\(channel/);
  assert.match(preloadSource, /contextBridge\.exposeInMainWorld/);
  assert.match(preloadSource, /listFiles\(directoryPath\)/);
  assert.match(preloadSource, /readTextFile\(filePath\)/);
  assert.match(preloadSource, /saveTextFile\(filePath, content, version\)/);
  assert.match(preloadSource, /previewImage\(filePath\)/);
  assert.match(preloadSource, /response\.code === 'FILE_CHANGED'/);
  for (const method of [
    'refreshServerInfo()',
    'createDirectory(directoryPath, name)',
    'createFile(directoryPath, name)',
    'renameFile(filePath, newName)',
    'deleteFiles(items)',
    'copyFiles(sourcePaths, destinationDirectory)',
    'moveFiles(sourcePaths, destinationDirectory)',
    'copyFilePath(filePath)',
    'startUpload(directoryPath)',
    'startDownloads(filePaths)',
    'getTransfers()',
    'cancelTransfer(id)',
    'clearCompletedTransfers()',
    'onTransfersChanged(callback)'
  ]) {
    assert.ok(preloadSource.includes(method), `missing explicit Preload method ${method}`);
  }
  assert.doesNotMatch(preloadSource, /localStorage|sessionStorage/);
});

test('integrated pages preserve their styles and use only local navigation and external page scripts', async () => {
  const pageNames = [
    'serverfilehub_connection.html',
    'serverfilehub_files.html',
    'serverfilehub_transfers.html',
    'serverfilehub_server_overview.html'
  ];
  const pageScripts = {
    'serverfilehub_connection.html': 'connection.js',
    'serverfilehub_files.html': 'files.js',
    'serverfilehub_transfers.html': 'transfers.js',
    'serverfilehub_server_overview.html': 'server-overview.js'
  };
  const pagesDirectory = path.join(__dirname, '../src/renderer/pages');
  const scriptsDirectory = path.join(__dirname, '../src/renderer/scripts');

  for (const pageName of pageNames) {
    const integrated = await fs.readFile(path.join(pagesDirectory, pageName), 'utf8');
    const original = await fs.readFile(path.join(__dirname, '../../html', pageName), 'utf8');
    const styleBlocks = (source) => source.match(/<style\b[^>]*>[\s\S]*?<\/style>/gi) || [];
    const config = (source) => source.match(/<script id="tailwind-config">([\s\S]*?)<\/script>/i)?.[1];
    const configHash = crypto.createHash('sha256').update(config(integrated)).digest('base64');

    assert.deepEqual(styleBlocks(integrated), styleBlocks(original), `${pageName} CSS changed`);
    assert.equal(config(integrated), config(original), `${pageName} Tailwind configuration changed`);
    assert.ok(integrated.includes(`sha256-${configHash}`));
    assert.doesNotMatch(integrated, /Windows 11 Custom Titlebar/);
    assert.doesNotMatch(integrated, /\bon[a-z]+\s*=/i, `${pageName} contains inline event handlers`);
    assert.doesNotMatch(integrated, /unsafe-eval/i, `${pageName} permits eval`);
    assert.doesNotMatch(integrated, /Upload and download are not available in this stage/);
    if (pageName !== 'serverfilehub_connection.html') {
      assert.match(integrated, /data-transfer-count/);
    }

    const scriptSources = [...integrated.matchAll(/<script src="([^"]+)"/gi)].map((match) => match[1]);
    const expectedScripts = pageName === 'serverfilehub_files.html'
      ? [
        '../scripts/common.js',
        '../scripts/file-browser-model.js',
        '../scripts/file-preview-model.js',
        '../scripts/files.js'
      ]
      : ['../scripts/common.js', `../scripts/${pageScripts[pageName]}`];
    assert.deepEqual(scriptSources.slice(-expectedScripts.length), expectedScripts);
    for (const scriptSource of expectedScripts) {
      await fs.access(path.resolve(pagesDirectory, scriptSource));
    }
    if (pageName === 'serverfilehub_files.html') {
      for (const scriptSource of scriptSources.filter((source) => source.startsWith('../../../node_modules/'))) {
        await fs.access(path.resolve(pagesDirectory, scriptSource));
      }
      await fs.access(path.resolve(pagesDirectory, '../styles/file-editor.css'));
    }
    for (const anchor of integrated.matchAll(/<a\b[^>]*>/gi)) {
      if (!/\bdata-route=/.test(anchor[0])) continue;
      const href = anchor[0].match(/\bhref="([^"]+)"/i)?.[1];
      assert.ok(pageNames.includes(href), `${pageName} has non-local navigation target ${href}`);
    }
  }

  const sharedScript = await fs.readFile(path.join(scriptsDirectory, 'common.js'), 'utf8');
  assert.equal((sharedScript.match(/document\.addEventListener\('click'/g) || []).length, 1);
  assert.match(sharedScript, /routeHandlerRegistered/);
  assert.match(sharedScript, /appStateEventsRegistered/);
  assert.match(sharedScript, /onTransfersChanged\(updateTransferCount\)/);
  assert.match(sharedScript, /setNavigationGuard/);

  const filesScript = await fs.readFile(path.join(scriptsDirectory, 'files.js'), 'utf8');
  assert.match(filesScript, /window\.serverFileHub\.listFiles\(directoryPath\)/);
  assert.doesNotMatch(filesScript, /Download is not implemented in this stage/);
  const selectionHandler = filesScript.match(/function selectFromElement\(element, event\) \{([\s\S]*?)\n  \}/)?.[1];
  assert.ok(selectionHandler);
  assert.match(selectionHandler, /updateSelectionView\(\)/);
  assert.doesNotMatch(selectionHandler, /render\(\)/);
  const operationMethods = [
    'createDirectory', 'createFile', 'renameFile', 'deleteFiles',
    'copyFiles', 'moveFiles', 'copyFilePath'
  ];
  for (const operation of operationMethods) {
    assert.ok(filesScript.includes(`window.serverFileHub.${operation}(`), `${operation} is not connected`);
  }
  for (const operation of ['readTextFile', 'saveTextFile', 'previewImage']) {
    assert.ok(filesScript.includes(`window.serverFileHub.${operation}(`), `${operation} is not connected`);
  }
  assert.match(filesScript, /createUnsavedChangesGuard/);
  assert.match(filesScript, /beforeunload/);
  assert.match(filesScript, /prism\.highlight/);
  assert.match(filesScript, /event\.key\.toLowerCase\(\) === 's'/);
  assert.match(filesScript, /image\.src = `data:/);
  assert.match(filesScript, /function imageStep\(direction\)/);
  assert.doesNotMatch(filesScript, /\bfetch\s*\(|Authorization|localStorage|sessionStorage/);
  assert.doesNotMatch(filesScript, /server\.js|build\.tar\.gz|demo items/);
  assert.match(filesScript, /requestAnimationFrame/);

  const transfersScript = await fs.readFile(path.join(scriptsDirectory, 'transfers.js'), 'utf8');
  assert.doesNotMatch(transfersScript, /demo transfer|Retry demo|Aggregate speed: 204/);
  assert.doesNotMatch(transfersScript, /\bfetch\s*\(|Authorization|localStorage|sessionStorage/);
  assert.match(transfersScript, /window\.serverFileHub\.onTransfersChanged/);
  assert.match(transfersScript, /textContent = transfer\.name|transfer\.name\)/);

  const overviewPage = await fs.readFile(
    path.join(pagesDirectory, 'serverfilehub_server_overview.html'),
    'utf8'
  );
  const overviewScript = await fs.readFile(
    path.join(scriptsDirectory, 'server-overview.js'),
    'utf8'
  );
  assert.doesNotMatch(overviewPage, /AMD EPYC|prod-ubuntu-01|11\.4 \/ 32\.0 GB|84\.2 MB\/s|Demo uptime/);
  assert.match(overviewPage, /Not available/);
  assert.match(overviewScript, /subscribeState/);
  assert.match(overviewScript, /refreshServerInfo/);
  assert.doesNotMatch(overviewScript, /setInterval/);
});
