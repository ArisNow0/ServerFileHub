const { randomUUID } = require('node:crypto');
const { WebSocketServer, WebSocket } = require('ws');
const { Terminal } = require('@xterm/headless');
const { SerializeAddon } = require('@xterm/addon-serialize');
const fs = require('node:fs');
const { createLocations } = require('../lib/locations');
const { resolveSafePath } = require('../lib/fsGuard');
const { tokenMatches } = require('../middleware/auth');
const { openTerminal, authenticateConsole, localTerminal } = require('./terminal');
const { createScriptStore, scriptOwner } = require('./autostart');

const MAX_SESSIONS = 4;
const MAX_BUFFER = 4 * 1024 * 1024;
const MAX_SNAPSHOT = 4 * 1024 * 1024;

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

function resolveDirectory(locations, directory) {
  if (typeof directory !== 'string' || !directory.startsWith('/') || directory.length > 4096
      || /[\\\x00-\x1f\x7f]/.test(directory) || (process.platform === 'win32' && directory.includes(':'))
      || directory.slice(1).split('/').some(part => part === '..' || part === '.'
        || part.trim() !== part || (!part && directory !== '/'))) {
    throw new Error('Invalid directory');
  }
  const { rootDir, input } = locations.resolve(directory);
  const relative = locations.virtual ? input : input.slice(1) || '.';
  const target = resolveSafePath(rootDir, relative, { allowMissing: false, noSymlinks: true });
  if (!fs.statSync(target).isDirectory()) throw new Error('Expected a directory');
  return target;
}

function attachConsole(server, config, open = openTerminal, authenticate = authenticateConsole, run = localTerminal) {
  const locations = createLocations(config.rootDir, config.roots);
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 65536, perMessageDeflate: false });
  const sessions = new Map();
  const owner = scriptOwner();
  const running = new Map();
  let scripts;
  if (owner && config.envFile) {
    try {
      scripts = createScriptStore(config.envFile);
    } catch {
      console.error('Could not load autostart scripts.');
    }
  }
  let nextNumber = 1;

  function send(socket, message) {
    if (socket.readyState !== WebSocket.OPEN) return;
    if (socket.bufferedAmount > MAX_BUFFER) return socket.terminate();
    socket.send(Buffer.isBuffer(message) ? message : JSON.stringify(message));
  }

  function publish() {
    for (const socket of sockets.clients) {
      if (!socket.managed) continue;
      const list = [];
      for (const session of sessions.values()) {
        if (session.owner === socket.owner && session.terminal && !session.legacy) {
          list.push({ id: session.id, number: session.number, attached: session.clients.size > 0,
            scriptId: session.scriptId, name: scripts?.get(session.scriptId)?.name });
        }
      }
      send(socket, { type: 'sessions', sessions: list });
    }
  }

  function publishScripts(clients = sockets.clients) {
    const list = scripts.list().map(script => ({ ...script, sessionId: running.get(script.id)?.id }));
    for (const socket of clients) {
      if (socket.managed && socket.owner === owner) {
        send(socket, { type: 'autostarts', scripts: list });
      }
    }
  }

  function detach(socket) {
    socket.session?.clients.delete(socket);
    socket.session = null;
  }

  function finish(session) {
    if (!sessions.delete(session.id)) return;
    session.controller.abort();
    session.terminal?.close();
    session.screen.dispose();
    if (session.scriptId) {
      running.delete(session.scriptId);
      publishScripts();
    }
    for (const socket of session.clients) {
      detach(socket);
      if (session.legacy) socket.close(1000, 'Session ended');
      else send(socket, { type: 'ended', id: session.id });
    }
    publish();
  }

  function resize(session, size) {
    if (session.screen.cols === size.cols && session.screen.rows === size.rows) return;
    session.screen.resize(size.cols, size.rows);
    for (const client of session.clients) {
      if (!client.restoring && !session.legacy) send(client, { type: 'resized', ...size });
    }
    session.terminal.resize(size);
  }

  function attach(socket, session, size) {
    detach(socket);
    socket.session = session;
    session.clients.add(socket);
    socket.restoring = true;
    // The write callback runs after earlier output has been parsed, before later output.
    session.screen.write('', () => {
      if (socket.session !== session || socket.readyState !== WebSocket.OPEN) return;
      const { cols, rows } = session.screen;
      let snapshot = Buffer.from(session.serializer.serialize());
      if (snapshot.length > MAX_SNAPSHOT) {
        snapshot = Buffer.from(session.serializer.serialize({ scrollback: 0 }));
      }
      if (!session.legacy) send(socket, { type: 'attached', id: session.id, cols, rows });
      if (!session.legacy || snapshot.length) send(socket, snapshot);
      socket.restoring = false;
      if (session.clients.size === 1) resize(session, size);
    });
    publish();
  }

  async function create(socket, credentials, size, directory, script) {
    if (!script && sessions.size - running.size >= MAX_SESSIONS) {
      if (socket.managed) return send(socket, { type: 'limit' });
      return socket.close(1013, 'Session limit');
    }
    let cwd = config.rootDir;
    if (directory !== undefined) {
      try {
        cwd = resolveDirectory(locations, directory);
      } catch {
        return send(socket, { type: 'directory-error' });
      }
    }
    const screen = new Terminal({ ...size, allowProposedApi: true, scrollback: 2000 });
    const serializer = new SerializeAddon();
    screen.loadAddon(serializer);
    const session = {
      id: randomUUID(), number: nextNumber++, owner: script ? owner : socket.owner,
      legacy: !script && !socket.managed, scriptId: script?.id,
      controller: new AbortController(), clients: new Set(), screen, serializer
    };
    sessions.set(session.id, session);
    if (script) running.set(script.id, session);
    else socket.pending = session;
    function output(data) {
      if (!sessions.has(session.id)) return;
      const chunk = Buffer.from(data);
      screen.write(chunk);
      for (const client of session.clients) {
        if (!client.restoring) send(client, chunk);
      }
    }
    try {
      const exit = () => {
        if (!session.terminal && !script) socket.close(1008, 'Terminal login failed');
        finish(session);
      };
      const terminal = script
        ? run(cwd, size, output, exit, script.commands)
        : await open(cwd, credentials, size, output, exit, session.controller.signal, directory !== undefined);
      if (!sessions.has(session.id) || (!script && socket.readyState !== WebSocket.OPEN)) {
        terminal.close();
        return;
      }
      session.terminal = terminal;
      if (script) {
        publish();
        publishScripts();
        return;
      }
      if (session.legacy) send(socket, { type: 'ready' });
      attach(socket, session, size);
    } catch {
      finish(session);
      if (script) {
        console.error('Could not start autostart script ' + script.id);
        if (socket) send(socket, { type: 'autostart-error' });
      } else socket.close(1008, 'Terminal login failed');
    } finally {
      if (!script) socket.pending = null;
    }
  }

  function manageScript(socket, message) {
    if (!scripts || socket.owner !== owner) return send(socket, { type: 'autostart-error' });
    const script = scripts.get(message.id);
    const session = running.get(message.id);
    try {
      if (message.action === 'run' && script && !session && script.revision === message.revision) {
        return create(socket, null, { cols: 120, rows: 30 }, undefined, script);
      }
      if (message.action === 'stop' && session && session.id === message.sessionId) return finish(session);
      if (message.action === 'delete' && session) throw new Error('Script running');
      const id = scripts.update(message);
      publishScripts();
      publish();
      send(socket, { type: 'autostart-saved', id, action: message.action });
    } catch {
      send(socket, { type: 'autostart-error' });
    }
  }

  function handleSession(socket) {
    const controller = new AbortController();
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
      if (socket.pending) finish(socket.pending);
      if (socket.session?.legacy) finish(socket.session);
      detach(socket);
      publish();
    });

    async function login(message) {
      started = true;
      if (!validLogin(message, config)) {
        setTimeout(() => socket.close(1008, 'Authentication failed'), 750);
        return;
      }
      const credentials = { username: message.username, userPassword: message.userPassword };
      socket.owner = process.platform === 'linux' ? message.username : 'windows';
      try {
        if (message.sessions === true) await authenticate(credentials, controller.signal);
        if (socket.readyState !== WebSocket.OPEN) return;
        clearTimeout(timeout);
        const size = { cols: message.cols, rows: message.rows };
        if (message.sessions !== true) return create(socket, credentials, size);
        socket.managed = true;
        send(socket, { type: 'ready', sessions: true, autostart: Boolean(scripts && socket.owner === owner) });
        publish();
        if (scripts && socket.owner === owner) publishScripts([socket]);
      } catch {
        socket.close(1008, 'Terminal login failed');
      }
    }

    socket.on('message', (data, binary) => {
      try {
        if (binary && socket.session && !socket.restoring) return socket.session.terminal.write(data);
        if (!binary) {
          const message = JSON.parse(data.toString('utf8'));
          if (!started) return void login(message);
          const size = { cols: message.cols, rows: message.rows };
          if (socket.session && message.type === 'resize' && validSize(size)) {
            return resize(socket.session, size);
          }
          if (socket.managed && !socket.pending) {
            if (message.type === 'autostart') return manageScript(socket, message);
            if (message.type === 'end' && socket.session?.id === message.id) return finish(socket.session);
            if (message.type === 'create' && validSize(size)) {
              if (process.platform === 'linux' && (typeof message.userPassword !== 'string'
                  || !message.userPassword || message.userPassword.length > 1024)) {
                return socket.close(1008, 'Terminal login failed');
              }
              const credentials = { username: socket.owner, userPassword: message.userPassword };
              return void create(socket, credentials, size, message.directory);
            }
            if (message.type === 'attach' && validSize(size)) {
              const session = sessions.get(message.id);
              if (session?.terminal && !session.legacy && session.owner === socket.owner) {
                return attach(socket, session, size);
              }
              return send(socket, { type: 'missing' });
            }
          }
        }
      } catch {
        // Invalid frames close only the affected connection.
      }
      socket.close(1008, 'Invalid message');
    });
  }

  server.once('listening', () => {
    for (const script of scripts?.list() || []) {
      if (script.enabled) create(null, null, { cols: 120, rows: 30 }, undefined, script);
    }
  });
  server.on('upgrade', (req, socket, head) => {
    const local = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(socket.remoteAddress);
    const token = /^Bearer ([^\s]+)$/.exec(req.headers.authorization || '')?.[1];
    if (req.url !== '/api/console' || req.headers.origin
        || (!socket.encrypted && !local && config.host !== '0.0.0.0')
        || !tokenMatches(token, config.apiToken) || !config.consolePassword) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      return;
    }
    if (sockets.clients.size >= 16) {
      socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      return;
    }
    sockets.handleUpgrade(req, socket, head, handleSession);
  });
  server.closeConsoles = () => {
    for (const socket of sockets.clients) socket.terminate();
    for (const session of sessions.values()) finish(session);
    sockets.close();
  };
}

module.exports = { attachConsole };
