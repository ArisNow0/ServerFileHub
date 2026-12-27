const fs = require('node:fs/promises');
const path = require('node:path');
const { tokenMatches } = require('../middleware/auth');

function localTerminal(rootDir, size, output, exit, commands) {
  const { spawn } = require('node-pty');
  const windows = process.platform === 'win32';
  const env = {};
  for (const name of ['SystemRoot', 'SystemDrive', 'ComSpec', 'TEMP', 'TMP', 'USERPROFILE', 'USERNAME',
    'USERDOMAIN', 'HOMEDRIVE', 'HOMEPATH', 'LOCALAPPDATA', 'APPDATA', 'ProgramFiles', 'ProgramData', 'Path',
    'PATHEXT', 'HOME', 'USER', 'LOGNAME', 'LANG', 'LC_ALL', 'SHELL', 'PATH', 'TMPDIR']) {
    if (process.env[name]) env[name] = process.env[name];
  }
  // PowerShell uses PATHEXT to resolve extensionless commands such as pip.
  if (windows) env.PATHEXT ||= '.COM;.EXE;.BAT;.CMD';
  const executable = windows
    ? path.join(env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    : '/bin/bash';
  const args = windows ? ['-NoLogo', '-NoProfile'] : ['-i'];
  if (commands && windows) {
    args.push('-NoExit', '-EncodedCommand', Buffer.from(commands, 'utf16le').toString('base64'));
  } else if (commands) {
    args.push('-c', commands + '\nexec /bin/bash -i');
  }
  // The ConPTY worker inherits process.env separately from the shell's env.
  // Keep Node's watch:require messages out of that worker's data channel.
  const watch = process.env.WATCH_REPORT_DEPENDENCIES;
  if (watch) delete process.env.WATCH_REPORT_DEPENDENCIES;
  let terminal;
  try {
    terminal = spawn(executable, args, {
      ...size, cwd: rootDir, env, useConpty: windows, useConptyDll: windows, name: 'xterm-256color'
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

async function connectSSH(credentials, signal) {
  const { Client } = require('ssh2');
  const publicKey = await fs.readFile('/etc/ssh/ssh_host_ed25519_key.pub', 'utf8');
  const [type, key] = publicKey.trim().split(/\s+/);
  if (type !== 'ssh-ed25519' || !key || signal.aborted) throw new Error('SSH unavailable');
  const ssh = new Client();
  signal.addEventListener('abort', () => ssh.destroy(), { once: true });
  return new Promise((resolve, reject) => {
    ssh.on('error', reject);
    ssh.once('close', () => reject(new Error('SSH closed')));
    ssh.once('ready', () => {
      ssh.config.password = undefined;
      resolve(ssh);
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

async function authenticateConsole(credentials, signal) {
  if (process.platform === 'linux') {
    const ssh = await connectSSH(credentials, signal);
    ssh.destroy();
  }
}

async function linuxTerminal(credentials, size, output, exit, signal, directory) {
  const ssh = await connectSSH(credentials, signal);
  return new Promise((resolve, reject) => {
    ssh.once('close', () => {
      reject(new Error('SSH closed'));
      exit();
    });
    const pty = { term: 'xterm-256color', ...size };
    const onChannel = (error, channel) => {
      if (error) return reject(error);
      channel.on('data', output);
      channel.stderr.on('data', output);
      channel.once('close', exit);
      channel.on('error', exit);
      resolve({
        write: data => channel.write(data),
        resize: ({ cols, rows }) => channel.setWindow(rows, cols, 0, 0),
        close: () => ssh.destroy()
      });
    };
    if (directory) {
      const quoted = "'" + directory.replaceAll("'", "'\\''") + "'";
      ssh.exec('cd -P ' + quoted + ' && exec "$SHELL" -i', { pty }, onChannel);
    } else {
      ssh.shell(pty, onChannel);
    }
  });
}

async function openTerminal(rootDir, credentials, size, output, exit, signal, useDirectory = false) {
  if (process.platform === 'win32') return localTerminal(rootDir, size, output, exit);
  if (process.platform === 'linux') {
    return linuxTerminal(credentials, size, output, exit, signal, useDirectory ? rootDir : undefined);
  }
  throw new Error('Unsupported platform');
}

module.exports = { openTerminal, linuxTerminal, authenticateConsole, localTerminal };
