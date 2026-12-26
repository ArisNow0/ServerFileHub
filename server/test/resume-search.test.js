const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { randomUUID, createHash } = require('node:crypto');
const request = require('supertest');
const { createApp } = require('../src/server');
const { createUploadSessions, TTL } = require('../src/services/uploadSessions');
const { PRIVATE_FOLDER } = require('../src/lib/fsGuard');

async function setup(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sfh-resume-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const app = createApp({ rootDir: root, maxUploadSize: 1024, apiToken: 'test' });
  const auth = { Authorization: 'Bearer test', 'X-SFH-Client': randomUUID() };
  return { root, api: request(app), auth };
}

test('session ownership, bounds, checksum, duplicate offsets, private staging and finalization', async t => {
  const { root, api, auth } = await setup(t);
  const endpoint = '/api/files/upload/session';
  const data = Buffer.from('abc');
  const checksum = createHash('sha256').update(data).digest('hex');
  const create = (remote, size = 3) => api.post(endpoint).set(auth).send({ path: remote, size });
  await api.post(endpoint).send({ path: '/x', size: 3 }).expect(401);
  await create('/../bad').expect(400);
  await create('/x', 1025).expect(413);
  await create('/').expect(400);
  const session = (await create('/file.bin').expect(201)).body;
  const url = endpoint + '/' + session.id;
  await api.get(url).set({ ...auth, 'X-SFH-Client': randomUUID() }).expect(403);
  await api.get(endpoint + '/bad').set(auth).expect(400);
  await api.get('/api/files/list').set(auth).expect(200, { path: '/', items: [] });
  await api.get('/api/files/download').query({ path: '/' + PRIVATE_FOLDER + '/' + session.id + '.part' })
    .set(auth).expect(403);
  const send = digest => api.put(url + '/chunk').set(auth).set('X-Offset', '0')
    .set('X-Chunk-SHA256', digest).type('application/octet-stream').send(data);
  await send('0'.repeat(64)).expect(400);
  assert.equal((await api.get(url).set(auth)).body.offset, 0);
  await send(checksum).expect(200);
  await send(checksum).expect(409);
  await api.post(url + '/complete').set(auth).expect(200);
  assert.deepEqual(await fs.readFile(path.join(root, 'file.bin')), data);
  await api.post(url + '/complete').set(auth).expect(404);
  await create('/file.bin').expect(409);
  const other = (await create('/other').expect(201)).body.id;
  await api.delete(endpoint + '/' + other).set(auth).expect(204);
  assert.deepEqual(await fs.readdir(path.join(root, PRIVATE_FOLDER)), []);
});

test('expired upload sessions cannot be continued and are deleted', async t => {
  const { root, auth } = await setup(t);
  let now = Date.now();
  const service = createUploadSessions(root, 100, () => now);
  t.after(service.stop);
  const req = { get: key => key === 'authorization' ? auth.Authorization : auth['X-SFH-Client'],
    body: { path: '/old', size: 3 } };
  const { id } = await service.create(req);
  now += TTL;
  await assert.rejects(service.access({ ...req, body: undefined, params: { id } }, 'status'), error => error.status === 410);
  assert.deepEqual(await fs.readdir(path.join(root, PRIVATE_FOLDER)), []);
});

test('reject damaged staging, changed overwrite targets and late name conflicts', async t => {
  const { root, api, auth } = await setup(t);
  const endpoint = '/api/files/upload/session';
  const destination = path.join(root, 'existing');
  const start = async (name, overwrite = false) => {
    const { body } = await api.post(endpoint).set(auth).send({ path: '/' + name, size: 3, overwrite }).expect(201);
    const url = endpoint + '/' + body.id;
    const digest = createHash('sha256').update('abc').digest('hex');
    await api.put(url + '/chunk').set(auth).set('X-Offset', '0').set('X-Chunk-SHA256', digest)
      .type('application/octet-stream').send('abc').expect(200);
    return { url, part: path.join(root, PRIVATE_FOLDER, body.id + '.part') };
  };
  const damaged = await start('damaged');
  await fs.writeFile(damaged.part, 'xyz');
  await api.post(damaged.url + '/complete').set(auth).expect(409);
  await fs.unlink(damaged.part);
  await api.get(damaged.url).set(auth).expect(404);
  await api.delete(damaged.url).set(auth).expect(204);
  const newFile = await start('existing');
  await fs.writeFile(destination, 'original');
  await api.post(newFile.url + '/complete').set(auth).expect(409);
  const replacement = await start('existing', true);
  await fs.writeFile(destination, 'new version');
  await api.post(replacement.url + '/complete').set(auth).expect(409);
  assert.equal(await fs.readFile(destination, 'utf8'), 'new version');
});

test('download ranges use the original version and reject changed files and invalid offsets', async t => {
  const { root, api, auth } = await setup(t);
  const file = path.join(root, 'file.txt');
  await fs.writeFile(file, 'abcdef');
  const download = () => api.get('/api/files/download?path=/file.txt').set(auth);
  const initial = await download().expect(200);
  assert.equal(initial.headers['accept-ranges'], 'bytes');
  const result = await download().set('Range', 'bytes=2-4').set('If-Match', initial.headers.etag).expect(206);
  assert.equal(result.headers['content-range'], 'bytes 2-4/6');
  assert.equal(result.text, 'cde');
  await download().set('Range', 'bytes=99-').expect(416);
  await fs.writeFile(file, 'uvwxyz');
  await download().set('Range', 'bytes=2-').set('If-Match', initial.headers.etag).expect(412);
});

test('search filters and paginates without exposing private files or other clients’ cursors', async t => {
  const { root, api, auth } = await setup(t);
  await fs.mkdir(path.join(root, 'Backup'));
  await fs.mkdir(path.join(root, PRIVATE_FOLDER));
  await fs.writeFile(path.join(root, PRIVATE_FOLDER, 'secret.json'), 'secret');
  for (const name of ['Doc.JSON', 'document.json', 'other.txt']) {
    await fs.writeFile(path.join(root, 'Backup', name), 'data');
  }
  const search = query => api.get('/api/files/search').query(query).set(auth);
  await api.get('/api/files/search').expect(401);
  await search({ path: '/../outside' }).expect(400);
  await search({ path: '/missing' }).expect(404);
  await search({ limit: 101 }).expect(400);
  await search({ depth: 33 }).expect(400);
  assert.equal((await search({ depth: 0, type: 'file' })).body.count, 0);
  assert.equal((await search({ before: 1 })).body.count, 0);
  assert.equal((await search({ after: 1, type: 'file' })).body.count, 3);
  assert.equal((await search({ q: 'BACK', type: 'directory' })).body.items[0].path, '/Backup');
  const result = await search({ q: 'doc', extension: '.json', type: 'file', limit: 1, minSize: 4, maxSize: 4 });
  assert.equal(result.body.items.length, 1);
  const cursor = result.body.cursor;
  await search({ cursor }).set('X-SFH-Client', randomUUID()).expect(410);
  const next = await search({ cursor }).expect(200);
  assert.equal(next.body.count, 2);
  assert.notEqual(next.body.items[0].path, result.body.items[0].path);
  await api.delete('/api/files/search/' + cursor).set(auth).expect(204);
  await search({ cursor }).expect(410);
  assert.equal((await search({ extension: 'json' })).body.count, 2);
  assert.equal((await search({ type: 'file', path: '/Backup', maxSize: 1 })).body.count, 0);
});

test('search skips links, rejects linked scopes and handles denied directories', async t => {
  const { root, api, auth } = await setup(t);
  const folder = path.join(root, 'folder');
  await fs.mkdir(folder);
  await fs.writeFile(path.join(folder, 'secret'), 'data');
  await fs.symlink(folder, path.join(root, 'alias'), 'junction');
  const search = scope => api.get('/api/files/search').query({ path: scope, q: 'secret' }).set(auth);
  await search('/alias').expect(403);
  await api.post('/api/files/upload/session').set(auth).send({ path: '/alias/new', size: 0 }).expect(403);
  const result = await search('/').expect(200);
  assert.deepEqual(result.body.items.map(item => item.path), ['/folder/secret']);
  const opendir = fs.opendir;
  t.mock.method(fs, 'opendir', async target => {
    if (target === folder) throw Object.assign(new Error(), { code: 'EACCES' });
    return opendir(target);
  });
  await search('/folder').expect(403);
  const denied = await search('/').expect(200);
  assert.equal(denied.body.skipped, 1);
  assert.equal(denied.body.count, 0);
});
