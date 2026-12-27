const { contextBridge, ipcRenderer, webUtils } = require('electron');

// File paths stay in the isolated preload context. Only trusted OS drops may supply them.
let dragListener;
let pasteRequested = false;

// A page script cannot read and upload Windows clipboard files on its own.
function allowPaste(event) {
  if (!event.isTrusted || event.defaultPrevented) return;
  const keyboard = event.type === 'keydown' && event.ctrlKey && !event.altKey && !event.shiftKey
    && !event.metaKey && event.key.toLowerCase() === 'v' && !event.repeat
    && !event.target.closest('input, textarea, select, [contenteditable], dialog');
  const menu = event.type === 'click' && event.target.closest('#context-menu [data-command="Paste"]');
  if (!keyboard && !menu) return;
  pasteRequested = true;
  setTimeout(() => { pasteRequested = false; }, 0);
}
window.addEventListener('keydown', allowPaste, true);
window.addEventListener('click', allowPaste, true);
function reportDrag(channel, operation) {
  operation.then(
    result => dragListener?.(channel, result),
    error => dragListener?.(channel, { error: error.message })
  );
}

window.addEventListener('dragover', event => {
  if (event.dataTransfer?.types.includes('Files')) event.preventDefault();
}, true);

window.addEventListener('drop', event => {
  const files = event.dataTransfer?.files;
  if (!files?.length) return;
  event.preventDefault();
  if (!event.isTrusted || !dragListener) return;
  const browser = event.target.closest('#file-browser')
    || (event.target.closest('#location-tabs') && document.getElementById('file-browser'));
  if (!browser || browser.dataset.dropDisabled) return;
  const target = event.target.closest('[data-drop-directory]');
  if (!target) return;
  if (files.length > 100) {
    dragListener('drag:drop', { error: 'Drop up to 100 local files.' });
    return;
  }
  const localPaths = Array.from(files, file => webUtils.getPathForFile(file));
  reportDrag('drag:drop', ipcRenderer.invoke('drag:drop', {
    directoryPath: target.dataset.dropDirectory, localPaths
  }));
}, true);

function exportFiles(event) {
  const handle = event.target.closest('[data-drag-file]');
  if (!handle) return;
  const prepareOnly = event.type === 'pointerdown';
  if (prepareOnly && event.button !== 0) return;
  if (!prepareOnly) event.preventDefault();
  if (!event.isTrusted || !dragListener) return;
  const browser = handle.closest('#file-browser');
  if (!browser || browser.dataset.dropDisabled) return;
  const row = handle.closest('[data-action="select-file"]');
  const selected = row.getAttribute('aria-selected') === 'true'
    ? [...browser.querySelectorAll('[aria-selected="true"]')] : [row];
  const filePaths = selected.map(item => item.querySelector('[data-drag-file]')?.dataset.dragFile);
  if (filePaths.includes(undefined)) {
    dragListener('drag:export', { error: 'Select files only to drag to Windows.' });
    return;
  }
  reportDrag('drag:export', ipcRenderer.invoke('drag:export', { filePaths, prepareOnly }));
}

window.addEventListener('pointerdown', exportFiles, true);
window.addEventListener('dragstart', exportFiles, true);

contextBridge.exposeInMainWorld('serverFileHub', {
  onDragResult(callback) {
    if (typeof callback !== 'function') throw new TypeError('A drag result callback is required.');
    dragListener = callback;
  },
  getAppState() {
    return ipcRenderer.invoke('app:get-state');
  },
  getTranslations() {
    return ipcRenderer.invoke('app:get-translations');
  },
  checkForUpdates() {
    return ipcRenderer.invoke('app:check-updates');
  },
  openRepository() {
    return ipcRenderer.invoke('app:open-repository');
  },
  openReleases() {
    return ipcRenderer.invoke('app:open-releases');
  },
  setRememberDirectory(enabled) {
    return ipcRenderer.invoke('app:remember-directory', enabled);
  },
  navigate(page) {
    return ipcRenderer.invoke('app:navigate', page);
  },
  openConsole(directory) {
    return ipcRenderer.invoke('console:open', directory);
  },
  openAutostart() {
    return ipcRenderer.invoke('console:autostart');
  },
  onAppStateChanged(callback) {
    if (typeof callback !== 'function') throw new TypeError('A state change callback is required.');
    const listener = (_event, state) => callback(state);
    ipcRenderer.on('app:state-changed', listener);
    return () => ipcRenderer.removeListener('app:state-changed', listener);
  },
  connect(config) {
    return ipcRenderer.invoke('connection:connect', config);
  },
  disconnect() {
    return ipcRenderer.invoke('connection:disconnect');
  },
  getConnectionStatus() {
    return ipcRenderer.invoke('connection:get-status');
  },
  refreshServerInfo() {
    return ipcRenderer.invoke('server:refresh-info');
  },
  getSavedConnections() {
    return ipcRenderer.invoke('connections:get-saved');
  },
  saveConnection(config) {
    return ipcRenderer.invoke('connections:save', config);
  },
  deleteConnection(id) {
    return ipcRenderer.invoke('connections:delete', id);
  },
  connectSaved(id) {
    return ipcRenderer.invoke('connections:connect-saved', id);
  },
  listFiles(directoryPath) {
    return ipcRenderer.invoke('files:list', directoryPath);
  },
  searchFiles(query) {
    return ipcRenderer.invoke('files:search', query);
  },
  cancelSearch() {
    return ipcRenderer.invoke('files:cancel-search');
  },
  inspectDirectory(directoryPath) {
    return ipcRenderer.invoke('files:list', directoryPath, false);
  },
  readTextFile(filePath) {
    return ipcRenderer.invoke('files:read-text', { filePath });
  },
  saveTextFile(filePath, content, version) {
    return ipcRenderer.invoke('files:write-text', { filePath, content, version }).then((response) => {
      if (response?.ok === false && response.code === 'FILE_CHANGED'
          && typeof response.message === 'string') {
        const error = new Error(response.message);
        error.code = 'FILE_CHANGED';
        throw error;
      }
      if (response?.ok !== true || !response.result) {
        throw new Error('The main process returned an invalid save response.');
      }
      return response.result;
    });
  },
  previewImage(filePath) {
    return ipcRenderer.invoke('files:preview-image', { filePath });
  },
  createDirectory(directoryPath, name) {
    return ipcRenderer.invoke('files:create-directory', { directoryPath, name });
  },
  createFile(directoryPath, name) {
    return ipcRenderer.invoke('files:create-file', { directoryPath, name });
  },
  renameFile(filePath, newName) {
    return ipcRenderer.invoke('files:rename', { filePath, newName });
  },
  deleteFiles(items) {
    return ipcRenderer.invoke('files:delete', items);
  },
  copyFiles(sourcePaths, destinationDirectory) {
    return ipcRenderer.invoke('files:copy', { sourcePaths, destinationDirectory });
  },
  moveFiles(sourcePaths, destinationDirectory) {
    return ipcRenderer.invoke('files:move', { sourcePaths, destinationDirectory });
  },
  copyFilePath(filePath) {
    return ipcRenderer.invoke('files:copy-path', filePath);
  },
  getClipboardState() {
    return ipcRenderer.invoke('clipboard:state');
  },
  stageFiles(action, sourcePaths) {
    return ipcRenderer.invoke('clipboard:stage', { action, sourcePaths });
  },
  pasteFiles() {
    if (!pasteRequested) return Promise.reject(new Error('Use Ctrl+V or the Paste menu item.'));
    pasteRequested = false;
    return ipcRenderer.invoke('clipboard:paste');
  },
  downloadClipboardFiles() {
    return ipcRenderer.invoke('clipboard:download');
  },
  startUpload(directoryPath) {
    return ipcRenderer.invoke('transfers:start-upload', { directoryPath });
  },
  startDownloads(filePaths) {
    return ipcRenderer.invoke('transfers:start-download', { filePaths });
  },
  getTransfers() {
    return ipcRenderer.invoke('transfers:get');
  },
  getTransferSettings() {
    return ipcRenderer.invoke('settings:get');
  },
  chooseDownloadDirectory() {
    return ipcRenderer.invoke('settings:choose-directory');
  },
  saveTransferSettings(settings) {
    return ipcRenderer.invoke('settings:save', settings);
  },
  retryTransfer(id) {
    return ipcRenderer.invoke('transfers:retry', id);
  },
  resumeTransfer(id) {
    return ipcRenderer.invoke('transfers:resume', id);
  },
  clearTransferHistory(id) {
    return ipcRenderer.invoke('transfers:clear-history', id);
  },
  cancelTransfer(id) {
    return ipcRenderer.invoke('transfers:cancel', id);
  },
  clearCompletedTransfers() {
    return ipcRenderer.invoke('transfers:clear-completed');
  },
  onTransfersChanged(callback) {
    if (typeof callback !== 'function') throw new TypeError('A transfer state callback is required.');
    const listener = (_event, transfers) => callback(transfers);
    ipcRenderer.on('transfers:updated', listener);
    return () => ipcRenderer.removeListener('transfers:updated', listener);
  }
});
