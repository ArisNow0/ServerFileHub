const { contextBridge, ipcRenderer } = require('electron');

function listen(channel, callback) {
  ipcRenderer.on(channel, (_event, data) => callback(data));
}

contextBridge.exposeInMainWorld('terminalApi', {
  onInfo: callback => listen('console:info', callback),
  onStatus: callback => listen('console:status', callback),
  onOutput: callback => listen('console:output', callback),
  login: data => ipcRenderer.send('console:login', data),
  forget: () => ipcRenderer.send('console:forget'),
  write: data => ipcRenderer.send('console:write', data),
  resize: size => ipcRenderer.send('console:resize', size),
  end: () => ipcRenderer.send('console:end'),
  newWindow: () => ipcRenderer.send('console:new')
});
