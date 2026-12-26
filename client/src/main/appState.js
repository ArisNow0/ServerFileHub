const { validateServerInfoResponse } = require('./serverClient');
const { hasLanguage } = require('./locales');

const PAGE_FILES = Object.freeze({
  connection: 'serverfilehub_connection.html',
  files: 'serverfilehub_files.html',
  transfers: 'serverfilehub_transfers.html',
  overview: 'serverfilehub_server_overview.html'
});

const CONNECTION_STATUSES = new Set([
  'disconnected',
  'connecting',
  'connected',
  'auth_error',
  'connection_error'
]);
const STATE_FIELDS = new Set([
  'connectionStatus',
  'currentPage',
  'filesDirectory',
  'rememberDirectory',
  'language',
  'serverInfo',
  'serverUrl',
  'lastConnectionError'
]);

function createAppState(onChange = () => {}) {
  let state = {
    connectionStatus: 'disconnected',
    currentPage: 'connection',
    filesDirectory: '/',
    locationPaths: {},
    rememberDirectory: true,
    language: 'en',
    serverInfo: null,
    serverUrl: null,
    lastConnectionError: null,
    revision: 0
  };

  function getSnapshot() {
    return {
      ...state,
      locationPaths: { ...state.locationPaths },
      serverInfo: state.serverInfo ? structuredClone(state.serverInfo) : null
    };
  }

  function update(patch) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)
        || Object.keys(patch).some((key) => !STATE_FIELDS.has(key))) {
      throw new TypeError('Invalid application state update.');
    }
    if (Object.hasOwn(patch, 'connectionStatus') && !CONNECTION_STATUSES.has(patch.connectionStatus)) {
      throw new TypeError('Invalid connection status.');
    }
    if (Object.hasOwn(patch, 'currentPage') && !Object.hasOwn(PAGE_FILES, patch.currentPage)) {
      throw new TypeError('Invalid application page.');
    }
    const safePatch = { ...patch };
    if (Object.hasOwn(safePatch, 'language') && !hasLanguage(safePatch.language)) {
      throw new TypeError('Invalid language.');
    }
    if (Object.hasOwn(safePatch, 'rememberDirectory') && typeof safePatch.rememberDirectory !== 'boolean') {
      throw new TypeError('Invalid directory preference.');
    }
    if (Object.hasOwn(safePatch, 'filesDirectory') && typeof safePatch.filesDirectory !== 'string') {
      throw new TypeError('Invalid file browser directory.');
    }
    if (safePatch.connectionStatus && safePatch.connectionStatus !== 'connected') {
      safePatch.filesDirectory = '/';
      safePatch.locationPaths = {};
    }
    if (safePatch.filesDirectory && state.serverInfo?.locations) {
      const name = safePatch.filesDirectory.split('/')[1];
      if (state.serverInfo.locations.some(item => item.name === name)) {
        safePatch.locationPaths = { ...state.locationPaths, [name]: safePatch.filesDirectory };
      }
    }
    if (Object.hasOwn(safePatch, 'serverInfo')) {
      safePatch.serverInfo = safePatch.serverInfo && typeof safePatch.serverInfo === 'object'
        ? validateServerInfoResponse(safePatch.serverInfo)
        : null;
    }
    if (Object.hasOwn(safePatch, 'serverUrl')
        && safePatch.serverUrl !== null && typeof safePatch.serverUrl !== 'string') {
      throw new TypeError('Invalid server URL state.');
    }
    if (Object.hasOwn(safePatch, 'lastConnectionError')
        && safePatch.lastConnectionError !== null && typeof safePatch.lastConnectionError !== 'string') {
      throw new TypeError('Invalid connection error state.');
    }
    state = { ...state, ...safePatch, revision: state.revision + 1 };
    const snapshot = getSnapshot();
    onChange(snapshot);
    return snapshot;
  }

  return Object.freeze({
    getSnapshot,
    update,
    getPageFile(page) {
      return PAGE_FILES[page] || null;
    },
    getInitialPage() {
      return state.connectionStatus === 'connected' ? state.currentPage : 'connection';
    }
  });
}

module.exports = { createAppState, PAGE_FILES, CONNECTION_STATUSES };
