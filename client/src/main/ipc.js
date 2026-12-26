const path = require('node:path');
const fs = require('node:fs/promises');
const { createDragFiles } = require('./dragFiles');
const {
  copyFile: copyServerFile,
  createDirectory: createServerDirectory,
  createFile: createServerFile,
  connectToServer,
  deleteFile: deleteServerFile,
  downloadServerFile,
  listServerDirectory,
  isSameOrDescendantPath,
  moveFile: moveServerFile,
  normalizeDirectoryPath,
  normalizeServerUrl,
  readFileText: readServerFileText,
  readImagePreview: readServerImagePreview,
  renameFile: renameServerFile,
  saveFileText: saveServerFileText,
  statServerObject,
  uploadServerFile,
  MAX_EDITABLE_FILE_BYTES
} = require('./serverClient');
const { PAGE_FILES } = require('./appState');
const { createTransferManager } = require('./transferManager');
const pagesDirectory = path.resolve(__dirname, '..', 'renderer', 'pages');

const HEALTH_CHECK_INTERVAL_MS = 15000;
const MAX_BATCH_SIZE = 500;
const MAX_TRANSFER_FILES = 100;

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

function publicFileError(error) {
  if (error?.kind === 'authentication' || error?.status === 401) {
    return 'Authorization failed. Reconnect with a valid API Token.';
  }
  if (error?.kind === 'connection_changed') return 'The server connection changed. Reconnect and try again.';
  if (error?.kind === 'timeout') return 'The server did not respond in time. Try again.';
  if (error?.kind === 'connection') return 'The server is unavailable. Check the connection and try again.';
  if (error?.kind === 'invalid_request') return 'The directory path is invalid.';
  if (error?.status === 400) return 'The server rejected the directory path.';
  if (error?.status === 403) return 'Access to this directory was denied.';
  if (error?.status === 404) return 'Directory not found.';
  if (error?.status === 409) return 'The selected path is not a directory.';
  return 'Could not load the directory. The server returned an invalid or unexpected response.';
}

function publicOperationError(error, operation) {
  if (operation === 'files:move' && error?.apiCode === 'MOVE_SOURCE_CLEANUP_FAILED') {
    return 'The copy was saved at the destination. The original could only be partially removed or could not be removed at all.';
  }
  if (error?.kind === 'authentication' || error?.status === 401) {
    return 'Authorization failed. Reconnect with a valid API Token.';
  }
  if (error?.kind === 'timeout') {
    return 'The operation timed out. Refresh the directory before retrying because its result may be unknown.';
  }
  if (error?.kind === 'connection' || error?.kind === 'connection_changed') {
    return 'The server connection was lost. Refresh and check the directory before retrying.';
  }
  if (error?.kind === 'invalid_request' || error?.status === 400) {
    return 'The name or server path is invalid.';
  }
  if (error?.kind === 'conflict' || error?.status === 409) {
    return 'An item with that name already exists, or the operation conflicts with the selected path.';
  }
  if (error?.status === 403) return 'Access denied. The root directory or this object cannot be changed.';
  if (error?.status === 404) return 'The source or destination directory was not found.';
  const operationLabels = {
    'files:create-directory': 'create the folder',
    'files:create-file': 'create the file',
    'files:rename': 'rename the item',
    'files:delete': 'delete the item',
    'files:copy': 'copy the item',
    'files:move': 'move the item'
  };
  return `Could not ${operationLabels[operation] || 'complete the file operation'}.`;
}

function publicContentError(error, operation) {
  if (error?.kind === 'authentication' || error?.status === 401) {
    return 'Authorization failed. Reconnect with a valid API Token.';
  }
  if (error?.kind === 'connection_changed') return 'The server connection changed. Reconnect and try again.';
  if (error?.kind === 'timeout') return 'The server did not respond in time. Try again.';
  if (error?.kind === 'connection') return 'The server is unavailable. Check the connection and try again.';
  if (error?.kind === 'invalid_request' || error?.status === 400) {
    if (error?.apiCode === 'BINARY_FILE') return 'This file contains binary data and cannot be opened as text.';
    if (error?.apiCode === 'UNSUPPORTED_ENCODING') return 'This file is not valid UTF-8 text.';
    return 'The file path or content is invalid.';
  }
  if (error?.status === 403) return 'Access to this file was denied or the path contains a symbolic link.';
  if (error?.status === 404) return 'The file no longer exists on the server.';
  if (error?.status === 409 && error?.apiCode === 'FILE_CHANGED') {
    return 'The file changed on the server. Reload it before saving to avoid losing changes.';
  }
  if (error?.status === 409) return 'Only regular files can be opened or edited.';
  if (error?.apiCode === 'INSUFFICIENT_STORAGE') return 'The server does not have enough space to save this file.';
  if (error?.status === 413 || error?.apiCode === 'FILE_TOO_LARGE') {
    return operation === 'preview'
      ? 'This image is larger than the preview limit. Download it to view it.'
      : 'This text file is larger than the editor limit.';
  }
  return operation === 'preview'
    ? 'Could not load the image preview.'
    : 'Could not read or save the file.';
}

function isConnectionFailure(error) {
  return ['authentication', 'connection', 'connection_changed', 'timeout'].includes(error?.kind)
    || error?.status === 401;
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
  listServerDirectory: listDirectory = listServerDirectory,
  createDirectory: createDirectoryRequest = createServerDirectory,
  createFile: createFileRequest = createServerFile,
  renameFile: renameFileRequest = renameServerFile,
  deleteFile: deleteFileRequest = deleteServerFile,
  copyFile: copyFileRequest = copyServerFile,
  moveFile: moveFileRequest = moveServerFile,
  uploadTransfer: uploadTransferRequest = uploadServerFile,
  downloadTransfer: downloadTransferRequest = downloadServerFile,
  statServerObject: statServerObjectRequest = statServerObject,
  readFileText: readFileTextRequest = readServerFileText,
  saveFileText: saveFileTextRequest = saveServerFileText,
  previewImage: previewImageRequest = readServerImagePreview,
  dialog = null,
  getDownloadsPath = () => null,
  dragCacheRoot,
  transferFileSystem,
  confirmDelete: confirmDeletion = async ({ count, containsDirectories }) => {
    const { response } = await require('electron').dialog.showMessageBox(getMainWindow(), {
      type: 'warning',
      buttons: ['Delete', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      title: count === 1 ? 'Delete item?' : 'Delete items?',
      message: `Delete ${count} selected ${count === 1 ? 'item' : 'items'}?`,
      detail: containsDirectories
        ? 'Selected folders and all of their contents will be permanently deleted.'
        : 'This operation cannot be undone.'
    });
    return response === 0;
  },
  clipboardWriteText = (value) => require('electron').clipboard.writeText(value),
  healthCheckIntervalMs = HEALTH_CHECK_INTERVAL_MS,
  logger = console
}) {
  let activeConnection = null;
  let serverInfoRequest = null;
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
        const publicError = new Error(error?.clientMessage || 'Unable to complete this request.');
        if (error?.code === 'FILE_CHANGED') publicError.code = 'FILE_CHANGED';
        throw publicError;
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

  function invalidFileRequest(message = 'The file operation request is invalid.') {
    const error = new Error(message);
    error.clientMessage = message;
    throw error;
  }

  function validateRequestObject(value, fields) {
    if (!value || typeof value !== 'object' || Array.isArray(value)
        || Object.keys(value).some((key) => !fields.includes(key))) {
      invalidFileRequest();
    }
    return value;
  }

  function validateOperationPath(input, allowRoot = false) {
    let result;
    try {
      result = normalizeDirectoryPath(input);
    } catch {
      invalidFileRequest('Enter a valid server path.');
    }
    if (!allowRoot && result === '/') invalidFileRequest('The server root cannot be changed.');
    return result;
  }

  function validateOperationName(input) {
    if (typeof input !== 'string' || Buffer.byteLength(input, 'utf8') > 255 || !input.trim()
        || input === '.' || input === '..' || /[\\/\0-\x1f\x7f]/.test(input)) {
      invalidFileRequest('Enter a valid file or folder name.');
    }
    return input;
  }

  function validateSourcePaths(input) {
    if (!Array.isArray(input) || input.length < 1 || input.length > MAX_BATCH_SIZE) {
      invalidFileRequest(`Select between 1 and ${MAX_BATCH_SIZE} items.`);
    }
    const result = input.map((source) => validateOperationPath(source));
    if (new Set(result).size !== result.length) invalidFileRequest('The same item cannot be selected more than once.');
    return result;
  }

  function requireActiveConnection() {
    if (!activeConnection || appState.getSnapshot().connectionStatus !== 'connected') {
      invalidFileRequest('Connect to a server before using file operations.');
    }
    return activeConnection;
  }

  function updateConnectionAfterFileFailure(connection, error) {
    if (activeConnection !== connection || !isConnectionFailure(error)) return;
    activeConnection = null;
    stopHealthMonitor();
    appState.update({
      connectionStatus: connectionStatusFor(error),
      serverInfo: null,
      serverUrl: null,
      lastConnectionError: publicConnectionError(error)
    });
  }

  function refreshServerInfo(connection) {
    if (serverInfoRequest?.connection === connection) return serverInfoRequest.promise;

    const request = { connection, promise: null };
    request.promise = (async () => {
      const result = await connectServer({
        url: connection.url,
        token: connection.token,
        timeoutMs: 8000
      });
      if (activeConnection !== connection
          || appState.getSnapshot().connectionStatus !== 'connected') {
        const error = new Error('The server connection changed.');
        error.kind = 'connection_changed';
        throw error;
      }
      const snapshot = appState.update({ serverInfo: result.info, lastConnectionError: null });
      return snapshot.serverInfo;
    })().finally(() => {
      if (serverInfoRequest === request) serverInfoRequest = null;
    });
    serverInfoRequest = request;
    return request.promise;
  }

  const transferManager = createTransferManager({
    getConnection: () => activeConnection,
    getMainWindow,
    getDownloadsPath,
    dialog,
    uploadFile: uploadTransferRequest,
    downloadFile: downloadTransferRequest,
    statObject: statServerObjectRequest,
    fileSystem: transferFileSystem,
    onChange(transfers) {
      const window = getMainWindow();
      if (!window || window.isDestroyed()) return;
      try {
        window.webContents.send('transfers:updated', transfers);
      } catch (error) {
        logger.error('[transfers] unable to publish transfer state', {
          name: error?.name || 'Error'
        });
      }
    },
    onRequestFailure: updateConnectionAfterFileFailure,
    logger
  });

  const dragFiles = dragCacheRoot && createDragFiles({
    root: dragCacheRoot, transfers: transferManager, getConnection: () => activeConnection, logger
  });

  function validateTransferPaths(input) {
    if (!Array.isArray(input) || input.length < 1 || input.length > MAX_TRANSFER_FILES) {
      invalidFileRequest(`Select between 1 and ${MAX_TRANSFER_FILES} files.`);
    }
    const paths = input.map((filePath) => validateOperationPath(filePath));
    if (new Set(paths).size !== paths.length) {
      invalidFileRequest('The same file cannot be selected more than once.');
    }
    return paths;
  }

  async function performFileOperation(channel, operation, request, connection) {
    if (activeConnection !== connection || appState.getSnapshot().connectionStatus !== 'connected') {
      return {
        success: false,
        connectionLost: true,
        message: 'The server connection changed. Refresh and check the directory before retrying.'
      };
    }
    try {
      const result = await operation({
        ...request,
        baseUrl: connection.url,
        token: connection.token,
        timeoutMs: 60000
      });
      return { success: true, result };
    } catch (error) {
      logIpcFailure(logger, channel, error, connection.token);
      updateConnectionAfterFileFailure(connection, error);
      return {
        success: false,
        connectionLost: isConnectionFailure(error),
        message: publicOperationError(error, channel)
      };
    }
  }

  async function performSingleFileOperation(channel, operation, request) {
    const connection = requireActiveConnection();
    const result = await performFileOperation(channel, operation, request, connection);
    if (!result.success) {
      throw Object.assign(new Error(result.message), { clientMessage: result.message });
    }
    return result.result;
  }

  async function performContentOperation(channel, operation, request, kind) {
    const connection = requireActiveConnection();
    try {
      const result = await operation({
        ...request,
        baseUrl: connection.url,
        token: connection.token,
        timeoutMs: 60000
      });
      if (activeConnection !== connection
          || appState.getSnapshot().connectionStatus !== 'connected') {
        const error = new Error('The server connection changed.');
        error.kind = 'connection_changed';
        throw error;
      }
      return result;
    } catch (error) {
      logIpcFailure(logger, channel, error, connection.token);
      updateConnectionAfterFileFailure(connection, error);
      const message = publicContentError(error, kind);
      const safeError = { clientMessage: message };
      if (error?.apiCode === 'FILE_CHANGED') safeError.code = 'FILE_CHANGED';
      throw Object.assign(new Error(message), safeError);
    }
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
    void transferManager.cancelAll();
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
        await refreshServerInfo(monitoredConnection);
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

  handle('connection:disconnect', async () => {
    stopHealthMonitor();
    activeConnection = null;
    const snapshot = appState.update({
      connectionStatus: 'disconnected',
      serverInfo: null,
      serverUrl: null,
      lastConnectionError: null
    });
    await transferManager.cancelAll();
    return snapshot;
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

  handle('server:refresh-info', async () => {
    if (appState.getSnapshot().currentPage !== 'overview') {
      invalidFileRequest('Open Server Overview before refreshing server information.');
    }
    const connection = requireActiveConnection();
    try {
      return await refreshServerInfo(connection);
    } catch (error) {
      if (activeConnection === connection) {
        logIpcFailure(logger, 'server:refresh-info', error, connection.token);
        updateConnectionAfterFileFailure(connection, error);
      }
      let message = 'Could not refresh server information.';
      if (error?.kind === 'authentication' || error?.status === 401) {
        message = 'Authorization failed. Reconnect with a valid API Token.';
      } else if (error?.kind === 'timeout') {
        message = 'The server did not respond in time. Try refreshing again.';
      } else if (error?.kind === 'connection' || error?.kind === 'connection_changed') {
        message = 'The server connection was lost.';
      } else if (error?.kind === 'api') {
        message = 'The server returned invalid or unavailable information.';
      }
      throw Object.assign(new Error(message), { clientMessage: message });
    }
  });

  handle('files:list', async (_event, requestedPath) => {
    let directoryPath;
    try {
      directoryPath = normalizeDirectoryPath(requestedPath);
    } catch {
      const error = new Error('The directory path is invalid.');
      error.clientMessage = error.message;
      throw error;
    }

    if (!activeConnection || appState.getSnapshot().connectionStatus !== 'connected') {
      const error = new Error('Connect to a server before browsing files.');
      error.clientMessage = error.message;
      throw error;
    }

    const connection = activeConnection;
    try {
      const result = await listDirectory({
        baseUrl: connection.url,
        token: connection.token,
        directoryPath,
        timeoutMs: 8000
      });
      if (activeConnection !== connection
          || appState.getSnapshot().connectionStatus !== 'connected') {
        const error = new Error('The server connection changed. Reconnect and try again.');
        error.kind = 'connection_changed';
        throw error;
      }
      return result;
    } catch (error) {
      logIpcFailure(logger, 'files:list', error, connection.token);
      updateConnectionAfterFileFailure(connection, error);
      const message = publicFileError(error);
      throw Object.assign(new Error(message), { clientMessage: message });
    }
  });

  handle('files:read-text', (_event, request) => {
    validateRequestObject(request, ['filePath']);
    return performContentOperation('files:read-text', readFileTextRequest, {
      filePath: validateOperationPath(request.filePath)
    }, 'read');
  });

  handle('files:write-text', async (_event, request) => {
    validateRequestObject(request, ['filePath', 'content', 'version']);
    if (typeof request.content !== 'string'
        || Buffer.byteLength(request.content, 'utf8') > MAX_EDITABLE_FILE_BYTES
        || typeof request.version !== 'string'
        || !/^"sha256:[a-f0-9]{64}"$/.test(request.version)) {
      invalidFileRequest('The file content or version is invalid.');
    }
    try {
      const result = await performContentOperation('files:write-text', saveFileTextRequest, {
        filePath: validateOperationPath(request.filePath),
        content: request.content,
        version: request.version
      }, 'write');
      return { ok: true, result };
    } catch (error) {
      if (error?.code === 'FILE_CHANGED') {
        return { ok: false, code: 'FILE_CHANGED', message: error.message };
      }
      throw error;
    }
  });

  handle('files:preview-image', (_event, request) => {
    validateRequestObject(request, ['filePath']);
    return performContentOperation('files:preview-image', previewImageRequest, {
      filePath: validateOperationPath(request.filePath)
    }, 'preview');
  });

  handle('files:create-directory', (_event, request) => {
    validateRequestObject(request, ['directoryPath', 'name']);
    return performSingleFileOperation('files:create-directory', createDirectoryRequest, {
      directoryPath: validateOperationPath(request.directoryPath, true),
      name: validateOperationName(request.name)
    });
  });

  handle('files:create-file', (_event, request) => {
    validateRequestObject(request, ['directoryPath', 'name']);
    return performSingleFileOperation('files:create-file', createFileRequest, {
      directoryPath: validateOperationPath(request.directoryPath, true),
      name: validateOperationName(request.name)
    });
  });

  handle('files:rename', (_event, request) => {
    validateRequestObject(request, ['filePath', 'newName']);
    return performSingleFileOperation('files:rename', renameFileRequest, {
      filePath: validateOperationPath(request.filePath),
      newName: validateOperationName(request.newName)
    });
  });

  handle('files:delete', async (_event, requestedItems) => {
    if (!Array.isArray(requestedItems) || requestedItems.length < 1
        || requestedItems.length > MAX_BATCH_SIZE) {
      invalidFileRequest(`Select between 1 and ${MAX_BATCH_SIZE} items to delete.`);
    }
    const items = requestedItems.map((item) => {
      validateRequestObject(item, ['filePath', 'recursive']);
      if (typeof item.recursive !== 'boolean') invalidFileRequest('Invalid delete options.');
      return {
        filePath: validateOperationPath(item.filePath),
        recursive: item.recursive
      };
    });
    if (new Set(items.map((item) => item.filePath)).size !== items.length) {
      invalidFileRequest('The same item cannot be deleted more than once.');
    }

    const connection = requireActiveConnection();
    const approved = await confirmDeletion({
      count: items.length,
      containsDirectories: items.some((item) => item.recursive)
    });
    if (!approved) return { cancelled: true, results: [] };

    const results = [];
    let connectionLost = false;
    for (const item of items) {
      if (connectionLost) {
        results.push({
          filePath: item.filePath,
          success: false,
          message: 'Not attempted because the server connection was lost.'
        });
        continue;
      }
      const outcome = await performFileOperation(
        'files:delete',
        deleteFileRequest,
        item,
        connection
      );
      connectionLost = outcome.connectionLost === true;
      results.push(outcome.success
        ? { filePath: item.filePath, success: true }
        : { filePath: item.filePath, success: false, message: outcome.message });
    }
    return { cancelled: false, results };
  });

  handle('files:copy', async (_event, request) => {
    validateRequestObject(request, ['sourcePaths', 'destinationDirectory']);
    const sourcePaths = validateSourcePaths(request.sourcePaths);
    const destinationDirectory = validateOperationPath(request.destinationDirectory, true);
    const connection = requireActiveConnection();
    const results = [];
    let connectionLost = false;
    for (const sourcePath of sourcePaths) {
      const destinationPath = path.posix.join(destinationDirectory, path.posix.basename(sourcePath));
      if (!connectionLost && isSameOrDescendantPath(sourcePath, destinationPath)) {
        results.push({
          sourcePath,
          success: false,
          message: 'A folder cannot be copied into itself or one of its subfolders.'
        });
        continue;
      }
      if (connectionLost) {
        results.push({
          sourcePath,
          success: false,
          message: 'Not attempted because the server connection was lost.'
        });
        continue;
      }
      const outcome = await performFileOperation(
        'files:copy',
        copyFileRequest,
        { sourcePath, destinationDirectory },
        connection
      );
      connectionLost = outcome.connectionLost === true;
      results.push(outcome.success
        ? { sourcePath, success: true, destination: outcome.result.destination }
        : { sourcePath, success: false, message: outcome.message });
    }
    return { results };
  });

  handle('files:move', async (_event, request) => {
    validateRequestObject(request, ['sourcePaths', 'destinationDirectory']);
    const sourcePaths = validateSourcePaths(request.sourcePaths);
    const destinationDirectory = validateOperationPath(request.destinationDirectory, true);
    const connection = requireActiveConnection();
    const results = [];
    let connectionLost = false;
    for (const sourcePath of sourcePaths) {
      const destinationPath = path.posix.join(destinationDirectory, path.posix.basename(sourcePath));
      if (!connectionLost && isSameOrDescendantPath(sourcePath, destinationPath)) {
        results.push({
          sourcePath,
          success: false,
          message: 'A folder cannot be moved into itself or one of its subfolders.'
        });
        continue;
      }
      if (connectionLost) {
        results.push({
          sourcePath,
          success: false,
          message: 'Not attempted because the server connection was lost.'
        });
        continue;
      }
      const outcome = await performFileOperation(
        'files:move',
        moveFileRequest,
        { sourcePath, destinationDirectory },
        connection
      );
      connectionLost = outcome.connectionLost === true;
      results.push(outcome.success
        ? { sourcePath, success: true, destination: outcome.result.destination }
        : { sourcePath, success: false, message: outcome.message });
    }
    return { results };
  });

  handle('files:copy-path', async (_event, requestedPath) => {
    const filePath = validateOperationPath(requestedPath);
    await clipboardWriteText(filePath);
    return { copied: true };
  });

  function requireFilesPage(event) {
    if (appState.getSnapshot().currentPage !== 'files'
        || (event.sender.mainFrame && event.senderFrame !== event.sender.mainFrame)) {
      invalidFileRequest('Drag and drop is only available in the file browser.');
    }
    return requireActiveConnection();
  }

  handle('drag:export', (event, request) => {
    const connection = requireFilesPage(event);
    validateRequestObject(request, ['filePaths', 'prepareOnly']);
    if (request.prepareOnly !== undefined && typeof request.prepareOnly !== 'boolean') {
      invalidFileRequest();
    }
    const filePaths = validateTransferPaths(request.filePaths);
    if (!dragFiles || filePaths.some((file, index) => file !== request.filePaths[index])) {
      invalidFileRequest();
    }
    return dragFiles.start(filePaths, connection, request.prepareOnly ? null : event.sender);
  });

  handle('drag:drop', async (event, request) => {
    const connection = requireFilesPage(event);
    validateRequestObject(request, ['directoryPath', 'localPaths']);
    const directoryPath = validateOperationPath(request.directoryPath, true);
    const { localPaths } = request;
    if (!Array.isArray(localPaths) || !localPaths.length || localPaths.length > MAX_TRANSFER_FILES
        || new Set(localPaths).size !== localPaths.length
        || localPaths.some(file => typeof file !== 'string' || file.length > 32767
          || !path.isAbsolute(file) || path.normalize(file) !== file || /[\0-\x1f\x7f]/.test(file)
          || (process.platform === 'win32' && !/^[a-z]:\\[^:]+$/i.test(file)))) {
      invalidFileRequest('Drop up to 100 local files.');
    }
    for (const file of localPaths) {
      const stat = await fs.lstat(file).catch(() => null);
      if (!stat?.isFile()) invalidFileRequest('Only regular files can be uploaded. Folders and links are unsupported.');
      validateOperationName(path.basename(file));
    }

    let listing;
    try {
      listing = await listDirectory({ baseUrl: connection.url, token: connection.token, directoryPath });
    } catch (error) {
      updateConnectionAfterFileFailure(connection, error);
      invalidFileRequest(publicFileError(error));
    }
    const names = new Set(listing.items.map(item => item.name));
    const conflicts = new Set();
    const accepted = [];
    for (const file of localPaths) {
      const name = path.basename(file);
      if (names.has(name)) conflicts.add(name);
      else accepted.push(file);
      names.add(name);
    }
    if (conflicts.size) {
      const { response } = await dialog.showMessageBox(getMainWindow(), {
        type: 'warning', title: 'Upload conflict',
        message: 'These names already exist or occur more than once in this drop.',
        detail: [...conflicts].join('\n'),
        buttons: accepted.length ? ['Cancel', 'Upload remaining files'] : ['Cancel'],
        defaultId: 0, cancelId: 0
      });
      if (response !== 1 || !accepted.length) return { cancelled: true };
    }
    if (connection !== requireFilesPage(event)) invalidFileRequest('The server connection changed.');
    const result = await transferManager.uploadFiles(accepted, directoryPath, connection);
    return { ...result, skipped: localPaths.length - accepted.length };
  });

  handle('transfers:start-upload', (_event, request) => {
    validateRequestObject(request, ['directoryPath']);
    const directoryPath = validateOperationPath(request.directoryPath, true);
    const connection = requireActiveConnection();
    return transferManager.startUpload(directoryPath, connection);
  });

  handle('transfers:start-download', (_event, request) => {
    validateRequestObject(request, ['filePaths']);
    const filePaths = validateTransferPaths(request.filePaths);
    const connection = requireActiveConnection();
    return transferManager.startDownloads(filePaths, connection);
  });

  handle('transfers:get', () => transferManager.getSnapshot());

  handle('transfers:cancel', (_event, id) => {
    if (typeof id !== 'string' || id.length > 128) {
      invalidFileRequest('Invalid transfer identifier.');
    }
    return transferManager.cancel(id);
  });

  handle('transfers:clear-completed', () => transferManager.clearCompleted());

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
    async stop() {
      activeConnection = null;
      stopHealthMonitor();
      await transferManager.stop();
      await dragFiles?.stop();
    }
  });
}

module.exports = {
  registerIpc,
  publicConnectionError,
  publicFileError,
  HEALTH_CHECK_INTERVAL_MS,
  MAX_TRANSFER_FILES
};
