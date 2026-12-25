const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { createAppState } = require('../src/main/appState');
const { registerIpc } = require('../src/main/ipc');

function createHarness(t, connectServer, options = {}) {
  const handlers = new Map();
  const loads = [];
  const stateChanges = [];
  const webContents = {};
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
    healthCheckIntervalMs: options.healthCheckIntervalMs,
    logger: { error() {} }
  });
  t.after(() => controller.stop());

  const invoke = (channel, ...args) => handlers.get(channel)({ sender: webContents }, ...args);
  return { appState, handlers, invoke, loads, stateChanges, mainWindow };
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
