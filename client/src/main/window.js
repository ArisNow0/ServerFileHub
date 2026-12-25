const { BrowserWindow } = require('electron');
const path = require('node:path');
const { fileURLToPath } = require('node:url');

const pagesDirectory = path.resolve(__dirname, '..', 'renderer', 'pages');
const pageFiles = new Set([
  'serverfilehub_connection.html',
  'serverfilehub_files.html',
  'serverfilehub_transfers.html',
  'serverfilehub_server_overview.html'
]);

function isAllowedPageUrl(url) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'file:') return false;
    const filePath = path.resolve(fileURLToPath(parsed));
    return path.dirname(filePath) === pagesDirectory && pageFiles.has(path.basename(filePath));
  } catch {
    return false;
  }
}

function createMainWindow() {
  const window = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 680,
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
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event, url) => {
    if (!isAllowedPageUrl(url)) event.preventDefault();
  });
  window.webContents.on('will-redirect', (event, url) => {
    if (!isAllowedPageUrl(url)) event.preventDefault();
  });
  window.loadFile(path.join(pagesDirectory, 'serverfilehub_connection.html'));
  window.webContents.on('render-process-gone', (_event, details) => {
    console.error('Renderer остановлен:', details.reason);
  });
  return window;
}

module.exports = { createMainWindow, isAllowedPageUrl };
