const path = require('node:path');
const fs = require('node:fs');
const dotenv = require('dotenv');
const { configuredRoots } = require('./lib/locations');

class ConfigError extends Error {}

function loadConfig({ env = process.env, envFile = path.join(__dirname, '..', '.env') } = {}) {
  const result = dotenv.config({ path: envFile, processEnv: env, quiet: true });
  if (result.error && result.error.code !== 'ENOENT') {
    throw new ConfigError('Не удалось прочитать файл конфигурации .env.');
  }

  const host = (env.HOST ?? '0.0.0.0').trim();
  const portText = String(env.PORT ?? '3000').trim();
  let rootDir = (env.ROOT_DIR ?? '').trim();
  let roots;
  if (env.ROOT_DIRS?.trim()) {
    try {
      roots = configuredRoots(env.ROOT_DIRS);
      rootDir = roots[0].rootDir;
    } catch {
      throw new ConfigError('ROOT_DIRS должен содержать JSON с уникальными именами и абсолютными путями к существующим каталогам.');
    }
  }
  const apiToken = String(env.API_TOKEN ?? '').trim();
  const maxUploadText = String(env.MAX_UPLOAD_SIZE ?? '10737418240').trim();
  const nodeEnv = (env.NODE_ENV ?? 'development').trim();
  const consolePassword = env.CONSOLE_PASSWORD || '';
  const tlsCertFile = env.TLS_CERT_FILE?.trim();
  const tlsKeyFile = env.TLS_KEY_FILE?.trim();
  if (Boolean(tlsCertFile) !== Boolean(tlsKeyFile)) {
    throw new ConfigError('Для HTTPS укажите TLS_CERT_FILE и TLS_KEY_FILE.');
  }
  if (consolePassword && (consolePassword.trim().length < 12 || consolePassword.length > 1024
      || consolePassword === apiToken)) {
    throw new ConfigError('CONSOLE_PASSWORD должен отличаться от API_TOKEN и содержать от 12 до 1024 символов.');
  }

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
    roots,
    envFile,
    apiToken,
    consolePassword,
    tlsCertFile,
    tlsKeyFile,
    maxUploadSize: Number(maxUploadText),
    nodeEnv
  });
}

module.exports = { ConfigError, loadConfig };
