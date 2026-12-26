const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { createHash } = require('node:crypto');
const { defaults } = require('../src/main/transferSettings');
const { createApp } = require('../../server/src/server');
const { createTransferManager } = require('../src/main/transferManager');
const { createTransferJournal } = require('../src/main/transferJournal');
const { searchServer, fileVersion } = require('../src/main/serverClient');
const { newResume } = require('../src/main/resumeClient');

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sfh-resume-client-'));
  const remote = path.join(root, 'server');
  const local = path.join(root, 'client');
  await fs.mkdir(remote);
  await fs.mkdir(local);
  const token = 'private-test-token';
  const server = createApp({ rootDir: remote, apiToken: token, maxUploadSize: 10 * 1024 * 1024 })
    .listen(0, '127.0.0.1');
  await once(server, 'listening');
  const connection = { url: 'http://127.0.0.1:' + server.address().port, token, resumable: true };
  const store = () => createTransferJournal(local, {
    isEncryptionAvailable: () => true, encryptString: data => Buffer.from(data), decryptString: data => data.toString()
  });
  const managers = [];
  const manager = async (settings = {}) => {
    const instance = createTransferManager({
      getSettings: () => ({ ...defaults, ...settings }),
      journal: await store(), getConnection: () => connection,
      getDownloadsPath: () => local, getMainWindow: () => ({}),
      dialog: { showSaveDialog: async (_, options) => ({ filePath: options.defaultPath }) },
      logger: { error() {} }
    });
    managers.push(instance);
    return instance;
  };
  t.after(async () => {
    for (const instance of managers) await instance.stop();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await fs.rm(root, { recursive: true, force: true });
  });
  return { local, remote, connection, store, manager };
}

async function waitFor(manager, status) {
  for (let i = 0; i < 300; i++) {
    const record = manager.getSnapshot()[0];
    if (record?.status === status) return record;
    if (record?.status === 'failed') assert.fail(record.error);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.fail(JSON.stringify(manager.getSnapshot()));
}

test('upload resumes at the confirmed offset after restart without saving the token', async t => {
  const { local, remote, manager, connection, store } = await fixture(t);
  const file = path.join(local, 'archive.zip');
  const size = 4194304 + 123;
  await fs.writeFile(file, Buffer.alloc(size, 42));
  const original = globalThis.fetch;
  const offsets = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.endsWith('/chunk')) {
      offsets.push(Number(options.headers['X-Offset']));
      if (offsets.length === 2) throw new Error('Network interrupted');
    }
    return original(url, options);
  });
  const first = await manager();
  await first.uploadFiles([file], '/', connection);
  const interrupted = await waitFor(first, 'interrupted');
  assert.equal(interrupted.transferredBytes, 4194304);
  assert.doesNotMatch(JSON.stringify((await store()).entries), /private-test-token/);
  await first.stop();
  const next = await manager();
  assert.equal(next.getSnapshot()[0].canResume, true);
  assert.equal(next.resume(interrupted.id), true);
  assert.equal(next.resume(interrupted.id), false);
  await waitFor(next, 'completed');
  assert.deepEqual(offsets, [0, 4194304, 4194304]);
  assert.deepEqual(await fs.readFile(path.join(remote, 'archive.zip')), await fs.readFile(file));
  assert.equal((await store()).entries.length, 0);
});

test('download retains partial bytes on interruption and verifies Range and version after restart', async t => {
  const { local, remote, manager, store, connection } = await fixture(t);
  const bytes = Buffer.alloc(256 * 1024, 33);
  await fs.writeFile(path.join(remote, 'file.bin'), bytes);
  const original = globalThis.fetch;
  let range;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const response = await original(url, options);
    if (!url.includes('/download?')) return response;
    if (options.headers.Range) {
      range = options.headers.Range;
      return response;
    }
    const reader = response.body.getReader();
    const chunk = await reader.read();
    await reader.cancel();
    return new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(chunk.value);
        setTimeout(() => controller.error(new Error('Network interrupted')), 50);
      }
    }), { headers: response.headers });
  });
  const first = await manager();
  await first.startDownloads(['/file.bin'], connection);
  const interrupted = await waitFor(first, 'interrupted');
  assert.ok(interrupted.transferredBytes > 0);
  await first.stop();
  const next = await manager();
  assert.equal(next.resume(interrupted.id), true);
  await waitFor(next, 'completed');
  assert.equal(range, 'bytes=' + interrupted.transferredBytes + '-');
  assert.deepEqual(await fs.readFile(path.join(local, 'file.bin')), bytes);
  assert.equal((await store()).entries.length, 0);
});

test('search API preserves only validated server paths and metadata', async t => {
  const { remote, connection } = await fixture(t);
  await fs.mkdir(path.join(remote, 'documents'));
  await fs.writeFile(path.join(remote, 'documents', 'report.PDF'), 'report');
  const result = await searchServer({ baseUrl: connection.url, token: connection.token, query: { q: 'REPORT' } });
  assert.equal(result.items[0].path, '/documents/report.PDF');
  assert.equal(result.items[0].type, 'file');
  assert.doesNotMatch(JSON.stringify(result), /private-test-token/);
});

test('an upload with a replaced source is rejected and its session is cleared', async t => {
  const { local, remote, manager, connection, store } = await fixture(t);
  const file = path.join(local, 'original');
  await fs.writeFile(file, 'data');
  const original = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', (url, options) => {
    if (url.endsWith('/chunk')) throw new Error('Disconnected');
    return original(url, options);
  });
  const first = await manager();
  await first.uploadFiles([file], '/', connection);
  const { id } = await waitFor(first, 'interrupted');
  await first.stop();
  await fs.unlink(file);
  await fs.writeFile(file, 'edit');
  const next = await manager();
  assert.equal(next.resume(id), true);
  const failed = await waitFor(next, 'failed');
  assert.equal(failed.canRetry, false);
  assert.match(failed.error, /changed/);
  assert.equal((await store()).entries.length, 0);
  assert.deepEqual(await fs.readdir(path.join(remote, '.server-file-hub-sessions')), []);
});

for (const fault of ['missing', 'corrupt', 'remote changed', 'cancelled', 'crash']) {
  test('download recovery handles ' + fault + ' partial data safely', async t => {
    const { local, remote, manager, connection, store } = await fixture(t);
    const file = path.join(remote, 'source');
    await fs.writeFile(file, 'abcdef');
    const response = await fetch(connection.url + '/api/files/download?path=/source', {
      method: 'HEAD', headers: { Authorization: 'Bearer ' + connection.token }
    });
    const entry = newResume(connection, 'download', path.join(local, 'source'), '/source', 6);
    entry.partial = path.join(local, '.' + entry.id + '.partial');
    await fs.writeFile(entry.partial, 'abc');
    entry.offset = 3;
    entry.etag = response.headers.get('etag');
    entry.partVersion = fileVersion(await fs.stat(entry.partial, { bigint: true }));
    entry.prefixHash = createHash('sha256').update('abc').digest('hex');
    await (await store()).save(entry);
    if (fault === 'missing') await fs.unlink(entry.partial);
    if (fault === 'corrupt') await fs.writeFile(entry.partial, 'xyz');
    if (fault === 'remote changed') await fs.writeFile(file, 'xyzabc');
    if (fault === 'crash') await fs.appendFile(entry.partial, 'unconfirmed');
    const next = await manager();
    if (fault === 'crash') {
      assert.equal(next.resume(entry.id), true);
      await waitFor(next, 'completed');
      assert.equal(await fs.readFile(entry.localPath, 'utf8'), 'abcdef');
      assert.equal((await store()).entries.length, 0);
      return;
    }
    if (fault === 'cancelled') {
      await next.cancel(entry.id);
      await waitFor(next, 'cancelled');
    } else {
      assert.equal(next.resume(entry.id), true);
      const failed = await waitFor(next, 'failed');
      assert.equal(failed.canRetry, false);
    }
    await assert.rejects(fs.stat(entry.localPath), { code: 'ENOENT' });
    await assert.rejects(fs.stat(entry.partial), { code: 'ENOENT' });
    assert.equal((await store()).entries.length, 0);
  });
}

test('automatic retry reconciles an acknowledged block after a lost response, but never retries a 403', async t => {
  const { local, remote, manager, connection } = await fixture(t);
  const file = path.join(local, 'lost-response');
  await fs.writeFile(file, 'data');
  const original = globalThis.fetch;
  let sent = 0;
  let denied = 0;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.endsWith('/chunk')) {
      sent++;
      const response = await original(url, options);
      assert.equal(response.status, 200);
      await response.body.cancel();
      throw new Error('Connection dropped after server commit');
    }
    if (url.endsWith('/upload/session') && sent) {
      denied++;
      return Response.json({ error: 'FORBIDDEN' }, { status: 403 });
    }
    return original(url, options);
  });
  const first = await manager({ retries: 1, retryDelay: 1 });
  await first.uploadFiles([file], '/', connection);
  const queued = await waitFor(first, 'queued');
  assert.ok(queued.retryAt);
  assert.equal((await waitFor(first, 'completed')).attempts, 2);
  assert.equal(sent, 1);
  assert.equal(await fs.readFile(path.join(remote, 'lost-response'), 'utf8'), 'data');
  const second = await manager({ retries: 3, retryDelay: 1 });
  await second.uploadFiles([file], '/', connection);
  const failed = await waitFor(second, 'failed');
  assert.equal(failed.attempts, 1);
  assert.equal(failed.canRetry, false);
  assert.equal(second.retry(failed.id), false);
  assert.equal(denied, 1);
});
