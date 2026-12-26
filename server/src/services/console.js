const { WebSocketServer, WebSocket } = require('ws');
const { tokenMatches } = require('../middleware/auth');
const { openTerminal } = require('./terminal');

const MAX_SESSIONS = 4;
const MAX_BUFFER = 4 * 1024 * 1024;

function validSize({ cols, rows }) {
  return Number.isInteger(cols) && cols >= 2 && cols <= 500
    && Number.isInteger(rows) && rows >= 1 && rows <= 200;
}

function validLogin(message, config) {
  if (!message || message.type !== 'login' || !validSize(message)
      || !tokenMatches(message.password, config.consolePassword)) return false;
  if (process.platform === 'win32') return true;
  return process.platform === 'linux' && typeof message.username === 'string'
    && /^[a-zA-Z_][a-zA-Z0-9_.-]{0,63}$/.test(message.username) && message.username !== 'root'
    && typeof message.userPassword === 'string' && message.userPassword.length > 0
    && message.userPassword.length <= 1024;
}

function handleSession(socket, config, open) {
  const controller = new AbortController();
  let terminal;
  let started = false;
  let alive = true;
  const timeout = setTimeout(() => socket.terminate(), 15000);
  const heartbeat = setInterval(() => {
    if (!alive) return socket.terminate();
    alive = false;
    socket.ping();
  }, 30000);
  socket.on('pong', () => { alive = true; });
  socket.on('error', () => socket.terminate());
  socket.once('close', () => {
    clearTimeout(timeout);
    clearInterval(heartbeat);
    controller.abort();
    terminal?.close();
  });

  function output(data) {
    if (socket.readyState !== WebSocket.OPEN) return;
    if (socket.bufferedAmount > MAX_BUFFER) return socket.terminate();
    socket.send(Buffer.from(data));
  }

  async function login(message) {
    started = true;
    if (!validLogin(message, config)) {
      setTimeout(() => socket.close(1008, 'Authentication failed'), 750);
      return;
    }
    const { cols, rows } = message;
    try {
      const credentials = { username: message.username, userPassword: message.userPassword };
      const session = await open(config.rootDir, credentials, { cols, rows }, output,
        () => socket.close(terminal ? 1000 : 1008, 'Session ended'), controller.signal);
      if (socket.readyState !== WebSocket.OPEN) return session.close();
      terminal = session;
      clearTimeout(timeout);
      socket.send(JSON.stringify({ type: 'ready' }));
    } catch {
      socket.close(1008, 'Terminal login failed');
    }
  }

  socket.on('message', (data, binary) => {
    try {
      if (binary && terminal) {
        terminal.write(data);
        return;
      }
      if (!binary) {
        const message = JSON.parse(data.toString('utf8'));
        if (!started) return void login(message);
        if (terminal && message.type === 'resize' && validSize(message)) {
          terminal.resize(message);
          return;
        }
      }
    } catch {
      // Invalid frames close only the affected terminal.
    }
    socket.close(1008, 'Invalid message');
  });
}

function attachConsole(server, config, open = openTerminal) {
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 65536, perMessageDeflate: false });
  server.on('upgrade', (req, socket, head) => {
    const local = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(socket.remoteAddress);
    const token = /^Bearer ([^\s]+)$/.exec(req.headers.authorization || '')?.[1];
    if (req.url !== '/api/console' || req.headers.origin
        || (!socket.encrypted && !local && config.host !== '0.0.0.0')
        || !tokenMatches(token, config.apiToken) || !config.consolePassword) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      return;
    }
    if (sockets.clients.size >= MAX_SESSIONS) {
      socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      return;
    }
    sockets.handleUpgrade(req, socket, head, ws => handleSession(ws, config, open));
  });
  server.closeConsoles = () => {
    for (const socket of sockets.clients) socket.terminate();
    sockets.close();
  };
}

module.exports = { attachConsole };
