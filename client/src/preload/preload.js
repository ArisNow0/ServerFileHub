const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('serverFileHub', {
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
  }
});
