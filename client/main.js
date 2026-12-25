const { app, safeStorage } = require('electron');
const path = require('node:path');
const { createMainWindow } = require('./src/main/window');
const { registerIpc } = require('./src/main/ipc');
const { createConnectionStore } = require('./src/main/connectionStore');

let mainWindow = null;

app.whenReady().then(() => {
  const connectionStore = createConnectionStore(app.getPath('userData'), safeStorage);
  registerIpc(connectionStore, safeStorage);
  mainWindow = createMainWindow();

  app.on('activate', () => {
    if (!mainWindow || mainWindow.isDestroyed()) mainWindow = createMainWindow();
  });
}).catch((error) => {
  console.error('Не удалось запустить приложение:', error?.message || 'Неизвестная ошибка.');
  app.quit();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
