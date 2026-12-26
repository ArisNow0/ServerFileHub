const fs = require('node:fs/promises');
const path = require('node:path');
const { tokenMatches } = require('../middleware/auth');

function windowsTerminal(rootDir, size, output, exit) {
  const { spawn } = require('node-pty');
  const env = {};
  for (const name of ['SystemRoot', 'SystemDrive', 'ComSpec', 'TEMP', 'TMP', 'USERPROFILE', 'USERNAME',
    'USERDOMAIN', 'HOMEDRIVE', 'HOMEPATH', 'LOCALAPPDATA', 'APPDATA', 'ProgramFiles', 'ProgramData', 'Path',
    'PATHEXT']) {
    if (process.env[name]) env[name] = process.env[name];
  }
  // PowerShell uses PATHEXT to resolve extensionless commands such as pip.
  env.PATHEXT ||= '.COM;.EXE;.BAT;.CMD';
  const executable = path.join(env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  // The ConPTY worker inherits process.env separately from the shell's env.
  // Keep Node's watch:require messages out of that worker's data channel.
  const watch = process.env.WATCH_REPORT_DEPENDENCIES;
  if (watch) delete process.env.WATCH_REPORT_DEPENDENCIES;
  let terminal;
  try {
    terminal = spawn(executable, ['-NoLogo', '-NoProfile'], {
      ...size, cwd: rootDir, env, useConpty: true, useConptyDll: true, name: 'xterm-256color'
    });
  } finally {
    if (watch) process.env.WATCH_REPORT_DEPENDENCIES = watch;
  }
  terminal.onData(output);
  let ended = false;
  terminal.onExit(() => {
    ended = true;
    exit();
  });
  return {
    write: data => terminal.write(data.toString('utf8')),
    resize: ({ cols, rows }) => terminal.resize(cols, rows),
    close: () => { if (!ended) terminal.kill(); }
  };
}

async function linuxTerminal(credentials, size, output, exit, signal) {
  const { Client } = require('ssh2');
  const publicKey = await fs.readFile('/etc/ssh/ssh_host_ed25519_key.pub', 'utf8');
  const [type, key] = publicKey.trim().split(/\s+/);
  if (type !== 'ssh-ed25519' || !key || signal.aborted) throw new Error('SSH unavailable');
  const ssh = new Client();
  const close = () => ssh.destroy();
  signal.addEventListener('abort', close, { once: true });
  return new Promise((resolve, reject) => {
    ssh.on('error', reject);
    ssh.once('close', () => {
      reject(new Error('SSH closed'));
      exit();
    });
    ssh.once('ready', () => {
      ssh.config.password = undefined;
      ssh.shell({ term: 'xterm-256color', ...size }, (error, channel) => {
        if (error) return reject(error);
        channel.on('data', output);
        channel.stderr.on('data', output);
        channel.once('close', exit);
        channel.on('error', exit);
        resolve({
          write: data => channel.write(data),
          resize: ({ cols, rows }) => channel.setWindow(rows, cols, 0, 0),
          close
        });
      });
    });
    ssh.connect({
      host: '127.0.0.1',
      port: 22,
      username: credentials.username,
      password: credentials.userPassword,
      authHandler: ['password'],
      algorithms: { serverHostKey: ['ssh-ed25519'] },
      hostVerifier: received => tokenMatches(received.toString('base64'), key),
      readyTimeout: 10000
    });
  });
}

async function openTerminal(rootDir, credentials, size, output, exit, signal) {
  if (process.platform === 'win32') return windowsTerminal(rootDir, size, output, exit);
  if (process.platform === 'linux') return linuxTerminal(credentials, size, output, exit, signal);
  throw new Error('Unsupported platform');
}

module.exports = { openTerminal, linuxTerminal };
