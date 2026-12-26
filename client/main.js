const { app, dialog, safeStorage } = require('electron');
const path = require('node:path');
const { createMainWindow } = require('./src/main/window');
const { registerIpc } = require('./src/main/ipc');
const { createConnectionStore } = require('./src/main/connectionStore');
const { createAppState } = require('./src/main/appState');
const { createTransferSettings } = require('./src/main/transferSettings');
const { createTransferJournal } = require('./src/main/transferJournal');

let mainWindow = null;
let ipcController = null;
let quitAfterTransferShutdown = false;
let transferShutdown = null;
const appState = createAppState((snapshot) => {
  try {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('app:state-changed', snapshot);
    }
  } catch (error) {
    console.error('Could not publish application state:', error?.code || error?.name || 'Error');
  }
});

app.whenReady().then(async () => {
  const transferSettings = await createTransferSettings(app.getPath('userData'));
  const journal = await createTransferJournal(app.getPath('userData'), safeStorage);
  const connectionStore = createConnectionStore(app.getPath('userData'), safeStorage);
  ipcController = registerIpc(connectionStore, {
    appState,
    getMainWindow: () => mainWindow,
    dialog,
    transferSettings,
    journal,
    dragCacheRoot: path.join(app.getPath('userData'), 'drag-cache'),
    getDownloadsPath: () => app.getPath('downloads')
  });
  mainWindow = createMainWindow(appState);

  app.on('activate', () => {
    if (!mainWindow || mainWindow.isDestroyed()) mainWindow = createMainWindow(appState);
  });
}).catch((error) => {
  console.error('Не удалось запустить приложение:', error?.message || 'Неизвестная ошибка.');
  app.quit();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', (event) => {
  if (quitAfterTransferShutdown || !ipcController) return;
  event.preventDefault();
  if (transferShutdown) return;

  transferShutdown = ipcController.stop();
  transferShutdown.then(() => {
    quitAfterTransferShutdown = true;
    app.quit();
  }).catch((error) => {
    console.error('Could not stop file transfers cleanly:', error?.name || 'Error');
    quitAfterTransferShutdown = true;
    app.quit();
  });
});
