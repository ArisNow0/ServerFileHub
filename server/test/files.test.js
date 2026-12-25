const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsPromises = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const request = require('supertest');
const { createApp } = require('../src/server');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sfh-files-'));
const token = 'stage3-test-token';
const app = createApp({
  host: '127.0.0.1',
  port: 3000,
  rootDir: fs.realpathSync(root),
  apiToken: token,
  nodeEnv: 'test'
});

after(() => fs.rmSync(root, { recursive: true, force: true }));

function auth() {
  return `Bearer ${token}`;
}

test('files routes require authorization', async () => {
  await request(app).get('/api/files/list').expect(401);
  await request(app).get('/api/files/list').set('Authorization', 'Bearer wrong').expect(401);
  await request(app).get('/api/files/list').set('Authorization', auth()).expect(200);
});

test('list returns root, sorts folders first, and handles empty directories', async () => {
  await fsPromises.mkdir(path.join(root, 'z-folder'));
  await fsPromises.mkdir(path.join(root, 'a-folder'));
  await fsPromises.writeFile(path.join(root, 'b.txt'), 'b');
  await fsPromises.writeFile(path.join(root, 'a.txt'), 'a');
  await fsPromises.mkdir(path.join(root, 'empty'));

  const response = await request(app).get('/api/files/list?path=/').set('Authorization', auth()).expect(200);
  assert.equal(response.body.path, '/');
  assert.deepEqual(response.body.items.map((item) => item.name), [
    'a-folder', 'empty', 'z-folder', 'a.txt', 'b.txt'
  ]);
  const listedFolder = response.body.items.find((item) => item.name === 'a-folder');
  assert.equal(listedFolder.type, 'directory');
  assert.equal(listedFolder.size, null);
  assert.equal(typeof listedFolder.modifiedAt, 'string');
  const listedFile = response.body.items.find((item) => item.name === 'a.txt');
  assert.equal(listedFile.type, 'file');
  assert.equal(listedFile.size, 1);
  assert.equal(typeof listedFile.modifiedAt, 'string');
  assert.equal(listedFile.extension, '.txt');

  const empty = await request(app).get('/api/files/list?path=/empty').set('Authorization', auth()).expect(200);
  assert.deepEqual(empty.body.items, []);

  await fsPromises.rm(path.join(root, 'a-folder'), { recursive: true });
  await fsPromises.rm(path.join(root, 'z-folder'), { recursive: true });
  await fsPromises.rm(path.join(root, 'empty'), { recursive: true });
  await fsPromises.rm(path.join(root, 'a.txt'));
  await fsPromises.rm(path.join(root, 'b.txt'));
});

test('list handles nested and missing directories', async () => {
  await fsPromises.mkdir(path.join(root, 'games'));
  await fsPromises.writeFile(path.join(root, 'games', 'server.jar'), 'jar');
  const nested = await request(app).get('/api/files/list?path=/games').set('Authorization', auth()).expect(200);
  assert.equal(nested.body.path, '/games');
  assert.equal(nested.body.items[0].name, 'server.jar');

  await request(app).get('/api/files/list?path=/missing').set('Authorization', auth()).expect(404);
  await fsPromises.rm(path.join(root, 'games'), { recursive: true });
});

test('list reports inaccessible directories as forbidden', async (t) => {
  if (process.platform === 'win32' || typeof process.getuid === 'function' && process.getuid() === 0) {
    t.skip('Permission behavior depends on POSIX permissions and non-root execution');
    return;
  }
  const denied = path.join(root, 'denied');
  await fsPromises.mkdir(denied);
  await fsPromises.chmod(denied, 0);
  try {
    await request(app).get('/api/files/list?path=/denied').set('Authorization', auth()).expect(403);
  } finally {
    await fsPromises.chmod(denied, 0o700);
    await fsPromises.rm(denied, { recursive: true });
  }
});

test('stat returns file and directory information', async () => {
  await fsPromises.writeFile(path.join(root, 'server.jar'), 'jar');
  await fsPromises.mkdir(path.join(root, 'games'), { recursive: true });

  const file = await request(app).get('/api/files/stat?path=/server.jar').set('Authorization', auth()).expect(200);
  assert.equal(file.body.name, 'server.jar');
  assert.equal(file.body.type, 'file');
  assert.equal(file.body.extension, '.jar');
  assert.equal(typeof file.body.modifiedAt, 'string');
  assert.equal(typeof file.body.createdAt, 'string');

  const directory = await request(app).get('/api/files/stat?path=/games').set('Authorization', auth()).expect(200);
  assert.equal(directory.body.type, 'directory');
  assert.equal(directory.body.size, null);

  await request(app).get('/api/files/stat?path=/missing').set('Authorization', auth()).expect(404);
  await fsPromises.rm(path.join(root, 'server.jar'));
  await fsPromises.rm(path.join(root, 'games'), { recursive: true });
});

test('mkdir and create enforce exclusivity', async () => {
  await fsPromises.rm(path.join(root, 'games'), { recursive: true, force: true });
  const mkdir = await request(app).post('/api/files/mkdir').set('Authorization', auth())
    .send({ path: '/games/new-server' }).expect(404);
  assert.equal(mkdir.body.error, 'NOT_FOUND');

  await fsPromises.mkdir(path.join(root, 'games'));
  await request(app).post('/api/files/mkdir').set('Authorization', auth())
    .send({ path: '/games/new-server' }).expect(201);
  await request(app).post('/api/files/mkdir').set('Authorization', auth())
    .send({ path: '/games/new-server' }).expect(409);

  await request(app).post('/api/files/create').set('Authorization', auth())
    .send({ path: '/games/config.json' }).expect(201);
  await request(app).post('/api/files/create').set('Authorization', auth())
    .send({ path: '/games/config.json' }).expect(409);

  await fsPromises.rm(path.join(root, 'games'), { recursive: true });
});

test('mkdir and create reject invalid and outside paths', async () => {
  await request(app).post('/api/files/mkdir').set('Authorization', auth())
    .send({ path: '../outside' }).expect(403);
  await request(app).post('/api/files/create').set('Authorization', auth())
    .send({ path: '' }).expect(400);
});

test('rename files and directories with validation', async () => {
  await fsPromises.writeFile(path.join(root, 'old.txt'), 'data');
  await fsPromises.mkdir(path.join(root, 'old-dir'));

  await request(app).post('/api/files/rename').set('Authorization', auth())
    .send({ path: '/old.txt', newName: 'new.txt' }).expect(200);
  await request(app).post('/api/files/rename').set('Authorization', auth())
    .send({ path: '/old-dir', newName: 'new-dir' }).expect(200);

  await request(app).post('/api/files/rename').set('Authorization', auth())
    .send({ path: '/new.txt', newName: '../bad' }).expect(400);
  await request(app).post('/api/files/rename').set('Authorization', auth())
    .send({ path: '/new.txt', newName: 'new.txt' }).expect(409);

  await fsPromises.rm(path.join(root, 'new.txt'));
  await fsPromises.rm(path.join(root, 'new-dir'), { recursive: true });
});

test('rename rejects existing destination and root', async () => {
  await fsPromises.writeFile(path.join(root, 'source'), '');
  await fsPromises.writeFile(path.join(root, 'target'), '');
  await request(app).post('/api/files/rename').set('Authorization', auth())
    .send({ path: '/source', newName: 'target' }).expect(409);
  await request(app).post('/api/files/rename').set('Authorization', auth())
    .send({ path: '/', newName: 'root-new-name' }).expect(403);
  await fsPromises.rm(path.join(root, 'source'));
  await fsPromises.rm(path.join(root, 'target'));
});

test('delete files and empty directories', async () => {
  await fsPromises.writeFile(path.join(root, 'delete.txt'), '');
  await fsPromises.mkdir(path.join(root, 'delete-dir'));
  await request(app).delete('/api/files/delete').set('Authorization', auth())
    .send({ path: '/delete.txt' }).expect(200);
  await request(app).delete('/api/files/delete').set('Authorization', auth())
    .send({ path: '/delete-dir' }).expect(200);
  await request(app).delete('/api/files/delete').set('Authorization', auth())
    .send({ path: '/missing' }).expect(404);
});

test('delete protects non-empty directories and root', async () => {
  await fsPromises.mkdir(path.join(root, 'full'));
  await fsPromises.writeFile(path.join(root, 'full', 'child'), '');
  await request(app).delete('/api/files/delete').set('Authorization', auth())
    .send({ path: '/full', recursive: false }).expect(409);
  await request(app).delete('/api/files/delete').set('Authorization', auth())
    .send({ path: '/full', recursive: true }).expect(200);
  await request(app).delete('/api/files/delete').set('Authorization', auth())
    .send({ path: '/', recursive: true }).expect(403);
});

test('delete rejects an invalid recursive value and outside paths', async () => {
  await request(app).delete('/api/files/delete').set('Authorization', auth())
    .send({ path: '/test', recursive: 'yes' }).expect(400);
  await request(app).delete('/api/files/delete').set('Authorization', auth())
    .send({ path: '../outside', recursive: true }).expect(403);
});

test('symlinks are not followed and are handled by lstat', async (t) => {
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'sfh-files-outside-'));
  const link = path.join(root, 'outside-link');
  try {
    try {
      fs.symlinkSync(outside, link, 'dir');
    } catch (error) {
      if (error.code === 'EPERM') {
        t.skip('Creating symbolic links requires OS permissions');
        return;
      }
      throw error;
    }
    await request(app).get('/api/files/stat?path=/outside-link').set('Authorization', auth()).expect(403);
    await request(app).delete('/api/files/delete').set('Authorization', auth())
      .send({ path: '/outside-link', recursive: true }).expect(403);
  } finally {
    fs.rmSync(outside, { recursive: true, force: true });
  }
});
