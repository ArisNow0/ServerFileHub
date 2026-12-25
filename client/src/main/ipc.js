const { ipcMain } = require('electron');
const { connectToServer } = require('./serverClient');

function validateName(value) {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= 100;
}

function validateUrl(value) {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= 2048;
}

function validateToken(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 4096;
}

function registerIpc(connectionStore, safeStorage) {
  let status = { state: 'disconnected', message: 'Нет подключения' };

  ipcMain.handle('connection:connect', async (_event, config) => {
    if (!config || typeof config !== 'object') throw new Error('Некорректные настройки подключения.');
    if (!validateUrl(config.url) || !validateToken(config.token)) throw new Error('Проверьте адрес сервера и API Token.');

    status = { state: 'connecting', message: 'Подключение...' };
    try {
      const result = await connectToServer({
        url: config.url,
        token: config.token,
        timeoutMs: 8000
      });
      status = { state: 'connected', message: 'Подключено', baseUrl: result.baseUrl, serverInfo: result.info };
      if (config.save) {
        await connectionStore.saveConnection({
          id: config.id,
          name: validateName(config.name) ? config.name : result.baseUrl,
          url: result.baseUrl,
          token: config.token
        });
      }
      return {
        status,
        health: result.health,
        info: result.info
      };
    } catch (error) {
      if (error.kind !== 'storage_unavailable') {
        if (error.kind === 'authentication') status = { state: 'authentication-error', message: error.message };
        else status = { state: 'connection-error', message: error.message };
      } else {
        status = { ...status, storageError: true };
      }
      throw error;
    }
  });

  ipcMain.handle('connection:disconnect', () => {
    status = { state: 'disconnected', message: 'Нет подключения' };
    return status;
  });

  ipcMain.handle('connection:get-status', () => status);

  ipcMain.handle('connections:get-saved', () => connectionStore.getSavedConnections());

  ipcMain.handle('connections:save', async (_event, config) => {
    if (!config || typeof config !== 'object') throw new Error('Некорректные настройки подключения.');
    if (!validateName(config.name) || !validateUrl(config.url) || !validateToken(config.token)) {
      throw new Error('Проверьте название, адрес сервера и API Token.');
    }
    return connectionStore.saveConnection(config);
  });

  ipcMain.handle('connections:delete', async (_event, id) => {
    if (typeof id !== 'string' || !/^[-a-zA-Z0-9]+$/.test(id)) throw new Error('Некорректный идентификатор.');
    await connectionStore.deleteConnection(id);
  });

  ipcMain.handle('connections:connect-saved', async (_event, id) => {
    if (typeof id !== 'string') throw new Error('Некорректный идентификатор.');
    let config;
    try {
      config = await connectionStore.connectSaved(id);
    } catch (error) {
      status = { state: 'disconnected', message: error.message, storageError: error.kind === 'storage_unavailable' };
      throw error;
    }
    status = { state: 'connecting', message: 'Подключение...' };
    try {
      const result = await connectToServer({ url: config.url, token: config.token, timeoutMs: 8000 });
      status = { state: 'connected', message: 'Подключено', baseUrl: result.baseUrl };
      return { status, health: result.health, info: result.info };
    } catch (error) {
      status = { state: error.kind === 'authentication' ? 'authentication-error' : 'connection-error', message: error.message };
      throw error;
    }
  });
}

module.exports = { registerIpc };
