const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

if (process.argv[2] === '--check' || process.argv[2] === '--check-port') {
  const config = require('./config').loadConfig();
  if (process.argv[2] === '--check-port') {
    const probe = require('node:net').createServer();
    probe.once('error', error => {
      console.error(`Cannot listen on ${config.host}:${config.port} (${error.code}).`);
      process.exitCode = 1;
    });
    probe.listen(config.port, config.host, () => probe.close());
    return;
  }
  require('./server').createApp(config);
  if (config.consolePassword) {
    require('./services/console');
    if (process.platform === 'win32') require('node-pty');
    if (process.platform === 'linux') require('ssh2');
  }
  console.log('Server configuration and dependencies checked.');
  return;
}

const restartDelayMs = 5000;
const stateRoot = process.platform === 'win32'
  ? process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local')
  : process.env.XDG_STATE_HOME || path.join(os.homedir(), '.local', 'state');
const stateDirectory = path.join(stateRoot, 'ServerFileHub');
const logPath = path.join(stateDirectory, 'server.log');
const pidPath = path.join(stateDirectory, 'supervisor.pid');
const serverPath = path.join(__dirname, 'server.js');
const workingDirectory = path.resolve(__dirname, '..');

fs.mkdirSync(stateDirectory, { recursive: true });
try {
  if (fs.statSync(logPath).size > 10 * 1024 * 1024) {
    fs.rmSync(`${logPath}.1`, { force: true });
    fs.renameSync(logPath, `${logPath}.1`);
  }
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}

const log = fs.createWriteStream(logPath, { flags: 'a' });
let child = null;
let restartTimer = null;
let stopTimer = null;
let stopping = false;
fs.writeFileSync(pidPath, String(process.pid));

function append(data) {
  const chunk = Buffer.isBuffer(data) ? data : Buffer.from(String(data));
  process.stdout.write(chunk);
  log.write(chunk);
}

function startServer() {
  if (stopping) return;
  append(`[supervisor] Starting server with Node ${process.version}.\n`);
  const instance = spawn(process.execPath, [serverPath], {
    cwd: workingDirectory,
    env: process.env,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe']
  });
  child = instance;
  instance.stdout.on('data', append);
  instance.stderr.on('data', append);
  instance.once('error', error => append(`[supervisor] Could not start server: ${error.message}\n`));
  instance.once('close', (code, signal) => {
    if (child === instance) child = null;
    if (stopping) {
      process.exitCode = 0;
      log.end();
      return;
    }
    append(`[supervisor] Server exited (code=${code ?? 'none'}, signal=${signal ?? 'none'}); restarting in ${restartDelayMs / 1000}s.\n`);
    restartTimer = setTimeout(startServer, restartDelayMs);
  });
}

function stop(signal) {
  if (stopping) return;
  stopping = true;
  clearTimeout(restartTimer);
  append(`[supervisor] Stopping server (${signal}).\n`);
  if (!child) {
    process.exitCode = 0;
    log.end();
    return;
  }
  child.kill(signal === 'SIGINT' ? 'SIGINT' : 'SIGTERM');
  stopTimer = setTimeout(() => {
    if (child) child.kill('SIGKILL');
  }, 15000);
  stopTimer.unref();
}

process.on('SIGINT', () => stop('SIGINT'));
process.on('SIGTERM', () => stop('SIGTERM'));
process.once('exit', () => {
  clearTimeout(stopTimer);
  try {
    if (fs.readFileSync(pidPath, 'utf8') === String(process.pid)) fs.unlinkSync(pidPath);
  } catch {}
  log.end();
});

startServer();
