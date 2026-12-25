const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const request = require('supertest');
const { createApp } = require('../src/server');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sfh-transfer-'));
const token = 'stage4-test-token';
const app = createApp({
  host: '127.0.0.1',
  port: 3000,
  rootDir: fs.realpathSync(root),
  apiToken: token,
  maxUploadSize: 1024 * 1024,
  nodeEnv: 'test'
});
after(() => fs.rmSync(root, { recursive: true, force: true }));

const authorization = { Authorization: `Bearer ${token}` };

test('transfer routes require bearer authorization', async () => {
  await request(app).post('/api/files/copy').send({ source: '/x', destination: '/y' }).expect(401);
  await request(app).post('/api/files/move').set('Authorization', 'Bearer wrong')
    .send({ source: '/x', destination: '/y' }).expect(401);
  await request(app).get('/api/files/download?path=/missing').set('Authorization', `Bearer ${token}`).expect(404);
});

test('upload and download a small file with safe headers', async () => {
  await fsp.mkdir(path.join(root, 'games'));
  await request(app).post('/api/files/upload?path=/games').set(authorization)
    .attach('file', Buffer.from('hello transfer'), 'hello.txt').expect(201);

  const downloaded = await request(app).get('/api/files/download?path=/games/hello.txt')
    .set(authorization).expect(200);
  assert.equal(downloaded.text, 'hello transfer');
  assert.match(downloaded.headers['content-type'], /^text\/plain/);
  assert.match(downloaded.headers['content-disposition'], /hello\.txt/);

  await request(app).post('/api/files/upload?path=/games').set(authorization)
    .attach('file', Buffer.from('overwrite'), 'hello.txt').expect(409);

  await fsp.rm(path.join(root, 'games'), { recursive: true });
});

test('upload supports a large stream and rejects size limit', async () => {
  await fsp.mkdir(path.join(root, 'uploads'));
  await request(app).post('/api/files/upload?path=/uploads').set(authorization)
    .attach('file', Buffer.alloc(512 * 1024, 1), 'large.bin').expect(201);
  await request(app).post('/api/files/upload?path=/uploads').set(authorization)
    .attach('file', Buffer.alloc(1024 * 1024 + 1024, 2), 'too-large.bin').expect(413);

  assert.equal(fs.existsSync(path.join(root, '.server-file-hub-upload-')), false);
  const leftovers = fs.readdirSync(root).filter((name) => name.startsWith('.server-file-hub-upload-'));
  assert.deepEqual(leftovers, []);
  await fsp.rm(path.join(root, 'uploads'), { recursive: true });
});

test('upload rejects missing directory and unsafe filename', async () => {
  await request(app).post('/api/files/upload?path=/missing').set(authorization)
    .attach('file', Buffer.from('x'), 'x.txt').expect(404);
  await fsp.mkdir(path.join(root, 'uploads'), { recursive: true });
  const boundary = 'sfhunsafe';
  const unsafeBody = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="../bad.txt"\r\nContent-Type: text/plain\r\n\r\nx\r\n--${boundary}--\r\n`
  );
  await request(app).post('/api/files/upload?path=/uploads').set(authorization)
    .set('Content-Type', `multipart/form-data; boundary=${boundary}`)
    .send(unsafeBody).expect(400);
  await fsp.rm(path.join(root, 'uploads'), { recursive: true });
});

test('download rejects missing files, directories and symlinks', async (t) => {
  await fsp.mkdir(path.join(root, 'download'));
  await fsp.writeFile(path.join(root, 'download', 'empty.txt'), '');
  await fsp.writeFile(path.join(root, 'download', 'file.txt'), 'data');

  const empty = await request(app).get('/api/files/download?path=/download/empty.txt')
    .set(authorization).expect(200);
  assert.equal(empty.text, '');

  await request(app).get('/api/files/download?path=/missing.txt').set(authorization).expect(404);
  await request(app).get('/api/files/download?path=/download').set(authorization).expect(400);

  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'sfh-transfer-outside-'));
  try {
    try {
      fs.symlinkSync(outside, path.join(root, 'download-link'), 'dir');
    } catch (error) {
      if (error.code === 'EPERM') {
        t.skip('Creating symbolic links requires OS permissions');
        return;
      }
      throw error;
    }
    await request(app).get('/api/files/download?path=/download-link').set(authorization).expect(403);
  } finally {
    fs.rmSync(outside, { recursive: true, force: true });
  }
  await fsp.rm(path.join(root, 'download'), { recursive: true });
  await fsp.rm(path.join(root, 'download-link'), { recursive: true, force: true });
});

test('copy file and directory without overwriting', async () => {
  await fsp.mkdir(path.join(root, 'source', 'nested'), { recursive: true });
  await fsp.writeFile(path.join(root, 'source', 'nested', 'a.txt'), 'abc');
  await fsp.mkdir(path.join(root, 'backup'), { recursive: true });

  await request(app).post('/api/files/copy').set(authorization)
    .send({ source: '/source/nested/a.txt', destination: '/backup/a.txt' }).expect(201);
  assert.equal(await fsp.readFile(path.join(root, 'backup', 'a.txt'), 'utf8'), 'abc');
  await request(app).post('/api/files/copy').set(authorization)
    .send({ source: '/source/nested/a.txt', destination: '/backup/a.txt' }).expect(409);

  await request(app).post('/api/files/copy').set(authorization)
    .send({ source: '/source', destination: '/backup/source' }).expect(201);
  assert.equal(await fsp.readFile(path.join(root, 'backup', 'source', 'nested', 'a.txt'), 'utf8'), 'abc');

  await fsp.rm(path.join(root, 'source'), { recursive: true });
  await fsp.rm(path.join(root, 'backup'), { recursive: true });
});

test('copy rejects root, inside-self and symlinks', async (t) => {
  await fsp.mkdir(path.join(root, 'copy-dir'));
  await request(app).post('/api/files/copy').set(authorization)
    .send({ source: '/', destination: '/copy-dir/root' }).expect(403);
  await request(app).post('/api/files/copy').set(authorization)
    .send({ source: '/copy-dir', destination: '/copy-dir/nested' }).expect(409);

  try {
    fs.symlinkSync(path.join(root, 'copy-dir'), path.join(root, 'copy-link'), 'dir');
  } catch (error) {
    if (error.code === 'EPERM') {
      t.skip('Creating symbolic links requires OS permissions');
      return;
    }
    throw error;
  }
  await request(app).post('/api/files/copy').set(authorization)
    .send({ source: '/copy-link', destination: '/copy-link-copy' }).expect(403);
  await fsp.rm(path.join(root, 'copy-dir'), { recursive: true });
  await fsp.rm(path.join(root, 'copy-link'), { recursive: true, force: true });
});

test('move file and directory and reject overwrite', async () => {
  await fsp.mkdir(path.join(root, 'move-source', 'nested'), { recursive: true });
  await fsp.writeFile(path.join(root, 'move-source', 'nested', 'a.txt'), 'move');
  await fsp.mkdir(path.join(root, 'move-backup'));

  await request(app).post('/api/files/move').set(authorization)
    .send({ source: '/move-source/nested/a.txt', destination: '/move-backup/a.txt' }).expect(200);
  await request(app).post('/api/files/move').set(authorization)
    .send({ source: '/move-source/nested/a.txt', destination: '/move-backup/a2.txt' }).expect(404);
  await request(app).post('/api/files/move').set(authorization)
    .send({ source: '/move-source/nested/a.txt', destination: '/move-backup/a.txt' }).expect(404);

  await request(app).post('/api/files/move').set(authorization)
    .send({ source: '/move-source', destination: '/move-backup/source' }).expect(200);
  assert.equal(await fsp.readFile(path.join(root, 'move-backup', 'a.txt'), 'utf8'), 'move');
  await fsp.rm(path.join(root, 'move-backup'), { recursive: true });
});

test('move rejects root, overwrite and directory inside itself', async () => {
  await fsp.mkdir(path.join(root, 'move-dir'));
  await fsp.writeFile(path.join(root, 'move-dir', 'source'), 'x');
  await fsp.writeFile(path.join(root, 'target'), 'y');
  await request(app).post('/api/files/move').set(authorization)
    .send({ source: '/', destination: '/new-root' }).expect(403);
  await request(app).post('/api/files/move').set(authorization)
    .send({ source: '/move-dir/source', destination: '/target' }).expect(409);
  await request(app).post('/api/files/move').set(authorization)
    .send({ source: '/move-dir', destination: '/move-dir/nested' }).expect(409);
  await fsp.rm(path.join(root, 'move-dir'), { recursive: true });
  await fsp.rm(path.join(root, 'target'));
});
