const { app, safeStorage } = require('electron');
const path = require('node:path');
const { createMainWindow } = require('./src/main/window');
const { registerIpc } = require('./src/main/ipc');
const { createConnectionStore } = require('./src/main/connectionStore');
const { createAppState } = require('./src/main/appState');

let mainWindow = null;
let ipcController = null;
const appState = createAppState((snapshot) => {
  try {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('app:state-changed', snapshot);
    }
  } catch (error) {
    console.error('Could not publish application state:', error?.code || error?.name || 'Error');
  }
});

app.whenReady().then(() => {
  const connectionStore = createConnectionStore(app.getPath('userData'), safeStorage);
  ipcController = registerIpc(connectionStore, {
    appState,
    getMainWindow: () => mainWindow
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

app.on('before-quit', () => {
  ipcController?.stop();
});
