const express = require('express');
const helmet = require('helmet');
const { loadConfig, ConfigError } = require('./config');
const { HttpError, errorHandler } = require('./lib/errors');
const { createAuthMiddleware } = require('./middleware/auth');
const { createFilesRouter } = require('./routes/files');
const { createTransferRouter } = require('./routes/transfer');
const { version } = require('../package.json');

function createApp(config = null) {
  const resolvedConfig = config ?? loadConfig();
  const app = express();
  app.disable('x-powered-by');
  app.use(helmet());
  app.use(express.json({ limit: '64kb' }));
  app.get('/api/health', (req, res) => res.json({ status: 'ok', version }));
  app.get('/api/server/info', createAuthMiddleware(resolvedConfig.apiToken), (req, res) => {
    res.json({
      version,
      nodeVersion: process.version,
      platform: process.platform,
      architecture: process.arch,
      uptime: process.uptime(),
      uptimeSeconds: process.uptime(),
      rootDir: resolvedConfig.rootDir
    });
  });
  app.use('/api/files', createAuthMiddleware(resolvedConfig.apiToken), createFilesRouter(resolvedConfig.rootDir));
  app.use('/api/files', createAuthMiddleware(resolvedConfig.apiToken), createTransferRouter(resolvedConfig.rootDir, resolvedConfig.maxUploadSize));
  app.use((req, res, next) => next(new HttpError(404)));
  app.use(errorHandler);
  return app;
}

function startServer(config = loadConfig()) {
  return createApp(config).listen(config.port, config.host);
}

if (require.main === module) {
  try {
    const config = loadConfig();
    const server = startServer(config);
    server.on('listening', () => {
      console.log(`ServerFileHub слушает ${config.host}:${config.port}`);
    });
    server.on('error', () => {
      console.error('Не удалось запустить HTTP-сервер.');
      process.exitCode = 1;
    });

    let stopping = false;
    const shutdown = () => {
      if (stopping) return;
      stopping = true;
      const timer = setTimeout(() => {
        server.closeAllConnections();
        process.exitCode = 1;
      }, 10000);
      timer.unref();
      server.close(() => clearTimeout(timer));
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
  } catch (error) {
    console.error(error instanceof ConfigError ? error.message : 'Не удалось запустить сервер.');
    process.exitCode = 1;
  }
}

module.exports = { createApp, startServer };
