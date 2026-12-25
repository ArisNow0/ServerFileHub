const { BrowserWindow } = require('electron');
const path = require('node:path');

function createMainWindow() {
  const window = new BrowserWindow({
    width: 520,
    height: 720,
    minWidth: 420,
    minHeight: 620,
    autoHideMenuBar: true,
    backgroundColor: '#0d1117',
    title: 'ServerFileHub',
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  window.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  window.webContents.on('render-process-gone', (_event, details) => {
    console.error('Renderer остановлен:', details.reason);
  });
  return window;
}

module.exports = { createMainWindow };
