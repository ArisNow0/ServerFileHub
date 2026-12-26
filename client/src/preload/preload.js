const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('serverFileHub', {
  getAppState() {
    return ipcRenderer.invoke('app:get-state');
  },
  navigate(page) {
    return ipcRenderer.invoke('app:navigate', page);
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
  startUpload(directoryPath) {
    return ipcRenderer.invoke('transfers:start-upload', { directoryPath });
  },
  startDownloads(filePaths) {
    return ipcRenderer.invoke('transfers:start-download', { filePaths });
  },
  getTransfers() {
    return ipcRenderer.invoke('transfers:get');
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
