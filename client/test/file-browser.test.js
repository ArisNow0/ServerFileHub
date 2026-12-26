const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  listServerDirectory,
  normalizeDirectoryPath
} = require('../src/main/serverClient');
const model = require('../src/renderer/scripts/file-browser-model');

test('directory paths normalize separators and reject traversal or absolute host paths', () => {
  assert.equal(normalizeDirectoryPath('/'), '/');
  assert.equal(normalizeDirectoryPath('\\games\\world'), '/games/world');
  assert.equal(normalizeDirectoryPath('/games//./world/'), '/games/world');
  for (const invalid of ['../outside', '/games/../outside', 'C:\\Windows', '//server/share', '']) {
    assert.throws(() => normalizeDirectoryPath(invalid), (error) => error.kind === 'invalid_request');
  }
});

test('file list request uses Bearer auth, URL-encodes paths and keeps only documented metadata', async (t) => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push({ url: String(url), options });
    return {
      ok: true,
      status: 200,
      json: async () => ({
        path: '/folder name/#1',
        extra: 'ignored',
        items: [{
          name: '<script>.txt',
          type: 'file',
          size: 17,
          modifiedAt: '2026-01-01T00:00:00.000Z',
          extension: '.txt',
          extra: 'ignored'
        }, {
          name: 'empty',
          type: 'directory',
          size: null,
          modifiedAt: null
        }]
      })
    };
  });

  const result = await listServerDirectory({
    baseUrl: 'http://127.0.0.1:3000',
    token: 'private-token',
    directoryPath: '/folder name/#1'
  });
  const requestUrl = new URL(calls[0].url);
  assert.equal(requestUrl.pathname, '/api/files/list');
  assert.equal(requestUrl.searchParams.get('path'), '/folder name/#1');
  assert.equal(calls[0].options.headers.Authorization, 'Bearer private-token');
  assert.deepEqual(result, {
    path: '/folder name/#1',
    items: [{
      name: '<script>.txt',
      type: 'file',
      size: 17,
      modifiedAt: '2026-01-01T00:00:00.000Z',
      extension: '.txt'
    }, {
      name: 'empty',
      type: 'directory',
      size: null,
      modifiedAt: null
    }]
  });
});

test('file list rejects HTTP errors and malformed response data', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => ({
    ok: false,
    status: 403,
    json: async () => ({ error: 'FORBIDDEN', message: 'private server detail' })
  }));
  await assert.rejects(
    listServerDirectory({ baseUrl: 'http://localhost', token: 'token', directoryPath: '/' }),
    (error) => error.status === 403 && error.kind === 'api'
  );

  t.mock.restoreAll();
  t.mock.method(globalThis, 'fetch', async () => ({
    ok: true,
    status: 200,
    json: async () => ({ path: '/', items: [{ name: '../escape', type: 'file', size: 1 }] })
  }));
  await assert.rejects(
    listServerDirectory({ baseUrl: 'http://localhost', token: 'token', directoryPath: '/' }),
    (error) => error.kind === 'api'
  );
});

test('breadcrumbs and child paths represent root-relative server paths', () => {
  assert.deepEqual(model.breadcrumbs('/'), [{ name: 'Server', path: '/' }]);
  assert.deepEqual(model.breadcrumbs('/var/www', { rootDir: '/', platform: 'linux' }), [
    { name: 'Linux', path: '/' },
    { name: 'var', path: '/var' },
    { name: 'www', path: '/var/www' }
  ]);
  assert.equal(model.childPath('/var', 'www'), '/var/www');
  assert.throws(() => model.childPath('/var', '../outside'), /Invalid file name/);
});

test('the root label uses the server folder or drive without changing the API path', () => {
  for (const [platform, rootDir, name] of [
    ['linux', '/var/', 'var'],
    ['linux', '/home/ilya/Documents', 'Documents'],
    ['win32', 'D:\\', 'D:'],
    ['win32', 'D:\\Data\\Files', 'Files']
  ]) {
    assert.deepEqual(model.breadcrumbs('/archive', { platform, rootDir }), [
      { name, path: '/' },
      { name: 'archive', path: '/archive' }
    ]);
  }
});

test('disk breadcrumbs show drive letters while preserving the virtual path', () => {
  const info = { platform: 'win32', rootDir: 'C:/', locations: [{ name: 'C', disk: true }] };
  assert.deepEqual(model.breadcrumbs('/C/Users', info), [
    { name: 'Locations', path: '/' },
    { name: 'C:', path: '/C' },
    { name: 'Users', path: '/C/Users' }
  ]);
});

test('rename places the caret before the final extension or at the end of the name', () => {
  for (const [name, prefix] of [
    ['photo.png', 'photo'],
    ['отчёт.txt', 'отчёт'],
    ['backup.tar.gz', 'backup.tar'],
    ['.env', '.env'],
    ['README', 'README'],
    ['filename.', 'filename.']
  ]) {
    assert.equal(model.renameCaretPosition({ type: 'file', name }), prefix.length);
  }
  assert.equal(model.renameCaretPosition({ type: 'directory', name: 'folder.1' }), 8);
});

test('search is case-insensitive and sorting works locally for all columns', () => {
  const items = [
    { name: 'z-folder', type: 'directory', size: null, modifiedAt: '2026-01-02T00:00:00Z' },
    { name: 'a-folder', type: 'directory', size: null, modifiedAt: '2026-01-01T00:00:00Z' },
    { name: 'b.txt', type: 'file', size: 2, modifiedAt: '2026-01-03T00:00:00Z', extension: '.txt' },
    { name: 'a.js', type: 'file', size: 10, modifiedAt: '2026-01-01T00:00:00Z', extension: '.js' },
    { name: 'unknown', type: 'symlink', size: null }
  ];
  assert.deepEqual(model.searchItems(items, 'A.' ).map((item) => item.name), ['a.js']);
  assert.equal(model.searchItems(items, '').length, items.length);

  assert.deepEqual(model.sortItems(items, 'name', 'asc').map((item) => item.name), [
    'a-folder', 'z-folder', 'a.js', 'b.txt', 'unknown'
  ]);
  assert.deepEqual(model.sortItems(items, 'name', 'desc').map((item) => item.name), [
    'z-folder', 'a-folder', 'unknown', 'b.txt', 'a.js'
  ]);
  assert.deepEqual(model.sortItems(items, 'type', 'asc').map((item) => item.name), [
    'a-folder', 'z-folder', 'a.js', 'b.txt', 'unknown'
  ]);
  assert.deepEqual(model.sortItems(items, 'type', 'desc').map((item) => item.name), [
    'a-folder', 'z-folder', 'unknown', 'a.js', 'b.txt'
  ]);
  assert.deepEqual(model.sortItems(items, 'size', 'asc').map((item) => item.name), [
    'a-folder', 'z-folder', 'b.txt', 'a.js', 'unknown'
  ]);
  assert.deepEqual(model.sortItems(items, 'size', 'desc').map((item) => item.name), [
    'a-folder', 'z-folder', 'a.js', 'b.txt', 'unknown'
  ]);
  assert.deepEqual(model.sortItems(items, 'modifiedAt', 'asc').map((item) => item.name), [
    'a-folder', 'z-folder', 'a.js', 'b.txt', 'unknown'
  ]);
  assert.deepEqual(model.sortItems(items, 'modifiedAt', 'desc').map((item) => item.name), [
    'z-folder', 'a-folder', 'b.txt', 'a.js', 'unknown'
  ]);
  assert.equal(items[0].name, 'z-folder');
});

test('selection supports single, additive, range and visible-item selection', () => {
  const names = ['one', 'two', 'three', 'four'];
  const single = model.selectItem(new Set(), 'two', names);
  assert.deepEqual([...single.selection], ['two']);

  const additive = model.selectItem(single.selection, 'four', names, { ctrlKey: true }, single.anchorName);
  assert.deepEqual([...additive.selection], ['two', 'four']);
  const range = model.selectItem(additive.selection, 'three', names, { shiftKey: true }, 'two');
  assert.deepEqual([...range.selection], ['two', 'three']);
  assert.deepEqual([...model.selectVisibleItems([{ name: 'two' }, { name: 'four' }])], ['two', 'four']);
});

test('metadata formatting uses a dash when values are missing', () => {
  assert.equal(model.formatSize(null), '—');
  assert.equal(model.formatSize(1536), '1.5 KB');
  assert.equal(model.formatModified(undefined), '—');
  assert.equal(model.typeLabel({ type: 'file' }), 'File');
  assert.equal(model.typeLabel({ type: 'directory' }), 'Folder');
});
