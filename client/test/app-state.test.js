const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs/promises');
const os = require('node:os');
const { createAppState } = require('../src/main/appState');
const { registerIpc, publicFileError } = require('../src/main/ipc');

function createHarness(t, connectServer, options = {}) {
  const handlers = new Map();
  const loads = [];
  const stateChanges = [];
  const transferUpdates = [];
  const webContents = {
    send: (channel, value) => transferUpdates.push({ channel, value })
  };
  const mainWindow = {
    webContents,
    isDestroyed: () => false,
    loadFile: async (file) => { loads.push(path.basename(file)); }
  };
  const appState = createAppState((snapshot) => stateChanges.push(snapshot));
  const ipcMain = {
    handle(channel, callback) {
      assert.equal(handlers.has(channel), false, `duplicate IPC handler: ${channel}`);
      handlers.set(channel, callback);
    }
  };
  const connectionStore = {
    getSavedConnections: async () => [],
    saveConnection: async ({ name, url }) => ({ id: 'saved-1', name, url }),
    deleteConnection: async () => {},
    connectSaved: async () => ({ url: 'http://127.0.0.1:3000', token: 'stored-token' })
  };
  const controller = registerIpc(connectionStore, {
    appState,
    getMainWindow: () => mainWindow,
    ipcMain,
    connectToServer: connectServer,
    listServerDirectory: options.listServerDirectory,
    createDirectory: options.createDirectory,
    createFile: options.createFile,
    renameFile: options.renameFile,
    deleteFile: options.deleteFile,
    copyFile: options.copyFile,
    moveFile: options.moveFile,
    uploadTransfer: options.uploadTransfer,
    downloadTransfer: options.downloadTransfer,
    statServerObject: options.statServerObject,
    readFileText: options.readFileText,
    saveFileText: options.saveFileText,
    previewImage: options.previewImage,
    confirmDelete: options.confirmDelete,
    clipboardWriteText: options.clipboardWriteText,
    windowsClipboard: options.windowsClipboard || null,
    dialog: options.dialog,
    getDownloadsPath: options.getDownloadsPath,
    dragCacheRoot: options.dragCacheRoot,
    transferFileSystem: options.transferFileSystem,
    transferSettings: options.transferSettings,
    healthCheckIntervalMs: options.healthCheckIntervalMs,
    logger: options.logger || { error() {} }
  });
  t.after(() => controller.stop());

  const invoke = (channel, ...args) => handlers.get(channel)({ sender: webContents }, ...args);
  return { appState, handlers, invoke, loads, stateChanges, transferUpdates, mainWindow };
}

function successfulConnection(url) {
  return {
    baseUrl: url,
    health: { status: 'ok' },
    info: {
      version: '1.0.0',
      nodeVersion: 'v24.0.0',
      platform: 'linux',
      architecture: 'x64',
      uptimeSeconds: 42,
      rootDir: '/srv/data',
      token: 'must-not-leak'
    }
  };
}

test('application state preserves connection data across pages and excludes secrets', () => {
  const state = createAppState();
  assert.equal(state.getInitialPage(), 'connection');

  state.update({
    connectionStatus: 'connected',
    serverUrl: 'http://127.0.0.1:3000',
    serverInfo: successfulConnection('http://127.0.0.1:3000').info
  });
  state.update({ currentPage: 'files' });
  state.update({ currentPage: 'transfers' });

  const snapshot = state.getSnapshot();
  assert.equal(snapshot.connectionStatus, 'connected');
  assert.equal(snapshot.currentPage, 'transfers');
  assert.equal(snapshot.serverInfo.platform, 'linux');
  assert.equal(Object.hasOwn(snapshot, 'token'), false);
  assert.equal(Object.hasOwn(snapshot.serverInfo, 'token'), false);
  assert.equal(state.getInitialPage(), 'transfers');
  assert.throws(() => state.update({ token: 'secret' }), /Invalid application state/);
  assert.throws(() => state.update({ currentPage: '../outside' }), /Invalid application page/);
});

test('IPC connects only after health and auth checks, navigates in one window, and disconnects cleanly', async (t) => {
  const seenTokens = [];
  const harness = createHarness(t, async ({ url, token }) => {
    seenTokens.push(token);
    return successfulConnection(url);
  });

  assert.equal(harness.appState.getInitialPage(), 'connection');
  const result = await harness.invoke('connection:connect', {
    url: 'http://127.0.0.1:3000',
    token: 'private-token'
  });
  assert.equal(result.state.connectionStatus, 'connected');
  assert.equal(result.state.serverInfo.platform, 'linux');
  assert.equal(Object.hasOwn(result.state, 'token'), false);
  assert.equal(Object.hasOwn(result.info, 'token'), false);
  assert.deepEqual(seenTokens, ['private-token']);

  await harness.invoke('app:navigate', 'files');
  await harness.invoke('app:navigate', 'transfers');
  await harness.invoke('app:navigate', 'overview');
  await harness.invoke('app:navigate', 'files');
  assert.equal(harness.appState.getSnapshot().connectionStatus, 'connected');
  assert.equal(harness.appState.getSnapshot().currentPage, 'files');
  assert.deepEqual(harness.loads, [
    'serverfilehub_files.html',
    'serverfilehub_transfers.html',
    'serverfilehub_server_overview.html',
    'serverfilehub_files.html'
  ]);

  const disconnected = await harness.invoke('connection:disconnect');
  assert.equal(disconnected.connectionStatus, 'disconnected');
  await harness.invoke('app:navigate', 'transfers');
  assert.equal(harness.appState.getSnapshot().currentPage, 'connection');
  assert.equal(harness.loads.at(-1), 'serverfilehub_connection.html');
});

test('Server Overview refresh coalesces requests and publishes only safe server info', async (t) => {
  let connectCalls = 0;
  let resolveRefresh;
  const harness = createHarness(t, async ({ url, overview }) => {
    connectCalls += 1;
    if (connectCalls === 1) return successfulConnection(url);
    assert.equal(overview, true);
    return new Promise((resolve) => {
      resolveRefresh = () => resolve({
        ...successfulConnection(url),
        info: {
          version: '1.0.1',
          platform: 'linux',
          architecture: 'x64',
          uptimeSeconds: 3600,
          overview: { cpuPercent: 20, loadAverage: [1, 2, 3], token: 'must-not-leak' },
          apiToken: 'must-not-leak'
        }
      });
    });
  }, { healthCheckIntervalMs: 60000 });

  await harness.invoke('connection:connect', {
    url: 'http://127.0.0.1:3000',
    token: 'private-token'
  });
  await assert.rejects(harness.invoke('server:refresh-info'), /Open Server Overview/);
  await harness.invoke('app:navigate', 'overview');

  const first = harness.invoke('server:refresh-info');
  const second = harness.invoke('server:refresh-info');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(connectCalls, 2);
  resolveRefresh();
  const [firstInfo, secondInfo] = await Promise.all([first, second]);

  assert.deepEqual(firstInfo, secondInfo);
  assert.equal(firstInfo.version, '1.0.1');
  assert.equal(firstInfo.uptimeSeconds, 3600);
  assert.deepEqual(firstInfo.overview, { cpuPercent: 20, loadAverage: [1, 2, 3] });
  firstInfo.overview.loadAverage[0] = 99;
  assert.equal(harness.appState.getSnapshot().serverInfo.overview.loadAverage[0], 1);
  assert.equal(Object.hasOwn(firstInfo, 'apiToken'), false);
  assert.equal(Object.hasOwn(harness.appState.getSnapshot().serverInfo, 'apiToken'), false);
});

test('Server Overview refresh reports safe timeout errors and updates connection state', async (t) => {
  let connectCalls = 0;
  const harness = createHarness(t, async ({ url, token }) => {
    connectCalls += 1;
    if (connectCalls === 1) return successfulConnection(url);
    const error = new Error(`internal details containing ${token}`);
    error.kind = 'timeout';
    throw error;
  }, { healthCheckIntervalMs: 60000 });

  await harness.invoke('connection:connect', {
    url: 'http://127.0.0.1:3000',
    token: 'private-token'
  });
  await harness.invoke('app:navigate', 'overview');
  await assert.rejects(
    harness.invoke('server:refresh-info'),
    /server did not respond in time/
  );

  const state = harness.appState.getSnapshot();
  assert.equal(state.connectionStatus, 'connection_error');
  assert.equal(state.lastConnectionError, 'Connection timed out.');
  assert.doesNotMatch(JSON.stringify(state), /private-token|internal details/);
});

test('wrong credentials and server failures become safe persistent app-state errors', async (t) => {
  const harness = createHarness(t, async ({ token }) => {
    const error = new Error(`internal response included ${token}`);
    error.kind = token === 'bad-token' ? 'authentication' : 'timeout';
    throw error;
  });

  await assert.rejects(
    harness.invoke('connection:connect', { url: 'http://127.0.0.1:3000', token: 'bad-token' }),
    /API Token is incorrect/
  );
  const authFailure = harness.appState.getSnapshot();
  assert.equal(authFailure.connectionStatus, 'auth_error');
  assert.equal(authFailure.lastConnectionError, 'API Token is incorrect.');
  assert.doesNotMatch(JSON.stringify(authFailure), /bad-token|internal response/);

  await assert.rejects(
    harness.invoke('connection:connect', { url: 'http://127.0.0.1:3000', token: 'other-token' }),
    /Connection timed out/
  );
  assert.equal(harness.appState.getSnapshot().connectionStatus, 'connection_error');
  assert.equal(harness.appState.getSnapshot().lastConnectionError, 'Connection timed out.');
});

test('connection monitor detects server loss and stops polling after the error', async (t) => {
  let checks = 0;
  const harness = createHarness(t, async ({ url }) => {
    checks += 1;
    if (checks > 1) {
      const error = new Error('server stopped');
      error.kind = 'connection';
      throw error;
    }
    return successfulConnection(url);
  }, { healthCheckIntervalMs: 10 });

  await harness.invoke('connection:connect', {
    url: 'http://127.0.0.1:3000',
    token: 'private-token'
  });
  await new Promise((resolve) => setTimeout(resolve, 60));

  const state = harness.appState.getSnapshot();
  assert.equal(state.connectionStatus, 'connection_error');
  assert.equal(state.lastConnectionError, 'Server is unavailable or the address is incorrect.');
  assert.equal(checks, 2);
});

test('connection monitor refreshes server information automatically while connected', async (t) => {
  let checks = 0;
  const harness = createHarness(t, async ({ url }) => {
    checks += 1;
    const result = successfulConnection(url);
    if (checks > 1) result.info.uptimeSeconds = 84;
    return result;
  }, { healthCheckIntervalMs: 10 });

  await harness.invoke('connection:connect', {
    url: 'http://127.0.0.1:3000',
    token: 'private-token'
  });
  for (let attempt = 0; attempt < 30
      && harness.appState.getSnapshot().serverInfo.uptimeSeconds !== 84; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }

  assert.equal(checks, 2);
  assert.equal(harness.appState.getSnapshot().serverInfo.uptimeSeconds, 84);
});

test('file listing IPC requires an active connection, validates paths and keeps the token in Main', async (t) => {
  const logs = [];
  const listed = [];
  const harness = createHarness(t, async ({ url }) => successfulConnection(url), {
    logger: { error: (...args) => logs.push(args) },
    listServerDirectory: async (request) => {
      listed.push(request);
      return {
        path: request.directoryPath,
        items: [{ name: 'hello.txt', type: 'file', size: 5, modifiedAt: '2026-01-01T00:00:00.000Z' }]
      };
    }
  });

  await assert.rejects(harness.invoke('files:list', '/'), /Connect to a server/);
  await harness.invoke('connection:connect', {
    url: 'http://127.0.0.1:3000',
    token: 'private-file-token'
  });
  await assert.rejects(harness.invoke('files:list', '/../outside'), /directory path is invalid/);
  assert.deepEqual(listed, []);

  const result = await harness.invoke('files:list', '\\folder\\child');
  assert.equal(listed.length, 1);
  assert.equal(listed[0].directoryPath, '/folder/child');
  assert.equal(listed[0].token, 'private-file-token');
  assert.equal(result.items[0].name, 'hello.txt');
  assert.doesNotMatch(JSON.stringify(result), /private-file-token/);
  assert.doesNotMatch(JSON.stringify(logs), /private-file-token/);
});

test('tab navigation retains the last opened directory without remembering conflict checks or other servers', async (t) => {
  const harness = createHarness(t, async ({ url }) => successfulConnection(url), {
    listServerDirectory: async ({ directoryPath }) => ({ path: directoryPath, items: [] })
  });
  const connect = url => harness.invoke('connection:connect', { url, token: 'token' });
  await connect('http://127.0.0.1:3000');
  await harness.invoke('app:navigate', 'files');
  await harness.invoke('files:list', '/folder/child');
  await harness.invoke('files:list', '/destination', false);
  await harness.invoke('app:navigate', 'transfers');
  await harness.invoke('app:navigate', 'overview');
  const restored = await harness.invoke('app:navigate', 'files');
  assert.equal(restored.filesDirectory, '/folder/child');
  assert.equal(restored.rememberDirectory, true);
  await assert.rejects(harness.invoke('app:remember-directory', 'false'));
  assert.equal((await harness.invoke('app:remember-directory', false)).rememberDirectory, false);
  await connect('http://127.0.0.1:3001');
  assert.equal((await harness.invoke('app:get-state')).filesDirectory, '/');
});

test('Each configured location remembers a separate directory until disconnect', async t => {
  const harness = createHarness(t, async ({ url }) => {
    const result = successfulConnection(url);
    result.info.locations = [{ name: 'Data', disk: false }, { name: 'Backup', disk: true }];
    return result;
  }, { listServerDirectory: async ({ directoryPath }) => ({ path: directoryPath, items: [] }) });
  await harness.invoke('connection:connect', { url: 'http://127.0.0.1:3000', token: 'token' });
  await harness.invoke('files:list', '/Data/Games');
  await harness.invoke('files:list', '/Backup/Photos');
  await harness.invoke('files:list', '/Data', false);
  await harness.invoke('app:navigate', 'transfers');
  const snapshot = await harness.invoke('app:navigate', 'files');
  assert.deepEqual(snapshot.locationPaths, { Data: '/Data/Games', Backup: '/Backup/Photos' });
  await harness.invoke('connection:disconnect');
  assert.deepEqual(harness.appState.getSnapshot().locationPaths, {});
});

test('file listing IPC rejects results after the active connection changes', async (t) => {
  let releaseListing;
  const harness = createHarness(t, async ({ url }) => successfulConnection(url), {
    listServerDirectory: () => new Promise((resolve) => { releaseListing = resolve; })
  });
  await harness.invoke('connection:connect', {
    url: 'http://127.0.0.1:3000',
    token: 'private-file-token'
  });

  const pending = harness.invoke('files:list', '/');
  await harness.invoke('connection:disconnect');
  releaseListing({ path: '/', items: [] });
  await assert.rejects(pending, /server connection changed/i);
});

test('file API errors are translated to safe user messages', () => {
  assert.equal(publicFileError({ status: 404, message: '/private/root not found' }), 'Directory not found.');
  assert.equal(publicFileError({ status: 403 }), 'Access to this directory was denied.');
  assert.equal(publicFileError({ kind: 'authentication' }), 'Authorization failed. Reconnect with a valid API Token.');
  assert.equal(publicFileError({ kind: 'timeout' }), 'The server did not respond in time. Try again.');
  assert.doesNotMatch(publicFileError({ kind: 'api', message: 'private server stack' }), /private server stack/);
});

test('file authentication failure clears the active connection without exposing the token', async (t) => {
  const harness = createHarness(t, async ({ url }) => successfulConnection(url), {
    listServerDirectory: async () => {
      const error = new Error('unauthorized response');
      error.kind = 'authentication';
      error.status = 401;
      throw error;
    }
  });
  await harness.invoke('connection:connect', {
    url: 'http://127.0.0.1:3000',
    token: 'private-file-token'
  });
  await assert.rejects(harness.invoke('files:list', '/'), /Authorization failed/);

  const state = harness.appState.getSnapshot();
  assert.equal(state.connectionStatus, 'auth_error');
  assert.equal(state.serverUrl, null);
  assert.equal(state.lastConnectionError, 'API Token is incorrect.');
  assert.doesNotMatch(JSON.stringify(state), /private-file-token/);
  await assert.rejects(harness.invoke('files:list', '/'), /Connect to a server/);
});

test('file requests use the currently reconnected server and token', async (t) => {
  const calls = [];
  const harness = createHarness(t, async ({ url }) => successfulConnection(url), {
    listServerDirectory: async (request) => {
      calls.push({ url: request.baseUrl, token: request.token });
      return { path: '/', items: [] };
    }
  });

  await harness.invoke('connection:connect', {
    url: 'http://127.0.0.1:3000',
    token: 'first-token'
  });
  await harness.invoke('files:list', '/');
  await harness.invoke('connection:disconnect');
  await harness.invoke('connection:connect', {
    url: 'http://127.0.0.1:4000',
    token: 'second-token'
  });
  await harness.invoke('files:list', '/');

  assert.deepEqual(calls, [
    { url: 'http://127.0.0.1:3000', token: 'first-token' },
    { url: 'http://127.0.0.1:4000', token: 'second-token' }
  ]);
});

test('file operation IPC validates inputs and keeps credentials in Main', async (t) => {
  const calls = [];
  const harness = createHarness(t, async ({ url }) => successfulConnection(url), {
    createDirectory: async (request) => {
      calls.push({ operation: 'mkdir', ...request });
      return { path: '/backup' };
    },
    createFile: async (request) => {
      calls.push({ operation: 'create', ...request });
      return { path: '/backup/notes.txt' };
    },
    renameFile: async (request) => {
      calls.push({ operation: 'rename', ...request });
      return { path: '/backup/renamed.txt' };
    }
  });

  await harness.invoke('connection:connect', {
    url: 'http://127.0.0.1:3000',
    token: 'private-operation-token'
  });
  assert.deepEqual(await harness.invoke('files:create-directory', {
    directoryPath: '/',
    name: 'backup'
  }), { path: '/backup' });
  assert.deepEqual(await harness.invoke('files:create-file', {
    directoryPath: '/backup',
    name: 'notes.txt'
  }), { path: '/backup/notes.txt' });
  assert.deepEqual(await harness.invoke('files:rename', {
    filePath: '\\backup\\notes.txt',
    newName: 'renamed.txt'
  }), { path: '/backup/renamed.txt' });

  await assert.rejects(harness.invoke('files:create-file', {
    directoryPath: '/../outside',
    name: 'unsafe.txt'
  }), /valid server path/);
  await assert.rejects(harness.invoke('files:rename', {
    filePath: '/backup/notes.txt',
    newName: '../outside'
  }), /valid file or folder name/);
  assert.deepEqual(calls, [
    {
      operation: 'mkdir',
      directoryPath: '/',
      name: 'backup',
      baseUrl: 'http://127.0.0.1:3000',
      token: 'private-operation-token',
      timeoutMs: 60000
    },
    {
      operation: 'create',
      directoryPath: '/backup',
      name: 'notes.txt',
      baseUrl: 'http://127.0.0.1:3000',
      token: 'private-operation-token',
      timeoutMs: 60000
    },
    {
      operation: 'rename',
      filePath: '/backup/notes.txt',
      newName: 'renamed.txt',
      baseUrl: 'http://127.0.0.1:3000',
      token: 'private-operation-token',
      timeoutMs: 60000
    }
  ]);
});

test('file content IPC validates paths and versions while keeping credentials in Main', async (t) => {
  const calls = [];
  const harness = createHarness(t, async ({ url }) => successfulConnection(url), {
    readFileText: async (request) => {
      calls.push({ operation: 'read', ...request });
      return {
        path: request.filePath,
        name: 'notes.txt',
        content: 'hello',
        version: `"sha256:${'a'.repeat(64)}"`,
        size: 5,
        writable: true
      };
    },
    saveFileText: async (request) => {
      if (request.content === 'stale server version') {
        const error = new Error('private server response');
        error.status = 409;
        error.apiCode = 'FILE_CHANGED';
        throw error;
      }
      calls.push({ operation: 'write', ...request });
      return { path: request.filePath, version: `"sha256:${'b'.repeat(64)}"`, size: 5 };
    },
    previewImage: async (request) => {
      calls.push({ operation: 'preview', ...request });
      return { path: request.filePath, mimeType: 'image/png', base64: 'AA==', size: 1 };
    }
  });

  await harness.invoke('connection:connect', {
    url: 'http://127.0.0.1:3000',
    token: 'private-content-token'
  });
  const opened = await harness.invoke('files:read-text', { filePath: '\\folder\\notes.txt' });
  assert.equal(opened.path, '/folder/notes.txt');
  assert.equal(opened.content, 'hello');
  await assert.rejects(harness.invoke('files:read-text', { filePath: '/../outside' }), /valid server path/);

  const version = `"sha256:${'a'.repeat(64)}"`;
  const saved = await harness.invoke('files:write-text', {
    filePath: '/folder/notes.txt',
    content: 'world',
    version
  });
  assert.equal(saved.ok, true);
  assert.equal(saved.result.size, 5);
  await assert.rejects(harness.invoke('files:write-text', {
    filePath: '/folder/notes.txt',
    content: 'bad',
    version: 'stale'
  }), /content or version is invalid/);
  const conflict = await harness.invoke('files:write-text', {
    filePath: '/folder/notes.txt',
    content: 'stale server version',
    version
  });
  assert.equal(conflict.ok, false);
  assert.equal(conflict.code, 'FILE_CHANGED');
  assert.match(conflict.message, /changed on the server/);
  const preview = await harness.invoke('files:preview-image', { filePath: '/folder/picture.png' });
  assert.equal(preview.mimeType, 'image/png');

  assert.deepEqual(calls.map(({ operation, filePath, baseUrl, token, timeoutMs }) => ({
    operation, filePath, baseUrl, token, timeoutMs
  })), [
    {
      operation: 'read',
      filePath: '/folder/notes.txt',
      baseUrl: 'http://127.0.0.1:3000',
      token: 'private-content-token',
      timeoutMs: 60000
    },
    {
      operation: 'write',
      filePath: '/folder/notes.txt',
      baseUrl: 'http://127.0.0.1:3000',
      token: 'private-content-token',
      timeoutMs: 60000
    },
    {
      operation: 'preview',
      filePath: '/folder/picture.png',
      baseUrl: 'http://127.0.0.1:3000',
      token: 'private-content-token',
      timeoutMs: 60000
    }
  ]);
  assert.doesNotMatch(JSON.stringify([opened, saved, preview]), /private-content-token/);
});

test('delete IPC requires Main-owned confirmation and reports partial results', async (t) => {
  const calls = [];
  const confirmations = [];
  let approved = false;
  const harness = createHarness(t, async ({ url }) => successfulConnection(url), {
    confirmDelete: async (request) => {
      confirmations.push(request);
      return approved;
    },
    deleteFile: async ({ filePath, recursive }) => {
      calls.push({ filePath, recursive });
      if (filePath === '/denied.txt') {
        const error = new Error('private server path denied');
        error.status = 403;
        throw error;
      }
      return { path: filePath, deleted: true };
    }
  });

  await harness.invoke('connection:connect', {
    url: 'http://127.0.0.1:3000',
    token: 'private-delete-token'
  });
  const items = [
    { filePath: '/file.txt', recursive: false },
    { filePath: '/folder', recursive: true },
    { filePath: '/denied.txt', recursive: false }
  ];
  assert.deepEqual(await harness.invoke('files:delete', items), {
    cancelled: true,
    results: []
  });
  assert.deepEqual(calls, []);
  assert.deepEqual(confirmations[0], { count: 3, containsDirectories: true });

  approved = true;
  const outcome = await harness.invoke('files:delete', items);
  assert.equal(outcome.cancelled, false);
  assert.deepEqual(outcome.results.map(({ filePath, success }) => ({ filePath, success })), [
    { filePath: '/file.txt', success: true },
    { filePath: '/folder', success: true },
    { filePath: '/denied.txt', success: false }
  ]);
  assert.match(outcome.results[2].message, /Access denied/);
  assert.deepEqual(calls, [
    { filePath: '/file.txt', recursive: false },
    { filePath: '/folder', recursive: true },
    { filePath: '/denied.txt', recursive: false }
  ]);
  assert.equal(harness.appState.getSnapshot().connectionStatus, 'connected');
});

test('copy and move IPC report item failures, prevent descendant destinations and stop on connection loss', async (t) => {
  const copyCalls = [];
  const moveCalls = [];
  const harness = createHarness(t, async ({ url }) => successfulConnection(url), {
    copyFile: async ({ sourcePath, destinationDirectory }) => {
      copyCalls.push({ sourcePath, destinationDirectory });
      if (sourcePath === '/conflict.txt') {
        const error = new Error('already exists');
        error.status = 409;
        throw error;
      }
      return { source: sourcePath, destination: `${destinationDirectory}/${path.posix.basename(sourcePath)}` };
    },
    moveFile: async ({ sourcePath, destinationDirectory }) => {
      moveCalls.push({ sourcePath, destinationDirectory });
      if (sourcePath === '/offline.txt') {
        const error = new Error('network unavailable');
        error.kind = 'connection';
        throw error;
      }
      return { source: sourcePath, destination: `${destinationDirectory}/${path.posix.basename(sourcePath)}` };
    }
  });

  await harness.invoke('connection:connect', {
    url: 'http://127.0.0.1:3000',
    token: 'private-transfer-token'
  });
  const copied = await harness.invoke('files:copy', {
    sourcePaths: ['/one.txt', '/conflict.txt', '/folder'],
    destinationDirectory: '/archive'
  });
  assert.deepEqual(copied.results.map(({ sourcePath, success }) => ({ sourcePath, success })), [
    { sourcePath: '/one.txt', success: true },
    { sourcePath: '/conflict.txt', success: false },
    { sourcePath: '/folder', success: true }
  ]);
  assert.match(copied.results[1].message, /name already exists/);

  const selfCopy = await harness.invoke('files:copy', {
    sourcePaths: ['/folder'],
    destinationDirectory: '/folder/child'
  });
  assert.equal(selfCopy.results[0].success, false);
  assert.match(selfCopy.results[0].message, /itself or one of its subfolders/);
  assert.equal(copyCalls.length, 3);

  const moved = await harness.invoke('files:move', {
    sourcePaths: ['/offline.txt', '/not-attempted.txt'],
    destinationDirectory: '/archive'
  });
  assert.equal(moved.results[0].success, false);
  assert.equal(moved.results[0].connectionLost, undefined);
  assert.match(moved.results[0].message, /connection was lost/);
  assert.match(moved.results[1].message, /Not attempted/);
  assert.equal(moveCalls.length, 1);
  assert.equal(harness.appState.getSnapshot().connectionStatus, 'connection_error');
});

test('server clipboard survives tabs and failures, keeps only unprocessed cut items and resets on reconnect', async (t) => {
  const calls = [];
  let conflicts = [];
  let response = 0;
  const operation = action => async ({ sourcePath, destinationDirectory }) => {
    calls.push([action, sourcePath, destinationDirectory]);
    return { destination: destinationDirectory + sourcePath };
  };
  const harness = createHarness(t, async ({ url }) => successfulConnection(url), {
    copyFile: operation('copy'), moveFile: operation('move'),
    listServerDirectory: async directory => ({ path: directory.directoryPath, items: conflicts }),
    dialog: { showMessageBox: async () => ({ response }) }
  });
  const { invoke } = harness;
  const connect = () => invoke('connection:connect', { url: 'http://localhost:3000', token: 'private' });
  await connect();
  await invoke('app:navigate', 'files');
  const sourcePaths = ['/file.txt', '/folder'];
  await assert.rejects(invoke('clipboard:stage', { action: 'copy', sourcePaths: ['/../outside'] }));
  await assert.rejects(invoke('clipboard:stage', { action: 'copy', sourcePaths, localPath: 'C:\\secret' }));
  await invoke('clipboard:stage', { action: 'copy', sourcePaths });
  await invoke('app:navigate', 'overview');
  await invoke('app:navigate', 'files');
  await invoke('files:list', '/archive');
  await invoke('clipboard:paste');
  assert.deepEqual(calls, [['copy', '/file.txt', '/archive'], ['copy', '/folder', '/archive']]);
  assert.deepEqual(await invoke('clipboard:state'), { action: 'copy', sourcePaths });
  await invoke('files:list', '/');
  await invoke('clipboard:stage', { action: 'move', sourcePaths });
  await invoke('files:list', '/folder/sub');
  await assert.rejects(invoke('clipboard:paste'), /descendants/);
  await invoke('files:list', '/archive');
  conflicts = [{ name: 'file.txt' }];
  assert.equal((await invoke('clipboard:paste')).cancelled, true);
  assert.deepEqual((await invoke('clipboard:state')).sourcePaths, sourcePaths);
  response = 1;
  await invoke('clipboard:paste');
  assert.deepEqual(calls.at(-1), ['move', '/folder', '/archive']);
  assert.deepEqual((await invoke('clipboard:state')).sourcePaths, ['/file.txt']);
  conflicts = [];
  await invoke('clipboard:paste');
  assert.equal((await invoke('clipboard:state')).action, null);
  await invoke('clipboard:stage', { action: 'copy', sourcePaths: ['/archive/item'] });
  await connect();
  assert.equal((await invoke('clipboard:state')).action, null);
});

test('settings IPC only accepts a native-selected directory and enforces upload limits on drop and paste', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sfh-settings-ipc-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'test.bin');
  await fs.writeFile(file, 'data');
  const transferSettings = await require('../src/main/transferSettings').createTransferSettings(root);
  const harness = createHarness(t, async ({ url }) => successfulConnection(url), {
    transferSettings, getDownloadsPath: () => root,
    windowsClipboard: { hasFiles: () => true, readFiles: () => [file] },
    dialog: { showOpenDialog: async () => ({ filePaths: [root] }) },
    listServerDirectory: async () => ({ items: [] }),
    uploadTransfer: async () => assert.fail('Oversized file must not be uploaded')
  });
  const { invoke } = harness;
  await assert.rejects(invoke('settings:save', { directoryAction: 'choose' }));
  await assert.rejects(invoke('settings:save', { directoryAction: 'keep', downloadDirectory: root }));
  assert.equal(await invoke('settings:choose-directory'), root);
  await invoke('settings:save', { directoryAction: 'choose', maxUploadBytes: 3 });
  assert.equal((await invoke('settings:get')).downloadDirectory, root);
  await invoke('connection:connect', { url: 'http://localhost:3000', token: 'private' });
  await invoke('app:navigate', 'files');
  await invoke('drag:drop', { localPaths: [file], directoryPath: '/' });
  await invoke('clipboard:paste');
  const jobs = await invoke('transfers:get');
  assert.equal(jobs.length, 2);
  assert.ok(jobs.every(job => job.status === 'failed' && job.error.includes('3 bytes')));
  await invoke('settings:save', { directoryAction: 'reset' });
  assert.equal((await invoke('settings:get')).downloadDirectory, null);
});

test('Windows file paste uploads only verified clipboard files and preserves originals', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sfh-clipboard-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const files = [path.join(root, 'one.txt'), path.join(root, 'two.txt')];
  for (const file of files) await fs.writeFile(file, 'original');
  let sequence = 10;
  const uploads = [];
  const harness = createHarness(t, async ({ url }) => successfulConnection(url), {
    windowsClipboard: { sequence: () => sequence, hasFiles: () => true, readFiles: () => files },
    listServerDirectory: async () => ({ items: [] }),
    uploadTransfer: async ({ localPath, directoryPath }) => uploads.push([localPath, directoryPath])
  });
  const { invoke } = harness;
  await invoke('connection:connect', { url: 'http://localhost:3000', token: 'private' });
  await invoke('app:navigate', 'files');
  await invoke('clipboard:stage', { action: 'copy', sourcePaths: ['/remote.txt'] });
  assert.equal((await invoke('clipboard:state')).action, 'copy');
  sequence++;
  assert.deepEqual(await invoke('clipboard:state'), { action: 'upload', sourcePaths: [] });
  await invoke('files:list', '/incoming');
  const result = await invoke('clipboard:paste');
  assert.equal(result.transferIds.length, 2);
  assert.deepEqual(uploads, files.map(file => [file, '/incoming']));
  for (const file of files) assert.equal(await fs.readFile(file, 'utf8'), 'original');
  assert.doesNotMatch(JSON.stringify(result), /private|sfh-clipboard/);
  files.push(root);
  await assert.rejects(invoke('clipboard:paste'), /regular files/);
});

test('Copy Path uses the Main-owned clipboard after validating the server path', async (t) => {
  const copied = [];
  const harness = createHarness(t, async ({ url }) => successfulConnection(url), {
    clipboardWriteText: async (value) => copied.push(value)
  });

  assert.deepEqual(await harness.invoke('files:copy-path', '\\folder\\file.txt'), { copied: true });
  await assert.rejects(harness.invoke('files:copy-path', '/../outside'), /valid server path/);
  assert.deepEqual(copied, ['/folder/file.txt']);
});

test('transfer IPC opens Main-owned dialogs and never accepts Renderer local paths', async (t) => {
  const localPath = path.join('C:\\private', 'selected.txt');
  const dialogCalls = [];
  const uploadRequests = [];
  const harness = createHarness(t, async ({ url }) => successfulConnection(url), {
    dialog: {
      showOpenDialog: async (_window, options) => {
        dialogCalls.push({ type: 'open', options });
        return { canceled: false, filePaths: [localPath] };
      },
      showSaveDialog: async (_window, options) => {
        dialogCalls.push({ type: 'save', options });
        return { canceled: true };
      }
    },
    getDownloadsPath: () => 'C:\\Users\\Test\\Downloads',
    transferFileSystem: {
      stat: async () => ({ isFile: () => true, size: 7 })
    },
    uploadTransfer: async (request) => {
      uploadRequests.push(request);
      request.onProgress({ transferredBytes: 7, totalBytes: 7 });
      return { path: `${request.directoryPath}/selected.txt`, size: 7 };
    },
    statServerObject: async ({ filePath }) => ({
      name: path.posix.basename(filePath),
      type: 'directory',
      size: null
    })
  });
  await harness.invoke('connection:connect', {
    url: 'http://127.0.0.1:3000',
    token: 'transfer-ipc-token'
  });

  const started = await harness.invoke('transfers:start-upload', { directoryPath: '/incoming' });
  await assert.rejects(harness.invoke('transfers:start-upload', {
    directoryPath: '/incoming',
    localPath
  }), /file operation request is invalid/i);
  await assert.rejects(harness.invoke('transfers:start-download', {
    filePaths: ['/remote/file.txt'],
    localPath
  }), /file operation request is invalid/i);

  for (let attempt = 0; attempt < 50; attempt += 1) {
    const records = await harness.invoke('transfers:get');
    if (records.some((record) => record.status === 'completed')) break;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  const snapshot = await harness.invoke('transfers:get');
  assert.equal(snapshot.length, 1);
  assert.equal(snapshot[0].status, 'completed');
  assert.equal(Object.hasOwn(snapshot[0], 'localPath'), false);
  assert.doesNotMatch(JSON.stringify(snapshot), /transfer-ipc-token|C:\\\\private/);
  assert.equal(started.transferIds.length, 1);
  assert.equal(dialogCalls.filter((call) => call.type === 'open').length, 1);
  assert.equal(uploadRequests[0].localPath, localPath);
  assert.equal(uploadRequests[0].token, 'transfer-ipc-token');

  const folderDownload = await harness.invoke('transfers:start-download', {
    filePaths: ['/remote/folder']
  });
  const folderRecord = (await harness.invoke('transfers:get')).find(
    (record) => record.id === folderDownload.transferIds[0]
  );
  assert.equal(folderRecord.status, 'failed');
  assert.match(folderRecord.error, /Folders and unsupported objects/);
  assert.equal(dialogCalls.filter((call) => call.type === 'save').length, 0);
});

test('trusted drops use the upload queue, skip conflicts and reject local folders or forged requests', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sfh-drop-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const first = path.join(root, 'first.txt');
  const second = path.join(root, 'second.txt');
  await fs.writeFile(first, 'a');
  await fs.writeFile(second, 'b');
  const uploads = [];
  const dialogs = [];
  let answer = 0;
  const harness = createHarness(t, async ({ url }) => successfulConnection(url), {
    listServerDirectory: async ({ directoryPath }) => ({
      path: directoryPath, items: directoryPath === '/' ? [] : [{ name: 'first.txt' }]
    }),
    dialog: {
      showMessageBox: async (_, options) => {
        dialogs.push(options);
        return { response: answer };
      }
    },
    uploadTransfer: async ({ directoryPath, localPath, signal }) => {
      uploads.push([directoryPath, localPath]);
      if (directoryPath === '/archive') {
        await new Promise((_, reject) => {
          signal.addEventListener('abort', () => reject({ kind: 'cancelled' }), { once: true });
        });
      }
    }
  });
  await harness.invoke('connection:connect', { url: 'http://127.0.0.1:3000', token: 'test' });
  const input = { directoryPath: '/archive', localPaths: [first, second] };
  await assert.rejects(harness.invoke('drag:drop', input), /file browser/);
  await harness.invoke('app:navigate', 'files');
  await assert.rejects(harness.handlers.get('drag:drop')({ sender: {} }, input));
  await assert.rejects(harness.invoke('drag:drop', { ...input, token: 'other' }));
  await assert.rejects(harness.invoke('drag:drop', { ...input, directoryPath: '/../outside' }));
  await assert.rejects(harness.invoke('drag:drop', { ...input, localPaths: [root] }), /regular files/);
  await assert.rejects(harness.invoke('drag:drop', { ...input, localPaths: ['relative.txt'] }));
  await assert.rejects(harness.invoke('drag:export', { filePaths: ['/file'], localPath: first }));
  assert.deepEqual(await harness.invoke('drag:drop', input), { cancelled: true });
  assert.equal(uploads.length, 0);
  answer = 1;
  const result = await harness.invoke('drag:drop', input);
  assert.equal(result.skipped, 1);
  assert.equal(dialogs.length, 2);
  assert.match(dialogs[0].detail, /first.txt/);
  assert.deepEqual(uploads, [['/archive', second]]);
  assert.equal((await harness.invoke('transfers:cancel', result.transferIds[0])).cancelled, true);
  await harness.invoke('drag:drop', { ...input, directoryPath: '/' });
  assert.deepEqual(uploads.slice(1), [['/', first], ['/', second]]);
  assert.ok((await harness.invoke('transfers:get')).every(record => !record.localPath));
});

test('an active transfer survives navigation between Files and Transfers', async (t) => {
  let startUpload;
  let finishUpload;
  const started = new Promise((resolve) => { startUpload = resolve; });
  const localPath = path.join('C:\\private', 'navigation.txt');
  const harness = createHarness(t, async ({ url }) => successfulConnection(url), {
    dialog: {
      showOpenDialog: async () => ({ canceled: false, filePaths: [localPath] })
    },
    transferFileSystem: {
      stat: async () => ({ isFile: () => true, size: 4 })
    },
    uploadTransfer: ({ onProgress }) => new Promise((resolve) => {
      finishUpload = () => {
        onProgress({ transferredBytes: 4, totalBytes: 4 });
        resolve({ path: '/navigation.txt', size: 4 });
      };
      startUpload();
    }),
    healthCheckIntervalMs: 60000
  });

  await harness.invoke('connection:connect', {
    url: 'http://127.0.0.1:3000',
    token: 'navigation-transfer-token'
  });
  await harness.invoke('transfers:start-upload', { directoryPath: '/' });
  await started;
  assert.equal((await harness.invoke('transfers:get'))[0].status, 'active');

  await harness.invoke('app:navigate', 'transfers');
  assert.equal(harness.appState.getSnapshot().currentPage, 'transfers');
  assert.equal((await harness.invoke('transfers:get'))[0].status, 'active');
  finishUpload();
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if ((await harness.invoke('transfers:get'))[0].status === 'completed') break;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  await harness.invoke('app:navigate', 'files');
  assert.equal(harness.appState.getSnapshot().currentPage, 'files');
  assert.equal((await harness.invoke('transfers:get'))[0].status, 'completed');
  assert.deepEqual(harness.loads.slice(-2), [
    'serverfilehub_transfers.html',
    'serverfilehub_files.html'
  ]);
});
