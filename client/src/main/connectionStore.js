const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

function createConnectionStore(userDataPath, safeStorage) {
  const filePath = path.join(userDataPath, 'connections.json');
  const secretsFilePath = path.join(userDataPath, 'connection-secrets.json');
  let pendingWrite = Promise.resolve();

  function serializeWrite(operation) {
    const result = pendingWrite.then(operation);
    pendingWrite = result.catch(() => {});
    return result;
  }

  async function readConnections() {
    try {
      const text = await fs.readFile(filePath, 'utf8');
      const parsed = JSON.parse(text);
      if (!parsed || !Array.isArray(parsed.connections)) return [];
      return parsed.connections
        .filter((item) => item && typeof item.id === 'string' && typeof item.name === 'string' && typeof item.url === 'string')
        .map((item) => ({ id: item.id, name: item.name, url: item.url }));
    } catch (error) {
      if (error?.code === 'ENOENT') return [];
      throw error;
    }
  }

  async function writeConnections(connections) {
    await fs.mkdir(userDataPath, { recursive: true });
    const temporary = `${filePath}.tmp-${randomUUID()}`;
    await fs.writeFile(temporary, JSON.stringify({ connections }, null, 2), { mode: 0o600 });
    await fs.rename(temporary, filePath);
  }

  async function getSavedConnections() {
    return readConnections();
  }

    async function readSecrets() {
      try {
        const text = await fs.readFile(secretsFilePath, 'utf8');
        const parsed = JSON.parse(text);
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
      } catch (error) {
        if (error?.code === 'ENOENT') return {};
        throw error;
      }
    }

    async function writeSecrets(secrets) {
      await fs.mkdir(userDataPath, { recursive: true });
      const temporary = `${secretsFilePath}.tmp-${randomUUID()}`;
      await fs.writeFile(temporary, JSON.stringify(secrets), { mode: 0o600 });
      await fs.rename(temporary, secretsFilePath);
    }

    async function saveSecret(id, token) {
      if (!safeStorage.isEncryptionAvailable()) {
        const error = new Error('Безопасное хранилище недоступно.');
        error.kind = 'storage_unavailable';
        throw error;
      }
      const encrypted = safeStorage.encryptString(token);
      const secrets = await readSecrets();
      secrets[id] = encrypted.toString('base64');
      await writeSecrets(secrets);
    }

    async function loadSecret(id) {
      if (!safeStorage.isEncryptionAvailable()) return null;
      const secrets = await readSecrets();
      const encoded = secrets[id];
      if (typeof encoded !== 'string') return null;
      try {
        return safeStorage.decryptString(Buffer.from(encoded, 'base64'));
      } catch {
        return null;
      }
    }

    async function saveConnection(config) {
      if (!config || typeof config !== 'object') throw new Error('Некорректные настройки подключения.');
      if (typeof config.name !== 'string' || config.name.trim() === '') throw new Error('Введите название подключения.');
      if (typeof config.url !== 'string' || typeof config.token !== 'string') throw new Error('Некорректные настройки подключения.');

      const connections = await readConnections();
      const existing = config.id ? connections.find((item) => item.id === config.id) : null;
      const id = existing?.id || randomUUID();
      const connection = { id, name: config.name.trim(), url: config.url.trim() };
      const index = connections.findIndex((item) => item.id === id);
      if (index >= 0) connections[index] = connection;
      else connections.push(connection);

      await writeConnections(connections);
      try {
        await saveSecret(id, config.token);
      } catch (error) {
        await writeConnections(connections.filter((item) => item.id !== id));
        throw error;
      }
      return connection;
    }

    async function deleteConnection(id) {
      if (typeof id !== 'string') throw new Error('Некорректный идентификатор подключения.');
      const connections = await readConnections();
      const secrets = await readSecrets();
      const previousSecret = secrets[id];
      delete secrets[id];
      await writeSecrets(secrets);
      try {
        await writeConnections(connections.filter((item) => item.id !== id));
      } catch (error) {
        if (previousSecret !== undefined) {
          secrets[id] = previousSecret;
          await writeSecrets(secrets);
        }
        throw error;
      }
    }

    async function connectSaved(id) {
      const connections = await readConnections();
      const connection = connections.find((item) => item.id === id);
      if (!connection) throw new Error('Сохранённое подключение не найдено.');
      const token = await loadSecret(id);
      if (!token) {
        const error = new Error('Сохранённый API Token недоступен.');
        error.kind = 'storage_unavailable';
        throw error;
      }
      return { ...connection, token };
    }

    return {
      getSavedConnections,
      saveConnection: config => serializeWrite(() => saveConnection(config)),
      deleteConnection: id => serializeWrite(() => deleteConnection(id)),
      connectSaved
    };
  }

  module.exports = { createConnectionStore };
