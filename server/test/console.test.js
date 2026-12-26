const { test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const http = require('node:http');
const fs = require('node:fs/promises');
const WebSocket = require('ws');
const { Client, Server, utils } = require('ssh2');
const { attachConsole } = require('../src/services/console');
const { linuxTerminal, openTerminal } = require('../src/services/terminal');

test('Windows console resolves commands without extensions and keeps service secrets out of its environment', {
  skip: process.platform !== 'win32'
}, async t => {
  const pty = require('node-pty');
  const previous = process.env.PATHEXT;
  t.after(() => {
    if (previous === undefined) delete process.env.PATHEXT;
    else process.env.PATHEXT = previous;
  });
  let env;
  t.mock.method(pty, 'spawn', (_, __, options) => {
    env = options.env;
    return { onData() {}, onExit() {} };
  });
  const start = () => openTerminal('.', {}, { cols: 80, rows: 24 }, () => {}, () => {});
  process.env.PATHEXT = '.EXE;.CMD;.CUSTOM';
  await start();
  assert.equal(env.PATHEXT, process.env.PATHEXT);
  assert.equal(env.API_TOKEN, undefined);
  assert.equal(env.CONSOLE_PASSWORD, undefined);
  delete process.env.PATHEXT;
  await start();
  assert.ok(env.PATHEXT.split(';').includes('.EXE'));
});

async function fixture(t) {
  const server = http.createServer();
  const opened = [];
  const config = { apiToken: 'api-test', consolePassword: 'console-test-password', rootDir: '.' };
  attachConsole(server, config, async (_, credentials, size, output) => {
    const session = {
      credentials, size, closed: false,
      write: data => output(data),
      resize: next => { session.size = next; },
      close: () => { session.closed = true; }
    };
    opened.push(session);
    return session;
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeConsoles();
    server.close();
  });
  const login = { type: 'login', password: config.consolePassword, username: 'user',
    userPassword: 'test-password', cols: 80, rows: 24 };
  async function connect(token = config.apiToken) {
    const socket = new WebSocket('ws://127.0.0.1:' + server.address().port + '/api/console', {
      headers: { Authorization: 'Bearer ' + token }
    });
    await once(socket, 'open');
    return socket;
  }
  return { login, opened, connect };
}

test('console rejects unauthenticated clients and input before login', async t => {
  const { connect, opened, login } = await fixture(t);
  await assert.rejects(connect('wrong'), /403/);
  const early = await connect();
  early.send(Buffer.from('input'));
  assert.equal((await once(early, 'close'))[0], 1008);
  const wrong = await connect();
  wrong.send(JSON.stringify({ ...login, password: 'wrong' }));
  assert.equal((await once(wrong, 'close'))[0], 1008);
  const invalid = await connect();
  invalid.send('null');
  assert.equal((await once(invalid, 'close'))[0], 1008);
  assert.equal(opened.length, 0);
});

test('two windows have independent terminal input, resizing and cleanup', async t => {
  const { connect, opened, login } = await fixture(t);
  const first = await connect();
  const second = await connect();
  for (const socket of [first, second]) {
    socket.send(JSON.stringify(login));
    assert.deepEqual(JSON.parse((await once(socket, 'message'))[0]), { type: 'ready' });
  }
  first.send(JSON.stringify({ type: 'resize', cols: 120, rows: 36 }));
  first.send(Buffer.from('first'));
  assert.equal((await once(first, 'message'))[0].toString(), 'first');
  assert.equal(opened[0].size.cols, 120);
  assert.equal(opened[1].size.cols, 80);
  first.close();
  await once(first, 'close');
  second.send(Buffer.from('second'));
  assert.equal((await once(second, 'message'))[0].toString(), 'second');
  assert.equal(opened[0].closed, true);
  assert.equal(opened[1].closed, false);
  second.close();
  await once(second, 'close');
});

test('Linux terminal verifies the local SSH host and user password and requests a PTY', async t => {
  const key = utils.generateKeyPairSync('ed25519');
  const server = new Server({ hostKeys: [key.private] }, client => {
    client.on('error', () => {});
    client.on('authentication', ctx => {
      if (ctx.method === 'password' && ctx.username === 'user' && ctx.password === 'test-password') ctx.accept();
      else ctx.reject(['password']);
    });
    client.on('ready', () => client.on('session', accept => {
      const session = accept();
      session.on('pty', (accept, reject, info) => {
        if (info.cols === 80 && info.rows === 24) accept();
        else reject();
      });
      session.on('shell', accept => {
        const stream = accept();
        stream.on('data', data => stream.write(data));
      });
    }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const connect = Client.prototype.connect;
  t.mock.method(Client.prototype, 'connect', function (config) {
    assert.equal(config.host, '127.0.0.1');
    return connect.call(this, { ...config, port: server.address().port });
  });
  let hostKey = key.public;
  t.mock.method(fs, 'readFile', async () => hostKey);
  const controller = new AbortController();
  t.after(() => controller.abort());
  const credentials = { username: 'user', userPassword: 'test-password' };
  const size = { cols: 80, rows: 24 };
  const output = Promise.withResolvers();
  const open = user => linuxTerminal(user, size, output.resolve, () => {}, controller.signal);
  const terminal = await open(credentials);
  terminal.write(Buffer.from('test'));
  assert.equal((await output.promise).toString(), 'test');
  terminal.close();
  await assert.rejects(open({ ...credentials, userPassword: 'wrong' }));
  hostKey = utils.generateKeyPairSync('ed25519').public;
  await assert.rejects(open(credentials));
});
