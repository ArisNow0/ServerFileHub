const { app, BrowserWindow } = require('electron');
const path = require('node:path');
const { fileURLToPath } = require('node:url');
const { PAGE_FILES } = require('./appState');

const pagesDirectory = path.resolve(__dirname, '..', 'renderer', 'pages');
const pageFiles = new Set(Object.values(PAGE_FILES));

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

function pageFromUrl(url) {
  if (!isAllowedPageUrl(url)) return null;
  const fileName = path.basename(fileURLToPath(new URL(url)));
  return Object.keys(PAGE_FILES).find((page) => PAGE_FILES[page] === fileName) || null;
}

function createMainWindow(appState) {
  const initialPage = appState.getInitialPage();
  const iconDirectory = app.isPackaged ? process.resourcesPath : path.resolve(__dirname, '../../..');
  const window = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 680,
    autoHideMenuBar: true,
    backgroundColor: '#0d1117',
    title: 'ServerFileHub',
    icon: path.join(iconDirectory, 'logo_no_back.png'),
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('before-input-event', (_event, input) => {
    const refresh = input.control && !input.shift && !input.alt && !input.meta
      && input.key.toLowerCase() === 'r' && appState.getSnapshot().currentPage === 'files';
    window.webContents.setIgnoreMenuShortcuts(refresh);
  });
  window.webContents.on('will-navigate', (event, url) => {
    if (!isAllowedPageUrl(url)) event.preventDefault();
    else if (pageFromUrl(url) !== 'connection' && appState.getSnapshot().connectionStatus !== 'connected') {
      event.preventDefault();
      appState.update({ currentPage: 'connection' });
      window.loadFile(path.join(pagesDirectory, PAGE_FILES.connection))
        .catch((error) => console.error('Unable to open the Connection page:', error?.code || error?.name));
    }
  });
  window.webContents.on('will-redirect', (event, url) => {
    if (!isAllowedPageUrl(url)) event.preventDefault();
  });
  window.webContents.on('did-navigate', (_event, url) => {
    const page = pageFromUrl(url);
    if (page) appState.update({ currentPage: page });
  });
  window.loadFile(path.join(pagesDirectory, PAGE_FILES[initialPage]))
    .catch((error) => console.error('Unable to load the initial page:', error?.code || error?.name));
  window.webContents.on('render-process-gone', (_event, details) => {
    console.error('Renderer остановлен:', details.reason);
  });
  return window;
}

module.exports = { createMainWindow, isAllowedPageUrl, pageFromUrl, pagesDirectory };
