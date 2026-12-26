const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createTransferManager } = require('../src/main/transferManager');
const { createDragFiles, RETENTION_MS } = require('../src/main/dragFiles');

async function waitFor(check) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (await check()) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.fail('Timed out waiting for drag preparation');
}

test('server pointer release moves the selection, blocks self-drops and asks before conflicts', async () => {
  const elements = new Map();
  const rows = new Map();
  const moves = [];
  const dialogs = [];
  const items = [
    { name: 'Archive', type: 'directory' },
    { name: 'a.txt', type: 'file' },
    { name: 'b.txt', type: 'file' }
  ];
  function element() {
    return {
      dataset: {}, events: {}, style: {}, classList: { add() {}, remove() {}, toggle() {} },
      addEventListener(type, fn) { this.events[type] = fn; },
      setPointerCapture() {}, setAttribute() {}, replaceChildren() { this.child = null; }, contains() { return true; },
      closest() { return this; },
      append(child) {
        this.child = child;
        if (child.dataset?.name) rows.set(child.dataset.name, child);
      }
    };
  }
  const document = {
    ...element(),
    body: element(),
    getElementById(id) {
      if (!elements.has(id)) elements.set(id, element());
      return elements.get(id);
    },
    querySelector: element, querySelectorAll: () => [],
    createElement: element, createDocumentFragment: element,
    elementFromPoint: () => rows.get('Archive')
  };
  const window = {
    ...element(),
    serverFileHubFileModel: require('../src/renderer/scripts/file-browser-model'),
    serverFileHubFilePreviewModel: require('../src/renderer/scripts/file-preview-model'),
    serverFileHubUI: {
      initPage: async () => ({ active: true }), setNavigationGuard() {}, notify() {},
      getState: () => ({ connectionStatus: 'connected' })
    },
    serverFileHub: {
      onDragResult() {}, onTransfersChanged() {}, getTransfers: async () => [],
      listFiles: async directory => ({ path: directory, items: directory === '/' ? items : [] }),
      moveFiles: async (paths, destination) => {
        moves.push([paths, destination]);
        return { results: paths.map(sourcePath => ({ sourcePath, success: true })) };
      }
    },
    alert: message => dialogs.push(message)
  };
  const source = await fs.readFile(path.join(__dirname, '../src/renderer/scripts/files.js'), 'utf8');
  vm.runInNewContext(source, { document, window, Element: Object });
  await waitFor(() => rows.has('b.txt'));
  const browser = document.getElementById('file-browser');
  const row = rows.get('a.txt');
  row.closest = selector => selector === '[data-drag-file]' ? null : row;
  const pointer = { pointerId: 1, button: 0, clientX: 50, clientY: 100, target: row };
  browser.events.pointerdown(pointer);
  browser.events.pointermove({ ...pointer, clientY: 30 });
  assert.equal(document.body.child.id, 'drag-ghost');
  document.body.child.remove = () => { document.body.child = null; };
  browser.events.pointercancel();
  assert.equal(document.body.child, null);
  const drag = name => {
    const row = rows.get(name);
    row.closest = selector => selector === '[data-drag-file]' ? null : row;
    const pointer = { pointerId: 1, button: 0, clientX: 50, clientY: 100, target: row };
    browser.events.pointerdown(pointer);
    browser.events.pointerup({ ...pointer, clientY: 30 });
  };
  drag('Archive');
  assert.equal(moves.length, 0);
  drag('a.txt');
  await waitFor(() => moves.length === 1);
  assert.equal(moves[0][0][0], '/a.txt');
  assert.equal(moves[0][1], '/Archive');
  await waitFor(() => !browser.dataset.dropDisabled);
  window.serverFileHub.listFiles = async directory => ({ path: directory, items: [items[2]] });
  drag('b.txt');
  await waitFor(() => dialogs.length === 1);
  assert.match(dialogs[0], /b\.txt/);
  assert.equal(moves.length, 1);

  window.serverFileHub.listFiles = async directory => ({ path: directory, items: [] });
  const click = button => {
    button.closest = selector => selector === '[data-action]' ? button : null;
    document.events.click({ target: button, detail: 1 });
  };
  click({ dataset: { action: 'navigate-path', path: '/Archive' } });
  const table = document.getElementById('file-table-body');
  await waitFor(() => browser.dataset.dropDirectory === '/Archive');
  const parent = table.child.child.child;
  assert.equal(parent.dataset.path, '/');
  click(parent);
  await waitFor(() => browser.dataset.dropDirectory === '/');
  assert.equal(table.child, null);
});

test('preload accepts only trusted file drops and keeps local paths out of the exposed API', async () => {
  const handlers = {};
  const calls = [];
  let api;
  const electron = {
    contextBridge: { exposeInMainWorld: (_, bridge) => { api = bridge; } },
    ipcRenderer: { invoke: async (...args) => { calls.push(args); return { transferIds: ['id'] }; } },
    webUtils: { getPathForFile: file => file.path }
  };
  const source = await fs.readFile(path.join(__dirname, '../src/preload/preload.js'), 'utf8');
  vm.runInNewContext(source, {
    require: () => electron,
    window: { addEventListener: (name, fn) => { handlers[name] = fn; } }
  });
  const reports = [];
  api.onDragResult((channel, result) => reports.push([channel, result]));
  const browser = { dataset: { dropDirectory: '/current' } };
  const folder = { dataset: { dropDirectory: '/current/archive' } };
  const event = {
    isTrusted: false, preventDefault() {},
    dataTransfer: { files: [{ path: 'C:\test\a.txt' }] },
    target: { closest: () => browser }
  };
  handlers.drop(event);
  assert.equal(calls.length, 0);
  event.isTrusted = true;
  handlers.drop(event);
  event.target.closest = selector => selector === '#file-browser' ? browser : folder;
  handlers.drop(event);
  await Promise.resolve();
  assert.deepEqual(calls.map(call => call[1].directoryPath), ['/current', '/current/archive']);
  assert.equal(calls[0][1].localPaths[0], 'C:\test\a.txt');
  assert.doesNotMatch(JSON.stringify(reports), /test|a\.txt/);
  assert.equal(Object.keys(api).some(key => /localPath|dropFile|uploadFiles/i.test(key)), false);
});

test('native export deduplicates downloads, hands off local files and expires only owned folders', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sfh-drag-'));
  const connection = { url: 'http://localhost:3000', token: 'private' };
  const getConnection = () => connection;
  const logger = { error() {} };
  let now = Date.now();
  let downloads = 0;
  const transfers = createTransferManager({
    getConnection, logger,
    statObject: async () => ({ type: 'file', size: 4 }),
    downloadFile: async ({ localPath, filePath, signal }) => {
      downloads++;
      await fs.writeFile(localPath, 'data');
      if (filePath === '/failed.txt') throw new Error('Failed');
      if (filePath === '/cancel.txt') {
        await new Promise((_, reject) => {
          if (signal.aborted) reject({ kind: 'cancelled' });
          else signal.addEventListener('abort', () => reject({ kind: 'cancelled' }), { once: true });
        });
      }
      return { transferredBytes: 4 };
    }
  });
  const cache = createDragFiles({ root, transfers, getConnection, now: () => now, logger });
  t.after(async () => {
    await transfers.stop();
    await cache.stop();
    await fs.rm(root, { recursive: true, force: true });
  });
  const handedOff = [];
  const contents = { startDrag: item => handedOff.push(item) };
  const start = files => cache.start(files, connection, contents, () => 'icon');
  const files = ['/a.txt', '/b.txt'];
  const [first, duplicate] = await Promise.all([start(files), start(files)]);
  assert.deepEqual(first, duplicate);
  assert.equal(first.started, false);
  await waitFor(() => transfers.getSnapshot().every(record => record.status === 'completed'));
  assert.equal(downloads, 2);
  assert.deepEqual(await start(files), { started: true });
  assert.equal(handedOff.length, 1);
  assert.deepEqual(handedOff[0].files.map(file => path.basename(file)), ['a.txt', 'b.txt']);
  assert.equal(await fs.readFile(handedOff[0].file, 'utf8'), 'data');
  assert.doesNotMatch(JSON.stringify(transfers.getSnapshot()), /private|localPath/);
  assert.match((await start(['/con.txt'])).error, /Windows/);

  await start(['/failed.txt']);
  const cancel = await start(['/cancel.txt']);
  await transfers.cancel(cancel.transferIds[0]);
  await waitFor(async () => (await fs.readdir(root)).length === 2);
  assert.equal(handedOff.length, 1);
  assert.ok(transfers.getSnapshot().some(record => record.status === 'failed'));
  await fs.mkdir(path.join(root, 'unrelated'));
  await cache.sweep();
  assert.equal((await fs.readdir(root)).length, 3);
  now += RETENTION_MS + 1000;
  await cache.sweep();
  assert.deepEqual(await fs.readdir(root), ['unrelated']);
});
