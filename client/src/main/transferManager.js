const fs = require('node:fs/promises');
const osPath = require('node:path');
const { randomUUID } = require('node:crypto');
const {
  downloadServerFile,
  statServerObject,
  validateTransferFileName,
  uploadServerFile
} = require('./serverClient');

const MAX_CONCURRENT_TRANSFERS = 2;
const MAX_HISTORY = 500;
const PROGRESS_INTERVAL_MS = 200;

function serverChildPath(directoryPath, name) {
  return directoryPath === '/' ? `/${name}` : `${directoryPath}/${name}`;
}

function safeDownloadName(name) {
  let result = name
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .replace(/[. ]+$/g, '');
  if (!result) result = 'download';
  if (/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(result)) result = `_${result}`;
  return result.slice(0, 240);
}

function publicTransferError(error, direction) {
  if (error?.kind === 'authentication' || error?.status === 401) {
    return 'Authorization failed. Reconnect with a valid API Token.';
  }
  if (error?.kind === 'cancelled') return 'Transfer cancelled.';
  if (error?.kind === 'timeout') return 'The transfer timed out.';
  if (error?.kind === 'connection' || error?.kind === 'connection_changed') {
    return 'The server connection was lost.';
  }
  if (error?.kind === 'local_read') return 'The selected local file could not be read.';
  if (error?.kind === 'local_write') return error.message || 'The file could not be written locally.';
  if (error?.kind === 'invalid_name') return 'This file name is not supported by the server.';
  if (error?.code === 'ENOSPC') return 'There is not enough disk space.';
  if (error?.code === 'EACCES' || error?.code === 'EPERM') return 'Access to the selected file was denied.';
  if (error?.kind === 'api' && error.status === 400 && direction === 'download') {
    return 'Folders and unsupported objects cannot be downloaded as files.';
  }
  if (error?.status === 400) return 'The server rejected the file or destination path.';
  if (error?.status === 403) return 'Access to the server file was denied.';
  if (error?.status === 404) return 'The server file or destination directory was not found.';
  if (error?.status === 409) return 'A file with that name already exists on the destination.';
  if (error?.apiCode === 'INSUFFICIENT_STORAGE') return 'There is not enough free space on the server.';
  if (error?.status === 413) return 'The upload exceeds the server file-size limit.';
  return 'The transfer failed. Check the connection and the selected file.';
}

function createTransferManager({
  getConnection,
  getMainWindow,
  getDownloadsPath,
  dialog,
  uploadFile = uploadServerFile,
  downloadFile = downloadServerFile,
  statObject = statServerObject,
  fileSystem = fs,
  now = Date.now,
  createId = randomUUID,
  maxConcurrent = MAX_CONCURRENT_TRANSFERS,
  onChange = () => {},
  onRequestFailure = () => {},
  logger = console
}) {
  const records = new Map();
  const queue = [];
  const active = new Map();
  const dragCompletions = new Map();
  let stopped = false;

  function snapshot() {
    return [...records.values()]
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
      .map((record) => ({ ...record }));
  }

  function publish() {
    try {
      onChange(snapshot());
    } catch (error) {
      logger.error('[transfers] unable to publish transfer state', {
        name: error?.name || 'Error'
      });
    }
  }

  function pruneHistory() {
    const completed = [...records.values()]
      .filter((record) => ['completed', 'failed', 'cancelled'].includes(record.status))
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt));
    while (completed.length > MAX_HISTORY) {
      records.delete(completed.shift().id);
    }
  }

  function createRecord({ direction, name, serverPath, totalBytes = null }) {
    const timestamp = new Date(now()).toISOString();
    const record = {
      id: createId(),
      direction,
      name,
      serverPath,
      totalBytes: Number.isSafeInteger(totalBytes) && totalBytes >= 0 ? totalBytes : null,
      transferredBytes: 0,
      speedBytesPerSecond: null,
      status: 'queued',
      error: null,
      createdAt: timestamp,
      startedAt: null,
      finishedAt: null
    };
    records.set(record.id, record);
    return record;
  }

  function recordTerminal(fields, status, error = null) {
    const record = createRecord(fields);
    record.status = status;
    record.error = error;
    record.finishedAt = new Date(now()).toISOString();
    pruneHistory();
    publish();
    return record;
  }

  function updateProgress(record, progress, sample) {
    if (record.status !== 'active') return;
    if (Number.isSafeInteger(progress?.transferredBytes) && progress.transferredBytes >= 0) {
      record.transferredBytes = progress.transferredBytes;
    }
    if (Number.isSafeInteger(progress?.totalBytes) && progress.totalBytes >= 0) {
      record.totalBytes = progress.totalBytes;
    }

    const currentTime = now();
    const elapsed = currentTime - sample.time;
    if (elapsed >= 1000) {
      record.speedBytesPerSecond = Math.max(
        0,
        Math.round((record.transferredBytes - sample.bytes) / (elapsed / 1000))
      );
      sample.time = currentTime;
      sample.bytes = record.transferredBytes;
    }
    if (currentTime - sample.publishedAt >= PROGRESS_INTERVAL_MS) {
      sample.publishedAt = currentTime;
      publish();
    }
  }

  function logFailure(id, error) {
    logger.error('[transfer] operation failed', {
      id,
      kind: error?.kind || 'internal',
      status: error?.status,
      code: error?.code
    });
  }

  function finish(record, status, error = null) {
    record.status = status;
    record.error = error;
    record.finishedAt = new Date(now()).toISOString();
    if (status === 'completed' && record.totalBytes !== null) {
      record.transferredBytes = record.totalBytes;
    }
    if (status !== 'active') record.speedBytesPerSecond = null;
    dragCompletions.get(record.id)?.({ status, error });
    dragCompletions.delete(record.id);
    pruneHistory();
  }

  function pump() {
    while (!stopped && active.size < maxConcurrent && queue.length) {
      const job = queue.shift();
      const record = records.get(job.id);
      if (!record || record.status !== 'queued') continue;

      const controller = new AbortController();
      const sample = { time: now(), bytes: 0, publishedAt: 0 };
      record.status = 'active';
      record.startedAt = new Date(now()).toISOString();
      active.set(record.id, { controller, done: null });
      publish();

      const activeTask = active.get(record.id);
      activeTask.done = (async () => {
        try {
          await job.run(controller.signal, (progress) => updateProgress(record, progress, sample));
          finish(record, 'completed');
        } catch (error) {
          if (controller.signal.aborted && error?.kind === 'cancelled') {
            finish(record, 'cancelled');
          } else {
            logFailure(record.id, error);
            finish(record, 'failed', publicTransferError(error, record.direction));
            if (['authentication', 'connection', 'connection_changed', 'timeout'].includes(error?.kind)
                || error?.status === 401) {
              onRequestFailure(job.connection, error);
            }
          }
        } finally {
          active.delete(record.id);
          publish();
          pump();
        }
      })();
    }
  }

  function enqueue(fields, connection, run, onFinish) {
    const record = createRecord(fields);
    if (onFinish) dragCompletions.set(record.id, onFinish);
    queue.push({ id: record.id, connection, run: (signal, reportProgress) => {
      if (getConnection() !== connection) {
        const error = new Error('The server connection changed.');
        error.kind = 'connection_changed';
        throw error;
      }
      return run(signal, reportProgress);
    } });
    pruneHistory();
    publish();
    pump();
    return record;
  }

  function addFailure(fields, error) {
    logFailure('not-started', error);
    return recordTerminal(fields, 'failed', publicTransferError(error, fields.direction));
  }

  function isConnectionFailure(error) {
    return ['authentication', 'connection', 'connection_changed', 'timeout'].includes(error?.kind)
      || error?.status === 401;
  }

  async function startUpload(directoryPath, connection) {
    if (!dialog) throw new Error('The system file dialog is unavailable.');
    const window = getMainWindow();
    const selection = await dialog.showOpenDialog(window, {
      title: 'Choose files to upload',
      properties: ['openFile', 'multiSelections']
    });
    if (selection.canceled || !selection.filePaths.length) {
      return { cancelled: true, transferIds: [] };
    }

    return uploadFiles(selection.filePaths, directoryPath, connection);
  }

  async function uploadFiles(filePaths, directoryPath, connection) {
    const transferIds = [];
    for (const localPath of filePaths) {
      const name = osPath.basename(localPath);
      const fields = {
        direction: 'upload',
        name,
        serverPath: serverChildPath(directoryPath, name)
      };
      try {
        validateTransferFileName(name);
      } catch (error) {
        transferIds.push(addFailure(fields, error).id);
        continue;
      }
      let stat;
      try {
        stat = await fileSystem.stat(localPath);
      } catch (error) {
        transferIds.push(addFailure(fields, Object.assign(error, { kind: 'local_read' })).id);
        continue;
      }
      if (!stat.isFile() || !Number.isSafeInteger(stat.size)) {
        transferIds.push(addFailure(fields, { kind: 'local_read' }).id);
        continue;
      }
      fields.totalBytes = stat.size;
      const record = enqueue(fields, connection, (signal, onProgress) => uploadFile({
        baseUrl: connection.url,
        token: connection.token,
        localPath,
        directoryPath,
        signal,
        onProgress
      }));
      transferIds.push(record.id);
    }
    return { cancelled: false, transferIds };
  }

  async function downloadToFile(filePath, localPath, connection, size, signal, onProgress) {
    const result = await downloadFile({
      baseUrl: connection.url,
      token: connection.token,
      filePath,
      localPath,
      signal,
      onProgress
    });
    if (signal.aborted) throw Object.assign(new Error('Cancelled'), { kind: 'cancelled' });
    if (size !== null && result.transferredBytes !== size) {
      throw Object.assign(new Error('The downloaded byte count did not match the server file size.'), {
        kind: 'connection'
      });
    }
  }

  function prepareDragFile(filePath, localPath, connection) {
    const { promise: done, resolve } = Promise.withResolvers();
    const record = enqueue({
      direction: 'download', name: osPath.posix.basename(filePath), serverPath: filePath
    }, connection, async (signal, onProgress) => {
      const info = await statObject({ baseUrl: connection.url, token: connection.token, filePath });
      if (info.type !== 'file') throw Object.assign(new Error('Not a file'), { kind: 'api', status: 400 });
      if (signal.aborted) throw Object.assign(new Error('Cancelled'), { kind: 'cancelled' });
      await downloadToFile(filePath, localPath, connection, info.size, signal, onProgress);
    }, resolve);
    return { id: record.id, done };
  }

  async function startDownloads(filePaths, connection) {
    if (!dialog) throw new Error('The system save dialog is unavailable.');
    const transferIds = [];
    for (const filePath of filePaths) {
      const name = osPath.posix.basename(filePath);
      const fields = { direction: 'download', name, serverPath: filePath };
      let info;
      try {
        info = await statObject({
          baseUrl: connection.url,
          token: connection.token,
          filePath
        });
      } catch (error) {
        if (isConnectionFailure(error)) onRequestFailure(connection, error);
        transferIds.push(addFailure(fields, error).id);
        continue;
      }
      if (info.type !== 'file') {
        transferIds.push(addFailure(
          { ...fields, totalBytes: info.size },
          { kind: 'api', status: 400 }
        ).id);
        continue;
      }
      fields.totalBytes = info.size;

      let saveSelection;
      try {
        const defaultPath = osPath.join(getDownloadsPath(), safeDownloadName(name));
        saveSelection = await dialog.showSaveDialog(getMainWindow(), {
          title: `Save ${name}`,
          defaultPath
        });
      } catch (error) {
        transferIds.push(addFailure(fields, error).id);
        continue;
      }
      if (saveSelection.canceled || !saveSelection.filePath) {
        transferIds.push(recordTerminal(fields, 'cancelled').id);
        continue;
      }

      const record = enqueue(fields, connection, async (signal, onProgress) => {
        const temporaryPath = osPath.join(
          osPath.dirname(saveSelection.filePath),
          `.${osPath.basename(saveSelection.filePath)}.${createId()}.partial`
        );
        try {
          await downloadToFile(filePath, temporaryPath, connection, info.size, signal, onProgress);
          await fileSystem.rename(temporaryPath, saveSelection.filePath);
        } catch (error) {
          try {
            await fileSystem.rm(temporaryPath, { force: true });
          } catch (cleanupError) {
            logger.error('[transfer] unable to remove partial download', {
              code: cleanupError?.code || 'unknown'
            });
            throw Object.assign(new Error('An incomplete download could not be removed.'), {
              kind: 'local_write',
              code: cleanupError?.code
            });
          }
          throw error;
        }
      });
      transferIds.push(record.id);
    }
    return { cancelled: false, transferIds };
  }

  async function cancel(id) {
    const record = records.get(id);
    if (!record || !['queued', 'active'].includes(record.status)) {
      return { cancelled: false, status: record?.status || 'missing' };
    }
    if (record.status === 'queued') {
      finish(record, 'cancelled');
      publish();
      return { cancelled: true, status: record.status };
    }
    const task = active.get(id);
    if (!task) return { cancelled: false, status: record.status };
    task.controller.abort();
    await task.done;
    return { cancelled: record.status === 'cancelled', status: record.status };
  }

  async function cancelAll() {
    for (const record of records.values()) {
      if (record.status === 'queued') finish(record, 'cancelled');
    }
    const tasks = [...active.values()];
    for (const task of tasks) task.controller.abort();
    await Promise.all(tasks.map((task) => task.done));
    publish();
  }

  async function stop() {
    stopped = true;
    await cancelAll();
  }

  function clearCompleted() {
    for (const [id, record] of records) {
      if (record.status === 'completed') records.delete(id);
    }
    publish();
    return snapshot();
  }

  return Object.freeze({
    getSnapshot: snapshot,
    startUpload,
    uploadFiles,
    prepareDragFile,
    startDownloads,
    cancel,
    cancelAll,
    clearCompleted,
    stop
  });
}

module.exports = {
  createTransferManager,
  publicTransferError,
  safeDownloadName,
  MAX_CONCURRENT_TRANSFERS
};
