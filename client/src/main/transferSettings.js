const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { hasLanguage } = require('./locales');

const defaults = Object.freeze({
  maxUploadBytes: 0, maxConcurrent: 2, uploadRate: 0, downloadRate: 0,
  collision: 'ask', retries: 0, retryDelay: 3, historyLimit: 500,
  notifications: true, downloadDirectory: null, language: 'en'
});

function validateSettings(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)
      || Object.keys(data).some(key => !Object.hasOwn(defaults, key))) throw new TypeError('Invalid settings');
  const settings = { ...defaults, ...data };
  const integer = (value, min, max) => Number.isSafeInteger(value) && value >= min && value <= max;
  if (!integer(settings.maxUploadBytes, 0, Number.MAX_SAFE_INTEGER)
      || !integer(settings.maxConcurrent, 1, 10)
      || !integer(settings.uploadRate, 0, 1024 ** 3)
      || !integer(settings.downloadRate, 0, 1024 ** 3)
      || !hasLanguage(settings.language)
      || !['ask', 'skip', 'rename', 'overwrite'].includes(settings.collision)
      || !integer(settings.retries, 0, 10) || !integer(settings.retryDelay, 1, 300)
      || !integer(settings.historyLimit, 1, 1000) || typeof settings.notifications !== 'boolean'
      || (settings.downloadDirectory !== null && (typeof settings.downloadDirectory !== 'string'
        || !path.isAbsolute(settings.downloadDirectory) || settings.downloadDirectory.includes('\0')))) {
    throw new TypeError('Invalid settings');
  }
  return settings;
}

async function createTransferSettings(userData) {
  const filename = userData && path.join(userData, 'transfer-settings.json');
  let current = defaults;
  if (filename) {
    try {
      const saved = JSON.parse(await fs.readFile(filename, 'utf8'));
      if (typeof saved?.language === 'string' && !hasLanguage(saved.language)) saved.language = defaults.language;
      current = validateSettings(saved);
    } catch (error) {
      if (error.code && error.code !== 'ENOENT') throw error;
    }
  }
  let writing = Promise.resolve();
  function save(values) {
    const next = validateSettings(values);
    const operation = writing.then(async () => {
      if (filename) {
        const temp = filename + '.' + randomUUID() + '.tmp';
        await fs.mkdir(userData, { recursive: true });
        try {
          await fs.writeFile(temp, JSON.stringify(next, null, 2), { mode: 0o600, flag: 'wx' });
          await fs.rename(temp, filename);
        } finally {
          await fs.rm(temp, { force: true });
        }
      }
      current = next;
      return { ...current };
    });
    writing = operation.catch(() => {});
    return operation;
  }
  return { get: () => ({ ...current }), save };
}

module.exports = { createTransferSettings, defaults, validateSettings };
