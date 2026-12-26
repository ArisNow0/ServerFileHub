const fs = require('node:fs/promises');
const { existsSync } = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { safeDownloadName } = require('./transferManager');

const RETENTION_MS = 24 * 60 * 60 * 1000;
const READY_MS = 5 * 60 * 1000;
const folderPattern = /^drag-[0-9a-f-]{36}$/;

// Only Main owns the local paths. A native drop has no destination or completion callback.
function createDragFiles({ root, transfers, getConnection, now = Date.now, logger = console }) {
  const entries = new Map();
  const pending = new Set();
  const protectedFolders = new Set();
  const icon = () => {
    const { app, nativeImage } = require('electron');
    const folder = app.isPackaged ? process.resourcesPath : path.join(__dirname, '../../..');
    return nativeImage.createFromPath(path.join(folder, 'logo.png')).resize({ width: 32, height: 32 });
  };

  async function remove(folder) {
    try {
      await fs.rm(folder, { recursive: true, force: true, maxRetries: 2 });
    } catch (error) {
      logger.error('[drag] temporary folder cleanup failed', { code: error.code });
    }
  }

  async function sweep() {
    for (const [key, entry] of entries) {
      if (entry.readyAt && now() - entry.readyAt >= READY_MS) {
        entries.delete(key);
        await remove(entry.folder);
      }
    }
    const folders = await fs.readdir(root, { withFileTypes: true });
    for (const dir of folders) {
      if (!dir.isDirectory() || !folderPattern.test(dir.name)) continue;
      const folder = path.join(root, dir.name);
      if (protectedFolders.has(folder)) continue;
      const stat = await fs.lstat(folder).catch(() => null);
      if (!stat?.isDirectory() || now() - stat.mtimeMs < RETENTION_MS) continue;
      if (!protectedFolders.has(folder)) await remove(folder);
    }
  }

  const initialized = fs.mkdir(root, { recursive: true, mode: 0o700 }).then(sweep);
  const reportError = (error) => logger.error('[drag] cache unavailable', { code: error.code });
  initialized.catch(reportError);
  const timer = setInterval(() => sweep().catch(reportError), 60 * 60 * 1000);
  timer.unref();

  function prepare(filePath, connection) {
    const folder = path.join(root, 'drag-' + randomUUID());
    const localPath = path.join(folder, path.posix.basename(filePath));
    const entry = { connection, folder, localPath, readyAt: null };
    entries.set(filePath, entry);
    protectedFolders.add(folder);
    entry.started = (async () => {
      await initialized;
      await fs.mkdir(folder, { mode: 0o700 });
      if (connection !== getConnection()) throw new Error('Connection changed.');
      const job = transfers.prepareDragFile(filePath, localPath, connection);
      entry.id = job.id;
      return job;
    })();
    const task = entry.started.then(job => job.done).then(async result => {
      if (result.status === 'completed') {
        entry.readyAt = now();
        return;
      }
      if (entries.get(filePath) === entry) entries.delete(filePath);
      await remove(folder);
    }).catch(async error => {
      if (entries.get(filePath) === entry) entries.delete(filePath);
      reportError(error);
      await remove(folder);
    }).finally(() => {
      protectedFolders.delete(folder);
      pending.delete(task);
    });
    pending.add(task);
    return entry;
  }

  async function start(filePaths, connection, contents, dragIcon = icon) {
    const names = filePaths.map(filePath => path.posix.basename(filePath));
    if (names.some(name => safeDownloadName(name) !== name)
        || new Set(names.map(name => name.toLowerCase())).size !== names.length) {
      return { error: 'Windows requires distinct, valid file names. Rename the affected files first.' };
    }
    const batch = filePaths.map(filePath => {
      const entry = entries.get(filePath);
      if (entry?.connection === connection && (!entry.readyAt
          || (now() - entry.readyAt < READY_MS && existsSync(entry.localPath)))) return entry;
      return prepare(filePath, connection);
    });
    if (batch.every(entry => entry.readyAt)) {
      if (!contents) return { ready: true, filePaths };
      const files = batch.map(entry => entry.localPath);
      // Keep this call synchronous with the dragstart IPC, before any asynchronous work.
      contents.startDrag({ file: files[0], files, icon: dragIcon() });
      for (const [index, entry] of batch.entries()) {
        entries.delete(filePaths[index]);
        const time = new Date(now());
        void fs.utimes(entry.folder, time, time).catch(reportError);
      }
      return { started: true, filePaths };
    }
    const jobs = await Promise.all(batch.map(entry => entry.started));
    return { started: false, filePaths, transferIds: jobs.map(job => job.id) };
  }

  async function stop() {
    clearInterval(timer);
    await Promise.all(pending);
    await Promise.all([...entries.values()].map(entry => remove(entry.folder)));
    entries.clear();
    await sweep().catch(reportError);
  }

  return { start, sweep, stop };
}

module.exports = { createDragFiles, RETENTION_MS };
