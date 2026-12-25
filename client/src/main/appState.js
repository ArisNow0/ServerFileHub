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
  'serverInfo',
  'serverUrl',
  'lastConnectionError'
]);
const SERVER_INFO_FIELDS = [
  'version',
  'nodeVersion',
  'platform',
  'architecture',
  'uptime',
  'uptimeSeconds',
  'rootDir'
];

function createAppState(onChange = () => {}) {
  let state = {
    connectionStatus: 'disconnected',
    currentPage: 'connection',
    serverInfo: null,
    serverUrl: null,
    lastConnectionError: null,
    revision: 0
  };

  function getSnapshot() {
    return {
      ...state,
      serverInfo: state.serverInfo ? { ...state.serverInfo } : null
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
    if (Object.hasOwn(safePatch, 'serverInfo')) {
      safePatch.serverInfo = safePatch.serverInfo && typeof safePatch.serverInfo === 'object'
        ? Object.fromEntries(SERVER_INFO_FIELDS
          .filter((field) => Object.hasOwn(safePatch.serverInfo, field))
          .map((field) => [field, safePatch.serverInfo[field]]))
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
