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

test('file browser shortcuts, editor isolation, rename and pointer drops', async () => {
  const elements = new Map();
  const rows = new Map();
  const handles = new Map();
  const moves = [];
  const dialogs = [];
  let parent;
  const items = [
    { name: 'Archive', type: 'directory' },
    { name: 'a.txt', type: 'file' },
    { name: 'b.txt', type: 'file' }
  ];
  function element() {
    return {
      dataset: {}, events: {}, style: { setProperty() {} }, classList: { add() {}, remove() {}, toggle() {} },
      addEventListener(type, fn) { this.events[type] = fn; },
      focus() {}, setSelectionRange(start, end) { this.selection = [start, end]; },
      querySelector: element, removeAttribute() {},
      setPointerCapture() {}, setAttribute() {}, replaceChildren() { this.child = null; }, contains() { return true; },
      closest() { return this; },
      append(child) {
        this.child = child;
        if (child.dataset?.parentEntry) parent = child;
        if (child.dataset?.name) rows.set(child.dataset.name, child);
        if (child.dataset?.dragFile) handles.set(child.dataset.dragFile, child);
      }
    };
  }
  const breadcrumb = element();
  let crumb;
  breadcrumb.append = child => {
    if (child.dataset.dropDirectory) crumb = child;
  };
  const document = {
    ...element(),
    body: element(),
    getElementById(id) {
      if (!elements.has(id)) elements.set(id, element());
      return elements.get(id);
    },
    querySelector: selector => selector === '[aria-label="Breadcrumb"]' ? breadcrumb : element(),
    querySelectorAll: () => [],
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
      onDragResult(fn) { this.dragResult = fn; },
      getClipboardState: async () => ({ action: null, sourcePaths: [] }),
      onTransfersChanged(fn) { this.update = fn; },
      getTransfers: async () => [],
      listFiles: async directory => ({ path: directory, items: directory === '/' ? items : [] }),
      inspectDirectory(directory) { return this.listFiles(directory); },
      moveFiles: async (paths, destination) => {
        moves.push([paths, destination]);
        return { results: paths.map(sourcePath => ({ sourcePath, success: true })) };
      }
    },
    alert: message => dialogs.push(message)
  };
  const source = await fs.readFile(path.join(__dirname, '../src/renderer/scripts/files.js'), 'utf8');
  vm.runInNewContext(source, { document, window, Element: Object, setTimeout, clearTimeout });
  await waitFor(() => rows.has('b.txt'));
  const browser = document.getElementById('file-browser');
  const api = window.serverFileHub;
  const staged = [];
  const deleted = [];
  let pastes = 0;
  api.stageFiles = async (action, sourcePaths) => {
    staged.push({ action, sourcePaths });
    return { action, sourcePaths };
  };
  api.pasteFiles = async () => { pastes++; return { cancelled: true }; };
  api.deleteFiles = async items => { deleted.push(...items); return { cancelled: true }; };
  api.readTextFile = async () => ({ content: 'sample', writable: true });
  const press = (key, target = document.body, modifiers = {}) => {
    let prevented = false;
    document.events.keydown({ key, target, ...modifiers, preventDefault() { prevented = true; } });
    return prevented;
  };
  document.body.closest = () => null;
  const ctrl = { ctrlKey: true };
  for (const field of ['input', 'textarea', 'select', '[contenteditable="true"]']) {
    const target = { closest: selector => selector.includes(field) ? target : null };
    for (const key of ['a', 'c', 'x', 'v', 'r', 'F2', 'Delete', 'Backspace']) {
      assert.equal(press(key, target, ctrl), false);
      assert.equal(press(key, target), false);
    }
  }
  assert.equal(press('a', document.body, ctrl), true);
  press('c', document.body, ctrl);
  assert.equal(staged[0].action, 'copy');
  assert.equal(staged[0].sourcePaths.length, 3);
  press('x', document.body, ctrl);
  assert.equal(staged[1].action, 'move');
  press('v', document.body, ctrl);
  assert.equal(pastes, 1);
  await new Promise(resolve => setImmediate(resolve));
  press('Delete');
  assert.equal(deleted.length, 3);
  await new Promise(resolve => setImmediate(resolve));
  press('Escape');
  press('n', document.body, { ...ctrl, shiftKey: true });
  assert.equal(document.getElementById('file-operation-title').textContent, 'New Folder');
  press('Escape');
  const selected = rows.get('a.txt');
  selected.closest = selector => selector === '[data-action="select-file"]' ? selected : null;
  document.events.contextmenu({ target: selected, preventDefault() {}, clientX: 20, clientY: 30 });
  press('Enter');
  const editor = document.getElementById('editor-content');
  editor.closest = selector => selector.includes('textarea') ? editor : null;
  await waitFor(() => editor.value === 'sample');
  for (const key of ['a', 'c', 'x', 'v']) assert.equal(press(key, editor, ctrl), false);
  assert.equal(staged.length, 2);
  assert.equal(pastes, 1);
  press('Escape', editor);
  await waitFor(() => document.getElementById('file-preview-modal').hidden);
  press('F2');
  assert.equal(document.getElementById('file-operation-title').textContent, 'Rename');
  press('Escape');
  const renamed = [];
  api.renameFile = async (file, name) => { renamed.push([file, name]); };
  document.events.contextmenu({ target: rows.get('a.txt'), preventDefault() {}, clientX: 20, clientY: 30 });
  const menuItem = { dataset: { action: 'context', command: 'Rename' } };
  menuItem.closest = selector => selector === '[data-action]' ? menuItem : null;
  document.events.click({ target: menuItem });
  const input = document.getElementById('file-operation-name');
  assert.equal(input.value, 'a.txt');
  assert.deepEqual(input.selection, [1, 1]);
  input.value = 'renamed.txt';
  const save = { dataset: { action: 'submit-operation' } };
  save.closest = selector => selector === '[data-action]' ? save : null;
  document.events.click({ target: save });
  await waitFor(() => document.getElementById('file-operation-modal').hidden);
  assert.deepEqual(renamed, [['/a.txt', 'renamed.txt']]);
  const row = rows.get('a.txt');
  const handle = handles.get('/a.txt');
  const job = { id: 'test', serverPath: '/a.txt', status: 'active', totalBytes: 100, transferredBytes: 50 };
  api.getTransfers = async () => [job];
  await api.dragResult('drag:export', { filePaths: ['/a.txt'], transferIds: [job.id] });
  assert.equal(handle.dataset.exportStatus, 'preparing');
  assert.match(handle.title, /50%/);
  api.update([{ ...job, status: 'completed', transferredBytes: 100 }]);
  assert.equal(handle.dataset.exportStatus, 'ready');
  await api.dragResult('drag:export', { started: true, filePaths: ['/a.txt'] });
  assert.equal(handle.dataset.exportStatus, 'idle');
  row.closest = selector => selector === '[data-drag-file]' ? null : row;
  const pointer = { pointerId: 1, button: 0, clientX: 50, clientY: 100, target: row };
  browser.events.pointerdown(pointer);
  browser.events.pointermove({ ...pointer, clientY: 30 });
  assert.equal(document.body.child.id, 'drag-ghost');
  document.body.child.remove = () => { document.body.child = null; };
  browser.events.pointercancel();
  assert.equal(document.body.child, null);
  const drag = (name, ctrlKey = false) => {
    const row = rows.get(name);
    row.closest = selector => selector === '[data-drag-file]' ? null : row;
    const pointer = { pointerId: 1, button: 0, clientX: 50, clientY: 100, target: row };
    browser.events.pointerdown(pointer);
    browser.events.pointerup({ ...pointer, clientY: 30, ctrlKey });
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

  window.serverFileHub.listFiles = async directory => ({
    path: directory, items: directory === '/Archive/docs' ? [items[1], items[2]] : []
  });
  const click = button => {
    button.closest = selector => selector === '[data-action]' ? button : null;
    document.events.click({ target: button, detail: 1 });
  };
  click({ dataset: { action: 'navigate-path', path: '/Archive/docs' } });
  const table = document.getElementById('file-table-body');
  await waitFor(() => browser.dataset.dropDirectory === '/Archive/docs');
  assert.equal(parent.dataset.dropDirectory, '/Archive');
  document.elementFromPoint = () => parent;
  drag('a.txt');
  await waitFor(() => moves.length === 2 && !browser.dataset.dropDisabled);
  assert.equal(moves[1][0][0], '/Archive/docs/a.txt');
  assert.equal(moves[1][1], '/Archive');
  const copies = [];
  api.copyFiles = async (paths, directory) => {
    copies.push([paths, directory]);
    return { results: paths.map(sourcePath => ({ sourcePath, success: true })) };
  };
  assert.equal(crumb.dataset.dropDirectory, '/Archive');
  browser.contains = target => target !== crumb;
  document.elementFromPoint = () => crumb;
  drag('b.txt', true);
  await waitFor(() => copies.length === 1 && !browser.dataset.dropDisabled);
  assert.equal(copies[0][0][0], '/Archive/docs/b.txt');
  assert.equal(copies[0][1], '/Archive');
  press('Backspace');
  await waitFor(() => browser.dataset.dropDirectory === '/Archive');
  click(table.child.child.child);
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
    require: () => electron, setTimeout,
    window: { addEventListener: (name, fn) => { handlers[name] = fn; } }
  });
  const reports = [];
  api.onDragResult((channel, result) => reports.push([channel, result]));
  const paste = { type: 'keydown', key: 'v', ctrlKey: true, target: { closest: () => null } };
  handlers.keydown({ ...paste, isTrusted: false });
  await assert.rejects(api.pasteFiles(), /Ctrl\+V/);
  handlers.keydown({ ...paste, isTrusted: true });
  await api.pasteFiles();
  assert.deepEqual(calls.pop(), ['clipboard:paste']);
  await assert.rejects(api.pasteFiles(), /Ctrl\+V/);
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

  const handle = { dataset: { dragFile: '/archive.zip' } };
  const row = { getAttribute: () => 'false', querySelector: () => handle };
  handle.closest = selector => {
    if (selector === '[data-drag-file]') return handle;
    return selector === '#file-browser' ? browser : row;
  };
  const press = { type: 'pointerdown', button: 0, target: handle, isTrusted: true };
  handlers.pointerdown({ ...press, button: 2 });
  handlers.pointerdown({ ...press, isTrusted: false });
  handlers.pointerdown(press);
  handlers.dragstart({ ...press, type: 'dragstart', preventDefault() {} });
  const exports = calls.filter(([channel]) => channel === 'drag:export');
  assert.deepEqual(exports.map(([, request]) => request.prepareOnly), [true, false]);
  assert.equal(exports[0][1].filePaths[0], '/archive.zip');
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
  const prepare = () => cache.start(files, connection, null);
  const [first, duplicate] = await Promise.all([prepare(), start(files)]);
  assert.deepEqual(first, duplicate);
  assert.equal(first.started, false);
  await waitFor(() => transfers.getSnapshot().every(record => record.status === 'completed'));
  assert.equal(downloads, 2);
  assert.deepEqual(await prepare(), { ready: true, filePaths: files });
  assert.equal(handedOff.length, 0);
  assert.deepEqual(await start(files), { started: true, filePaths: files });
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
