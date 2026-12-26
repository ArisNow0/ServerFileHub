const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const request = require('supertest');
const { loadConfig, ConfigError } = require('../src/config');
const { createApp } = require('../src/server');

async function fixture(t) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'sfh-locations-'));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const data = path.join(base, 'data');
  const backup = path.join(base, 'backup');
  await fs.mkdir(data);
  await fs.mkdir(backup);
  const envFile = path.join(data, '.env');
  await fs.writeFile(envFile, 'API_TOKEN=test');
  const env = { ROOT_DIRS: JSON.stringify({ Data: data, Backup: backup }), API_TOKEN: 'test' };
  const config = loadConfig({ env, envFile });
  const api = request(createApp(config));
  const auth = { Authorization: 'Bearer test', 'X-SFH-Client': randomUUID() };
  return { data, backup, api, auth, config, envFile };
}

test('named locations expose a virtual root and protect each physical root and server settings', async t => {
  const { data, api, auth, envFile } = await fixture(t);
  const list = value => api.get('/api/files/list').set(auth).query({ path: value });
  await api.get('/api/files/list').expect(401);
  const result = await list('/').expect(200);
  assert.deepEqual(result.body.items.map(item => item.name), ['Data', 'Backup']);
  assert.deepEqual((await list('/Data').expect(200)).body, { path: '/Data', items: [] });
  await list('/Unknown').expect(404);
  await list('/Data/../Backup').expect(403);
  await list('/Data/C:/Windows').expect(400);
  await api.get('/api/files/read').set(auth).query({ path: '/Data/.env' }).expect(403);
  await api.get('/api/files/download').set(auth).query({ path: '/Data/.env' }).expect(403);
  await api.post('/api/files/create').set(auth).send({ path: '/new.txt' }).expect(404);
  await api.delete('/api/files/delete').set(auth).send({ path: '/Backup', recursive: true }).expect(403);
  await api.post('/api/files/rename').set(auth).send({ path: '/Data', newName: 'renamed' }).expect(403);
  assert.equal(await fs.readFile(envFile, 'utf8'), 'API_TOKEN=test');
  for (const names of [{ A: data, B: data }, { A: 'relative' }, { '..': data }, {}]) {
    assert.throws(() => loadConfig({ env: { API_TOKEN: 'test', ROOT_DIRS: JSON.stringify(names) }, envFile }), ConfigError);
  }
});

test('operations and paginated search retain the correct location prefix', async t => {
  const { data, backup, api, auth } = await fixture(t);
  const post = (endpoint, body) => api.post('/api/files/' + endpoint).set(auth).send(body);
  await post('mkdir', { path: '/Data/Docs' }).expect(201, { path: '/Data/Docs' });
  await fs.writeFile(path.join(data, 'Docs', 'test.txt'), 'original');
  const read = await api.get('/api/files/read').query({ path: '/Data/Docs/test.txt' }).set(auth).expect(200);
  assert.equal(read.body.path, '/Data/Docs/test.txt');
  await api.put('/api/files/write').query({ path: read.body.path }).set(auth).set('If-Match', read.body.version)
    .type('text/plain').send('edited').expect(200);
  await post('copy', { source: '/Data/Docs', destination: '/Backup/Docs' }).expect(201);
  assert.equal(await fs.readFile(path.join(backup, 'Docs', 'test.txt'), 'utf8'), 'edited');
  await post('move', { source: '/Backup/Docs/test.txt', destination: '/Data/moved.txt' }).expect(200);
  await post('move', { source: '/Data/moved.txt', destination: '/Backup/Docs/test.txt' }).expect(200);
  await api.get('/api/files/download').set(auth).query({ path: '/Backup/Docs/test.txt' }).expect(200, 'edited');
  const search = query => api.get('/api/files/search').query(query).set(auth).expect(200);
  const first = (await search({ q: 'test.txt', limit: 1 })).body;
  const second = (await search({ cursor: first.cursor })).body;
  assert.equal(first.items[0].path, '/Data/Docs/test.txt');
  assert.equal(second.items[0].path, '/Backup/Docs/test.txt');
  assert.equal((await search({ path: '/Backup', q: 'test.txt' })).body.count, 1);
});

test('uploads use the target location even after a server restart', async t => {
  const { data, backup, api, auth, config } = await fixture(t);
  await api.post('/api/files/upload').query({ path: '/Backup' }).set(auth)
    .attach('file', Buffer.from('hello'), 'one.txt').expect(201, { path: '/Backup/one.txt', size: 5 });
  const endpoint = '/api/files/upload/session';
  const { body } = await api.post(endpoint).set(auth).send({ path: '/Backup/two.txt', size: 5 }).expect(201);
  const next = request(createApp(config));
  const url = endpoint + '/' + body.id;
  const checksum = createHash('sha256').update('hello').digest('hex');
  await next.put(url + '/chunk').set(auth).set('X-Offset', '0').set('X-Chunk-SHA256', checksum)
    .type('application/octet-stream').send('hello').expect(200);
  assert.equal((await next.get(url).set(auth).expect(200)).body.path, '/Backup/two.txt');
  await next.post(url + '/complete').set(auth).expect(200);
  assert.equal(await fs.readFile(path.join(backup, 'two.txt'), 'utf8'), 'hello');
  assert.deepEqual(await fs.readdir(data), ['.env']);
});
