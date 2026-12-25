const path = require('node:path');
const { connectToServer, normalizeServerUrl } = require('./serverClient');
const { PAGE_FILES } = require('./appState');
const pagesDirectory = path.resolve(__dirname, '..', 'renderer', 'pages');

const HEALTH_CHECK_INTERVAL_MS = 15000;

function publicConnectionError(error) {
  if (error?.kind === 'authentication') return 'API Token is incorrect.';
  if (error?.kind === 'timeout') return 'Connection timed out.';
  if (error?.kind === 'connection') return 'Server is unavailable or the address is incorrect.';
  if (error?.kind === 'storage_unavailable') return 'Secure storage is unavailable; the connection was not saved.';
  return 'The server returned an invalid or unexpected API response.';
}

function connectionStatusFor(error) {
  return error?.kind === 'authentication' ? 'auth_error' : 'connection_error';
}

function logIpcFailure(logger, channel, error, secret = '') {
  const detail = typeof error?.message !== 'string'
    ? 'No error detail available.'
    : secret ? error.message.split(secret).join('[redacted]') : error.message;
  logger.error(`[IPC:${channel}] request failed`, {
    name: error?.name || 'Error',
    kind: error?.kind || 'internal',
    code: error?.cause?.code || error?.code || undefined,
    detail
  });
}

function registerIpc(connectionStore, {
  appState,
  getMainWindow,
  ipcMain = require('electron').ipcMain,
  connectToServer: connectServer = connectToServer,
  healthCheckIntervalMs = HEALTH_CHECK_INTERVAL_MS,
  logger = console
}) {
  let activeConnection = null;
  let monitorTimer = null;
  let monitorPending = false;

  function stopHealthMonitor() {
    if (monitorTimer) clearInterval(monitorTimer);
    monitorTimer = null;
    monitorPending = false;
  }

  function assertMainRenderer(event) {
    const window = getMainWindow();
    if (!window || window.isDestroyed() || event.sender !== window.webContents) {
      throw new Error('Untrusted IPC sender.');
    }
    return window;
  }

  function handle(channel, handler) {
    ipcMain.handle(channel, async (event, ...args) => {
      try {
        assertMainRenderer(event);
        return await handler(event, ...args);
      } catch (error) {
        logIpcFailure(logger, channel, error);
        throw new Error(error?.clientMessage || 'Unable to complete this request.');
      }
    });
  }

  function validateConnectionConfig(config) {
    if (!config || typeof config !== 'object' || Array.isArray(config)) {
      const error = new Error();
      error.clientMessage = 'Invalid connection settings.';
      throw error;
    }
    const allowedFields = new Set(['url', 'token', 'save', 'name', 'id']);
    if (Object.keys(config).some((key) => !allowedFields.has(key))
        || (config.name !== undefined && typeof config.name !== 'string')
        || (config.id !== undefined && (typeof config.id !== 'string' || !/^[-a-zA-Z0-9]+$/.test(config.id)))) {
      const error = new Error();
      error.clientMessage = 'Invalid connection settings.';
      throw error;
    }
    if (typeof config.token !== 'string' || !config.token.trim() || config.token.length > 4096) {
      const error = new Error();
      error.kind = 'authentication';
      error.clientMessage = 'Enter a valid API Token.';
      throw error;
    }
    if (typeof config.url !== 'string' || config.url.length > 2048
        || (config.save !== undefined && typeof config.save !== 'boolean')) {
      const error = new Error();
      error.kind = 'connection';
      error.clientMessage = 'Enter a valid server address.';
      throw error;
    }

    let url;
    try {
      url = normalizeServerUrl(config.url);
    } catch {
      const invalid = new Error();
      invalid.kind = 'connection';
      invalid.clientMessage = 'Enter a valid server address.';
      throw invalid;
    }

    return {
      url,
      token: config.token,
      save: config.save === true,
      name: typeof config.name === 'string' && config.name.trim() ? config.name.trim().slice(0, 100) : url,
      id: typeof config.id === 'string' ? config.id : undefined
    };
  }

  async function connect(config) {
    let connection;
    try {
      connection = validateConnectionConfig(config);
    } catch (error) {
      const message = error.clientMessage || publicConnectionError(error);
      appState.update({
        connectionStatus: 'connection_error',
        serverInfo: null,
        serverUrl: null,
        lastConnectionError: message
      });
      throw Object.assign(new Error(message), { clientMessage: message });
    }

    stopHealthMonitor();
    activeConnection = null;
    appState.update({
      connectionStatus: 'connecting',
      serverInfo: null,
      serverUrl: null,
      lastConnectionError: null
    });

    let result;
    try {
      result = await connectServer({
        url: connection.url,
        token: connection.token,
        timeoutMs: 8000
      });
    } catch (error) {
      const message = publicConnectionError(error);
      appState.update({
        connectionStatus: connectionStatusFor(error),
        serverInfo: null,
        serverUrl: null,
        lastConnectionError: message
      });
      logIpcFailure(logger, 'connection:connect', error, connection.token);
      throw Object.assign(new Error(message), { clientMessage: message });
    }

    activeConnection = { url: result.baseUrl, token: connection.token };
    appState.update({
      connectionStatus: 'connected',
      serverInfo: result.info,
      serverUrl: result.baseUrl,
      lastConnectionError: null
    });
    startHealthMonitor();

    let warning = null;
    if (connection.save) {
      try {
        await connectionStore.saveConnection({
          id: connection.id,
          name: connection.name,
          url: result.baseUrl,
          token: connection.token
        });
      } catch (error) {
        warning = publicConnectionError({ kind: 'storage_unavailable' });
        appState.update({ lastConnectionError: warning });
        logIpcFailure(logger, 'connections:save', error, connection.token);
      }
    }

    const state = appState.getSnapshot();
    return { state, health: { status: 'ok' }, info: state.serverInfo, warning };
  }

  function startHealthMonitor() {
    stopHealthMonitor();
    monitorTimer = setInterval(async () => {
      if (monitorPending || !activeConnection || appState.getSnapshot().connectionStatus !== 'connected') return;
      monitorPending = true;
      const monitoredConnection = activeConnection;
      try {
        const result = await connectServer({
          url: monitoredConnection.url,
          token: monitoredConnection.token,
          timeoutMs: 8000
        });
        if (activeConnection === monitoredConnection) {
          appState.update({
            serverInfo: result.info,
            lastConnectionError: null
          });
        }
      } catch (error) {
        if (activeConnection === monitoredConnection) {
          activeConnection = null;
          stopHealthMonitor();
          const message = publicConnectionError(error);
          appState.update({
            connectionStatus: connectionStatusFor(error),
            serverInfo: null,
            lastConnectionError: message
          });
          logIpcFailure(logger, 'connection:monitor', error, monitoredConnection.token);
        }
      } finally {
        monitorPending = false;
      }
    }, healthCheckIntervalMs);
    monitorTimer.unref();
  }

  handle('app:get-state', () => appState.getSnapshot());

  handle('app:navigate', async (event, page) => {
    const window = assertMainRenderer(event);
    if (typeof page !== 'string' || !PAGE_FILES[page]) {
      const error = new Error();
      error.clientMessage = 'Unknown application page.';
      throw error;
    }
    const snapshot = appState.getSnapshot();
    const targetPage = page !== 'connection' && snapshot.connectionStatus !== 'connected'
      ? 'connection'
      : page;
    const previousPage = snapshot.currentPage;
    appState.update({ currentPage: targetPage });
    try {
      await window.loadFile(path.join(pagesDirectory, PAGE_FILES[targetPage]));
      return appState.getSnapshot();
    } catch (error) {
      appState.update({ currentPage: previousPage });
      throw error;
    }
  });

  handle('connection:connect', (_event, config) => connect(config));

  handle('connection:disconnect', () => {
    stopHealthMonitor();
    activeConnection = null;
    return appState.update({
      connectionStatus: 'disconnected',
      serverInfo: null,
      serverUrl: null,
      lastConnectionError: null
    });
  });

  handle('connection:get-status', () => {
    const state = appState.getSnapshot();
    return {
      ...state,
      state: state.connectionStatus,
      message: state.lastConnectionError || state.connectionStatus,
      baseUrl: state.serverUrl
    };
  });

  handle('connections:get-saved', () => connectionStore.getSavedConnections());

  handle('connections:save', async (_event, config) => {
    if (!config || typeof config !== 'object' || Array.isArray(config)
        || Object.keys(config).some((key) => !['id', 'name', 'url', 'token'].includes(key))
        || (config.id !== undefined && (typeof config.id !== 'string' || !/^[-a-zA-Z0-9]+$/.test(config.id)))
        || typeof config.name !== 'string' || !config.name.trim() || config.name.length > 100
        || typeof config.url !== 'string' || config.url.length > 2048
        || typeof config.token !== 'string' || !config.token.trim() || config.token.length > 4096) {
      const error = new Error();
      error.clientMessage = 'Enter a valid connection name, address and API Token.';
      throw error;
    }
    let url;
    try {
      url = normalizeServerUrl(config.url);
    } catch {
      const error = new Error();
      error.clientMessage = 'Enter a valid server address.';
      throw error;
    }
    return connectionStore.saveConnection({ ...config, url });
  });

  handle('connections:delete', async (_event, id) => {
    if (typeof id !== 'string' || !/^[-a-zA-Z0-9]+$/.test(id)) {
      const error = new Error();
      error.clientMessage = 'Invalid saved connection identifier.';
      throw error;
    }
    await connectionStore.deleteConnection(id);
  });

  handle('connections:connect-saved', async (_event, id) => {
    if (typeof id !== 'string' || !/^[-a-zA-Z0-9]+$/.test(id)) {
      const error = new Error();
      error.clientMessage = 'Invalid saved connection identifier.';
      throw error;
    }
    let config;
    try {
      config = await connectionStore.connectSaved(id);
    } catch (error) {
      const message = error?.kind === 'storage_unavailable'
        ? publicConnectionError(error)
        : 'Could not load the saved connection.';
      appState.update({
        connectionStatus: 'connection_error',
        serverInfo: null,
        serverUrl: null,
        lastConnectionError: message
      });
      throw Object.assign(new Error(message), { clientMessage: message });
    }
    return connect({ ...config, save: false });
  });

  return Object.freeze({
    stop() {
      activeConnection = null;
      stopHealthMonitor();
    }
  });
}

module.exports = { registerIpc, publicConnectionError, HEALTH_CHECK_INTERVAL_MS };
