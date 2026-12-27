const { contextBridge, ipcRenderer } = require('electron');

function listen(channel, callback) {
  ipcRenderer.on(channel, (_event, data) => callback(data));
}

contextBridge.exposeInMainWorld('terminalApi', {
  onInfo: callback => listen('console:info', callback),
  onStatus: callback => listen('console:status', callback),
  onOutput: callback => listen('console:output', callback),
  onPaste: callback => listen('console:paste', callback),
  copy: text => ipcRenderer.send('console:copy', text),
  paste: () => ipcRenderer.send('console:paste'),
  onSession: callback => listen('console:session', callback),
  session: data => ipcRenderer.send('console:session', data),
  autostart: data => ipcRenderer.send('console:autostart', data),
  disconnect: () => ipcRenderer.send('console:disconnect'),
  login: data => ipcRenderer.send('console:login', data),
  forget: () => ipcRenderer.send('console:forget'),
  write: data => ipcRenderer.send('console:write', data),
  resize: size => ipcRenderer.send('console:resize', size),
  end: () => ipcRenderer.send('console:end'),
  newWindow: () => ipcRenderer.send('console:new')
});
