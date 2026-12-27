const express = require('express');
const helmet = require('helmet');
const http = require('node:http');
const https = require('node:https');
const fs = require('node:fs');
const path = require('node:path');
const { loadConfig, ConfigError } = require('./config');
const { HttpError, errorHandler } = require('./lib/errors');
const { createAuthMiddleware } = require('./middleware/auth');
const { createFilesRouter } = require('./routes/files');
const { createTransferRouter } = require('./routes/transfer');
const { createServerOverview } = require('./services/serverOverview');
const { createLocations } = require('./lib/locations');
const { protectFile } = require('./lib/fsGuard');
const { version } = require('../package.json');

function createApp(config = null) {
  const resolvedConfig = config ?? loadConfig();
  const app = express();
  protectFile(resolvedConfig.envFile || path.join(__dirname, '..', '.env'));
  protectFile(resolvedConfig.tlsKeyFile);
  const locations = createLocations(resolvedConfig.rootDir, resolvedConfig.roots);
  const consoleEnabled = Boolean(resolvedConfig.consolePassword) && ['linux', 'win32'].includes(process.platform);
  const getOverview = createServerOverview(resolvedConfig.rootDir, app);
  app.disable('x-powered-by');
  app.use(helmet());
  app.use(express.json({ limit: '64kb' }));
  app.get('/api/health', (req, res) => res.json({ status: 'ok', version }));
  app.get('/api/server/info', createAuthMiddleware(resolvedConfig.apiToken), async (req, res) => {
    const overview = req.query.overview === '1' ? await getOverview() : undefined;
    res.set('Cache-Control', 'no-store');
    res.json({
      overview,
      version,
      nodeVersion: process.version,
      platform: process.platform,
      architecture: process.arch,
      maxUploadSize: resolvedConfig.maxUploadSize,
      resumableTransfers: true,
      consoleEnabled,
      consoleDirectoryEnabled: consoleEnabled,
      consoleRemoteHttpEnabled: resolvedConfig.host === '0.0.0.0',
      uptime: process.uptime(),
      uptimeSeconds: process.uptime(),
      rootDir: resolvedConfig.rootDir,
      locations: locations.virtual ? locations.entries.map(({ name, rootDir, disk }) => ({
        name, disk: disk ?? (rootDir === path.parse(rootDir).root)
      })) : undefined
    });
  });
  app.use('/api/files', createAuthMiddleware(resolvedConfig.apiToken), createFilesRouter(locations));
  app.use('/api/files', createAuthMiddleware(resolvedConfig.apiToken), createTransferRouter(locations, resolvedConfig.maxUploadSize));
  app.use((req, res, next) => next(new HttpError(404)));
  app.use(errorHandler);
  return app;
}

function startServer(config = loadConfig()) {
  const app = createApp(config);
  const server = config.tlsCertFile
    ? https.createServer({ cert: fs.readFileSync(config.tlsCertFile), key: fs.readFileSync(config.tlsKeyFile) }, app)
    : http.createServer(app);
  if (config.consolePassword) require('./services/console').attachConsole(server, config);
  return server.listen(config.port, config.host);
}

if (require.main === module) {
  try {
    const config = loadConfig();
    const server = startServer(config);
    server.on('listening', () => {
      console.log(`ServerFileHub слушает ${config.host}:${config.port}`);
    });
    server.on('error', error => {
      console.error(`Не удалось запустить HTTP-сервер на ${config.host}:${config.port} (${error.code}).`);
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
      server.closeConsoles?.();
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
