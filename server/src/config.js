const path = require('node:path');
const fs = require('node:fs');
const dotenv = require('dotenv');

class ConfigError extends Error {}

function loadConfig({ env = process.env, envFile = path.join(__dirname, '..', '.env') } = {}) {
  const result = dotenv.config({ path: envFile, processEnv: env, quiet: true });
  if (result.error && result.error.code !== 'ENOENT') {
    throw new ConfigError('Не удалось прочитать файл конфигурации .env.');
  }

  const host = (env.HOST ?? '0.0.0.0').trim();
  const portText = String(env.PORT ?? '3000').trim();
  const rootDir = (env.ROOT_DIR ?? '').trim();
  const apiToken = String(env.API_TOKEN ?? '').trim();
  const maxUploadText = String(env.MAX_UPLOAD_SIZE ?? '10737418240').trim();
  const nodeEnv = (env.NODE_ENV ?? 'development').trim();

  if (!host) throw new ConfigError('HOST не должен быть пустым.');
  if (!apiToken) throw new ConfigError('API_TOKEN должен быть непустым.');
  if (!/^\d+$/.test(portText) || Number(portText) < 1 || Number(portText) > 65535) {
    throw new ConfigError('PORT должен быть целым числом от 1 до 65535.');
  }
  if (!rootDir || !path.isAbsolute(rootDir)) {
    throw new ConfigError('ROOT_DIR должен быть задан абсолютным путём.');
  }
  if (!/^\d+$/.test(maxUploadText) || Number(maxUploadText) < 1) {
    throw new ConfigError('MAX_UPLOAD_SIZE должен быть положительным целым числом байт.');
  }
  try {
    if (!fs.statSync(rootDir).isDirectory()) throw new Error('Not a directory');
  } catch {
    throw new ConfigError('ROOT_DIR должен указывать на существующий каталог.');
  }
  if (!['development', 'test', 'production'].includes(nodeEnv)) {
    throw new ConfigError('NODE_ENV должен быть development, test или production.');
  }

  return Object.freeze({
    host,
    port: Number(portText),
    rootDir: fs.realpathSync.native(path.resolve(rootDir)),
    apiToken,
    maxUploadSize: Number(maxUploadText),
    nodeEnv
  });
}

module.exports = { ConfigError, loadConfig };
