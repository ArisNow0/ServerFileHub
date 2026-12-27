const path = require('node:path');
const WebSocket = require('ws');
const { createConsoleCredentials, targetFor } = require('./consoleCredentials');
const { catalogFor } = require('./locales');

function createConsoleWindows(ipcMain, getConnection, getLanguage) {
  const windows = new Map();
  const credentials = createConsoleCredentials();
  const send = (entry, channel, data) => {
    if (!entry.window.isDestroyed()) entry.window.webContents.send(channel, data);
  };
  const status = (entry, state, text) => send(entry, 'console:status', { state, text });

  function close(entry) {
    windows.delete(entry.contents);
    entry.socket?.terminate();
  }

  function open(info, directory, autostart = false) {
    const connection = getConnection();
    const url = new URL(connection.url);
    if (!info?.consoleEnabled || !['win32', 'linux'].includes(info.platform)) throw Object.assign(new Error(), {
      clientMessage: 'Set CONSOLE_PASSWORD on the server and restart it to enable Console.'
    });
    if (url.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
        && !info.consoleRemoteHttpEnabled) {
      throw Object.assign(new Error(), { clientMessage: 'Connect over HTTPS to open a remote console.' });
    }
    if (windows.size >= 4) throw Object.assign(new Error(), { clientMessage: 'Close a console window first.' });
    const { app, BrowserWindow } = require('electron');
    const iconDirectory = app.isPackaged ? process.resourcesPath : path.resolve(__dirname, '../../..');
    const window = new BrowserWindow({
      width: 1040, height: 660, minWidth: 560, minHeight: 380,
      icon: path.join(iconDirectory, 'logo_no_back.png'),
      title: 'Console — ' + url.host, autoHideMenuBar: true, backgroundColor: '#11131a',
      webPreferences: {
        preload: path.join(__dirname, '..', 'preload', 'console.js'),
        sandbox: true, contextIsolation: true, nodeIntegration: false
      }
    });
    const target = targetFor(connection, info.platform);
    const entry = { window, contents: window.webContents, connection, info, target, directory, socket: null };
    windows.set(window.webContents, entry);
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('will-navigate', event => event.preventDefault());
    window.webContents.on('will-redirect', event => event.preventDefault());
    window.webContents.setIgnoreMenuShortcuts(true);
    window.webContents.on('did-start-navigation', (_event, _url, inPlace, mainFrame) => {
      if (mainFrame && !inPlace) entry.socket?.terminate();
    });
    window.webContents.once('destroyed', () => close(entry));
    window.webContents.once('render-process-gone', () => window.destroy());
    window.webContents.on('did-finish-load', () => send(entry, 'console:info', {
      host: url.host, platform: info.platform, remembered: Boolean(credentials.load(target)), autostart,
      language: getLanguage(), messages: catalogFor(getLanguage())
    }));
    window.loadFile(path.join(__dirname, '..', 'renderer', 'pages', 'console.html'))
      .catch(() => { if (!window.isDestroyed()) window.destroy(); });
  }

  function login(entry, data) {
    if (entry.socket || !data || !Number.isInteger(data.cols) || !Number.isInteger(data.rows)) return;
    const { cols, rows } = data;
    const automatic = data.password === undefined;
    const account = automatic ? credentials.load(entry.target) : data;
    const linux = entry.info.platform === 'linux';
    if (typeof account?.password !== 'string' || !account.password || account.password.length > 1024
        || (linux && (typeof account.username !== 'string' || !account.username || account.username.length > 64
          || typeof account.userPassword !== 'string' || !account.userPassword || account.userPassword.length > 1024))) {
      return status(entry, 'closed', 'Enter your console credentials.');
    }
    let loginData = { password: account.password };
    if (linux) Object.assign(loginData, { username: account.username, userPassword: account.userPassword });
    const url = new URL('/api/console', entry.connection.url);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    const socket = new WebSocket(url, {
      headers: { Authorization: 'Bearer ' + entry.connection.token },
      handshakeTimeout: 8000, maxPayload: 4 * 1024 * 1024, perMessageDeflate: false
    });
    entry.socket = socket;
    entry.ready = false;
    entry.managed = false;
    entry.sessionId = null;
    entry.forgotten = false;
    status(entry, 'connecting', 'Connecting…');
    socket.once('open', () => {
      socket.send(JSON.stringify({ type: 'login', ...loginData, cols, rows, sessions: true }));
    });
    socket.on('message', (buffer, binary) => {
      if (binary) return send(entry, 'console:output', buffer);
      let message;
      try {
        message = JSON.parse(buffer.toString());
      } catch {
        return socket.terminate();
      }
      if (message?.type === 'ready' && !entry.ready && !entry.managed) {
        entry.managed = message.sessions === true;
        entry.ready = !entry.managed;
        const remembered = automatic || credentials.save(entry.target, loginData);
        loginData = null;
        send(entry, 'console:status', {
          state: entry.managed ? 'authenticated' : 'ready',
          text: remembered ? 'Connected' : 'Connected · Login remembered until app exit',
          autostart: message.autostart === true
        });
      } else if (entry.managed) {
        if (message?.type === 'attached') {
          entry.sessionId = message.id;
          entry.ready = true;
        } else if (message?.type === 'ended') {
          entry.sessionId = null;
          entry.ready = false;
        }
        send(entry, 'console:session', message);
      }
    });
    socket.on('error', () => socket.terminate());
    socket.once('close', code => {
      entry.socket = null;
      if (!windows.has(entry.contents)) return;
      if (automatic && !entry.ready && code === 1008) credentials.forget(entry.target);
      loginData = null;
      const message = entry.forgotten ? 'Login forgotten.'
        : code === 1008 ? 'Check the console password and account access.'
        : code === 1000 ? 'Session ended.' : 'Console connection failed or was lost.';
      send(entry, 'console:status', { state: 'closed', text: message, remembered: Boolean(credentials.load(entry.target)) });
    });
  }

  function listen(channel, callback) {
    ipcMain.on?.('console:' + channel, (event, data) => {
      const entry = windows.get(event.sender);
      if (!entry || event.senderFrame !== event.sender.mainFrame || getConnection() !== entry.connection) return;
      callback(entry, data);
    });
  }
  listen('login', login);
  listen('autostart', (entry, data) => {
    if (!entry.managed || entry.socket?.readyState !== WebSocket.OPEN || !data) return;
    const { action, id, revision, name, commands, enabled, sessionId } = data;
    if (!['save', 'delete', 'run', 'stop'].includes(action)) return;
    const message = JSON.stringify({ type: 'autostart', action, id, revision, name, commands, enabled, sessionId });
    if (Buffer.byteLength(message) <= 65536) entry.socket.send(message);
    else send(entry, 'console:session', { type: 'autostart-error' });
  });
  listen('copy', (entry, text) => {
    if (entry.ready && typeof text === 'string' && text) require('electron').clipboard.writeText(text);
  });
  listen('paste', entry => {
    if (entry.ready) send(entry, 'console:paste', require('electron').clipboard.readText());
  });
  listen('session', (entry, data) => {
    if (!entry.managed || entry.socket?.readyState !== WebSocket.OPEN) return;
    const { type, id, cols, rows } = data || {};
    if (!['create', 'attach'].includes(type) || !Number.isInteger(cols) || !Number.isInteger(rows)) return;
    const message = { type, cols, rows };
    if (type === 'attach') {
      if (typeof id !== 'string' || id.length > 64) return;
      message.id = id;
    } else {
      if (entry.directory !== undefined) message.directory = entry.directory;
      if (entry.info.platform === 'linux') {
        const login = credentials.load(entry.target);
        if (!login) return entry.socket.close(1008);
        message.userPassword = login.userPassword;
      }
    }
    entry.socket.send(JSON.stringify(message));
  });
  listen('forget', entry => {
    credentials.forget(entry.target);
    for (const other of windows.values()) {
      if (other.target !== entry.target) continue;
      if (other === entry) {
        other.forgotten = true;
        if (other.socket) other.socket.terminate();
        else status(other, 'closed', 'Login forgotten.');
      } else {
        close(other);
        other.window.destroy();
      }
    }
  });
  listen('new', entry => {
    if (windows.size < 4) open(entry.info, entry.directory);
    else status(entry, 'limit', 'Four windows are already open.');
  });
  listen('write', (entry, data) => {
    if (!entry.ready || entry.socket?.readyState !== WebSocket.OPEN || typeof data !== 'string') return;
    const bytes = Buffer.from(data);
    for (let offset = 0; offset < bytes.length; offset += 65536) {
      if (entry.socket.bufferedAmount > 4 * 1024 * 1024) return entry.socket.terminate();
      entry.socket.send(bytes.subarray(offset, offset + 65536));
    }
  });
  listen('resize', (entry, size) => {
    if (entry.ready && entry.socket?.readyState === WebSocket.OPEN && Number.isInteger(size?.cols)
        && Number.isInteger(size?.rows)) {
      entry.socket.send(JSON.stringify({ type: 'resize', cols: size.cols, rows: size.rows }));
    }
  });
  listen('end', entry => {
    if (entry.managed && entry.sessionId && entry.socket?.readyState === WebSocket.OPEN) {
      entry.socket.send(JSON.stringify({ type: 'end', id: entry.sessionId }));
    } else {
      entry.socket?.close(1000);
    }
  });
  listen('disconnect', entry => entry.socket?.close(1000));
  return {
    open,
    closeAll() {
      for (const entry of windows.values()) {
        close(entry);
        entry.window.destroy();
      }
    }
  };
}

module.exports = { createConsoleWindows };
