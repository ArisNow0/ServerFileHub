const fs = require('node:fs/promises');
const osPath = require('node:path');
const { randomUUID } = require('node:crypto');
const { translateFor } = require('./locales');
const { constants } = require('node:fs');
const { defaults } = require('./transferSettings');
const { uploadResumable, deleteSession, newResume } = require('./resumeClient');
const {
  downloadServerFile,
  statServerObject,
  validateTransferFileName,
  uploadServerFile
} = require('./serverClient');

const MAX_CONCURRENT_TRANSFERS = 2;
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
  if (error?.kind === 'changed' || error?.status === 412 || error?.apiCode === 'PART_CHANGED') {
    return 'File or partial data changed. Start a new transfer after checking the source.';
  }
  if (error?.status === 410) return 'The upload session expired. Start a new upload.';
  if (error?.kind === 'size_limit') return error.message;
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
  getSettings = () => ({ ...defaults, maxConcurrent }),
  getServerLimit = () => 0,
  journal,
  onChange = () => {},
  onRequestFailure = () => {},
  logger = console
}) {
  const records = new Map();
  const t = (key, values) => translateFor(getSettings().language, key, values);
  const queue = [];
  const active = new Map();
  const dragCompletions = new Map();
  const failedJobs = new Map();
  const waiting = new Map();
  const preparations = new Map();
  const checkpoints = new Map();
  let stopped = false;
  let lastProgress = 0;

  function snapshot() {
    const notifications = getSettings().notifications;
    const connection = getConnection();
    return [...records.values()]
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
      .map(({ sourcePath, destinationPath, ...record }) => ({
        ...record,
        source: record.direction === 'upload' ? osPath.basename(sourcePath) : sourcePath,
        destination: record.direction === 'download' && destinationPath
          ? osPath.basename(destinationPath) : destinationPath,
        notifications,
        percent: record.status === 'completed' ? 100 : record.totalBytes > 0
          ? Math.min(99, Math.floor(record.transferredBytes * 100 / record.totalBytes)) : null,
        remainingSeconds: record.speedBytesPerSecond > 0 && record.totalBytes !== null
          ? Math.ceil(Math.max(0, record.totalBytes - record.transferredBytes) / record.speedBytesPerSecond) : null,
        canRetry: Boolean(connection) && failedJobs.get(record.id)?.connection === connection,
        canResume: record.status === 'interrupted' && connection?.resumable === true
          && checkpoints.get(record.id)?.url === connection.url
      }));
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
    const limit = getSettings().historyLimit;
    while (completed.length > limit) {
      const id = completed.shift().id;
      records.delete(id);
      failedJobs.delete(id);
    }
  }

  function createRecord({ direction, name, serverPath, totalBytes = null, preparing = false, localPath = null, id }) {
    const timestamp = new Date(now()).toISOString();
    const record = {
      id: id || createId(),
      direction,
      name,
      serverPath,
      sourcePath: direction === 'upload' ? localPath : serverPath,
      destinationPath: direction === 'download' ? localPath : serverPath,
      preparing,
      attempts: 0,
      retryAt: null,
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
    if (record.status === 'preparing') record.status = 'active';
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
    if (currentTime - lastProgress >= PROGRESS_INTERVAL_MS) {
      lastProgress = currentTime;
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
    preparations.get(record.id)?.();
    preparations.delete(record.id);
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

  async function checkpoint(record, resume) {
    resume.attempts = record.attempts;
    resume.status = 'interrupted';
    resume.createdAt = record.createdAt;
    await journal.save(resume);
    checkpoints.set(record.id, resume);
    record.transferredBytes = resume.offset;
  }

  for (const entry of journal?.entries || []) {
    const record = createRecord({ ...entry, name: osPath.posix.basename(entry.serverPath), totalBytes: entry.size });
    record.createdAt = entry.createdAt || record.createdAt;
    record.attempts = entry.attempts || 0;
    checkpoints.set(record.id, entry);
    interrupt(record);
  }

  async function discard(id, connection, completed = false) {
    const resume = checkpoints.get(id);
    if (!resume) return;
    if (!completed && resume.direction === 'download') {
      await fs.rm(resume.partial, { force: true }).catch(() => logger.error('Could not remove partial download.'));
    }
    if (!completed && resume.direction === 'upload') {
      await deleteSession(connection, resume).catch(() => {});
    }
    await journal.remove(id).catch(() => logger.error('Could not remove transfer journal entry.'));
    checkpoints.delete(id);
  }

  function interrupt(record, error) {
    preparations.get(record.id)?.();
    preparations.delete(record.id);
    record.status = 'interrupted';
    record.retryAt = null;
    record.speedBytesPerSecond = null;
    record.transferredBytes = checkpoints.get(record.id).offset;
    record.error = error || 'Reconnect to the original server and choose Resume.';
  }

  function pump() {
    while (!stopped && active.size < getSettings().maxConcurrent && queue.length) {
      const job = queue.shift();
      const record = records.get(job.id);
      if (!record || record.status !== 'queued') continue;

      const controller = new AbortController();
      const sample = { time: now(), bytes: record.transferredBytes };
      record.status = record.preparing ? 'preparing' : 'active';
      record.startedAt ||= new Date(now()).toISOString();
      record.attempts++;
      record.retryAt = null;
      active.set(record.id, { controller, job, done: null });
      publish();

      const activeTask = active.get(record.id);
      activeTask.done = (async () => {
        try {
          await job.run(controller.signal, (progress) => updateProgress(record, progress, sample), record);
          await discard(record.id, job.connection, true);
          finish(record, 'completed');
        } catch (error) {
          if (checkpoints.has(record.id) && (stopped || job.interrupt)) {
            interrupt(record);
          } else if (controller.signal.aborted || error?.kind === 'cancelled') {
            await discard(record.id, job.connection);
            finish(record, 'cancelled');
          } else if (scheduleRetry(job, record, error)) {
            return;
          } else if (checkpoints.has(record.id) && transient(error, record)) {
            interrupt(record, publicTransferError(error, record.direction));
          } else {
            logFailure(record.id, error);
            if (checkpoints.has(record.id) && (error?.kind === 'authentication' || error?.status === 401
                || error?.kind === 'size_limit' || error?.apiCode === 'SESSION_BUSY')) {
              interrupt(record, publicTransferError(error, record.direction));
              if (error?.kind === 'authentication' || error?.status === 401) onRequestFailure(job.connection, error);
              return;
            }
            if (checkpoints.has(record.id)) await discard(record.id, job.connection);
            if (!dragCompletions.has(record.id) && (transient(error, record)
                || (error?.status === 500 && error.apiCode !== 'INSUFFICIENT_STORAGE'))) {
              failedJobs.set(record.id, job);
            }
            finish(record, 'failed', publicTransferError(error, record.direction));
            if (error?.kind === 'authentication' || error?.status === 401) {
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

  function transient(error, record) {
    return error?.apiCode === 'SESSION_BUSY' || [429, 502, 503, 504].includes(error?.status)
      || ((record.direction === 'download' || checkpoints.has(record.id))
        && ['connection', 'connection_changed', 'timeout'].includes(error?.kind));
  }

  function scheduleRetry(job, record, error) {
    const settings = getSettings();
    const retries = record.attempts - (job.initialAttempts || 0);
    if (!transient(error, record) || retries > settings.retries || getConnection() !== job.connection) return false;
    record.status = 'queued';
    record.retryAt = new Date(now() + settings.retryDelay * 1000).toISOString();
    record.transferredBytes = checkpoints.get(record.id)?.offset || 0;
    record.speedBytesPerSecond = null;
    const timer = setTimeout(() => {
      waiting.delete(record.id);
      queue.push(job);
      pump();
    }, settings.retryDelay * 1000);
    waiting.set(record.id, timer);
    return true;
  }

  function enqueue(fields, connection, run, onFinish, onPrepared) {
    const record = createRecord(fields);
    if (onFinish) dragCompletions.set(record.id, onFinish);
    if (onPrepared) preparations.set(record.id, onPrepared);
    queue.push({ id: record.id, connection, run: (signal, reportProgress, current) => {
      if (getConnection() !== connection) {
        const error = new Error('The server connection changed.');
        error.kind = 'connection_changed';
        throw error;
      }
      return run(signal, reportProgress, current);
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

  async function startUpload(directoryPath, connection) {
    if (!dialog) throw new Error('The system file dialog is unavailable.');
    const window = getMainWindow();
    const selection = await dialog.showOpenDialog(window, {
      title: t('Choose files to upload'),
      properties: ['openFile', 'multiSelections']
    });
    if (selection.canceled || !selection.filePaths.length) {
      return { cancelled: true, transferIds: [] };
    }

    return uploadFiles(selection.filePaths, directoryPath, connection);
  }

  function renamed(name, index) {
    const extension = osPath.extname(name);
    return `${osPath.basename(name, extension)} (${index})${extension}`;
  }

  async function resolveConflict(name, location, signal) {
    let policy = getSettings().collision;
    if (policy === 'ask') {
      const { response } = await dialog.showMessageBox(getMainWindow(), {
        type: 'warning', title: t('File already exists'), message: name,
        detail: location, buttons: [t('Skip'), t('Rename'), t('Overwrite…')], defaultId: 0, cancelId: 0
      });
      policy = ['skip', 'rename', 'overwrite'][response];
    }
    if (policy === 'overwrite') {
      const { response } = await dialog.showMessageBox(getMainWindow(), {
        type: 'warning', title: t('Confirm overwrite'), message: t('Replace {name}?', { name }),
        detail: location, buttons: [t('Cancel'), t('Overwrite')], defaultId: 0, cancelId: 0
      });
      if (response !== 1) policy = 'skip';
    }
    if (signal.aborted || !policy || policy === 'skip') throw Object.assign(new Error(), { kind: 'cancelled' });
    return policy;
  }

  async function uploadFiles(filePaths, directoryPath, connection) {
    const transferIds = [];
    for (const localPath of filePaths) {
      const name = osPath.basename(localPath);
      const fields = {
        direction: 'upload',
        localPath,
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
      const record = enqueue(fields, connection, async (signal, onProgress, current) => {
        const settings = getSettings();
        const limit = Math.min(settings.maxUploadBytes || Infinity, getServerLimit() || Infinity);
        if (stat.size > limit) {
          throw Object.assign(new Error(t('File exceeds the upload limit of {limit} bytes.', { limit })), { kind: 'size_limit' });
        }
        const previous = checkpoints.get(current.id);
        let remoteName = previous ? osPath.posix.basename(previous.serverPath) : name;
        let overwrite = previous?.overwrite || false;
        let renameIndex = 0;
        while (true) {
          current.serverPath = serverChildPath(directoryPath, remoteName);
          current.name = remoteName;
          current.destinationPath = current.serverPath;
          try {
            if (journal && connection.resumable) {
              const resume = checkpoints.get(current.id)
                || newResume(connection, 'upload', localPath, current.serverPath, stat.size);
              resume.id = current.id;
              resume.overwrite = overwrite;
              await uploadResumable({ connection, resume, signal, onProgress,
                checkpoint: () => checkpoint(current, resume), bytesPerSecond: settings.uploadRate });
              return;
            }
            await uploadFile({
              baseUrl: connection.url, token: connection.token, localPath, directoryPath,
              remoteName, overwrite, bytesPerSecond: settings.uploadRate,
              maxUploadBytes: Number.isFinite(limit) ? limit : 0, signal, onProgress
            });
            return;
          } catch (error) {
            if (error.status !== 409 || error.apiCode === 'SESSION_BUSY' || checkpoints.has(current.id)
                || overwrite || renameIndex >= 100 || signal.aborted) throw error;
            const policy = renameIndex ? 'rename' : await resolveConflict(name, current.serverPath, signal);
            overwrite = policy === 'overwrite';
            if (!overwrite) remoteName = renamed(name, ++renameIndex);
            current.transferredBytes = 0;
            current.speedBytesPerSecond = null;
          }
        }
      });
      transferIds.push(record.id);
    }
    return { cancelled: false, transferIds };
  }

  async function downloadToFile(filePath, localPath, connection, size, signal, onProgress, record, overwrite) {
    const resume = record && journal && connection.resumable
      ? checkpoints.get(record.id) || newResume(connection, 'download', record.destinationPath, filePath, size)
      : undefined;
    if (resume) {
      resume.id = record.id;
      resume.partial = localPath;
      resume.overwrite = overwrite;
      if (resume.size !== size) throw Object.assign(new Error(), { kind: 'changed' });
    }
    const result = await downloadFile({
      baseUrl: connection.url,
      token: connection.token,
      filePath,
      localPath,
      bytesPerSecond: getSettings().downloadRate,
      resume,
      checkpoint: resume ? () => checkpoint(record, resume) : undefined,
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

  async function publishDownload(temporaryPath, destination, overwrite) {
    if (overwrite) return fileSystem.rename(temporaryPath, destination);
    try {
      await fileSystem.link(temporaryPath, destination);
    } catch (error) {
      if (!['EPERM', 'ENOTSUP', 'EOPNOTSUPP'].includes(error.code)) throw error;
      await fileSystem.copyFile(temporaryPath, destination, constants.COPYFILE_EXCL);
    }
    await fileSystem.rm(temporaryPath, { force: true });
  }

  function prepareDragFile(filePath, localPath, connection) {
    const { promise: done, resolve } = Promise.withResolvers();
    const record = enqueue({
      direction: 'download', name: osPath.posix.basename(filePath), serverPath: filePath, localPath, preparing: true
    }, connection, async (signal, onProgress) => {
      const info = await statObject({ baseUrl: connection.url, token: connection.token, filePath, signal });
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
      const fields = { direction: 'download', name, serverPath: filePath, preparing: true };
      const prepared = Promise.withResolvers();
      let saveSelection;
      const record = enqueue(fields, connection, async (signal, onProgress, current) => {
        const info = await statObject({ baseUrl: connection.url, token: connection.token, filePath, signal });
        if (info.type !== 'file') throw Object.assign(new Error('Not a file'), { kind: 'api', status: 400 });
        current.totalBytes = info.size;
        if (signal.aborted) throw Object.assign(new Error(), { kind: 'cancelled' });
        if (!saveSelection) {
          const defaultPath = osPath.join(getSettings().downloadDirectory || getDownloadsPath(), safeDownloadName(name));
          saveSelection = await dialog.showSaveDialog(getMainWindow(), { title: t('Save {name}', { name }), defaultPath });
        }
        if (signal.aborted || saveSelection.canceled || !saveSelection.filePath) {
          throw Object.assign(new Error(), { kind: 'cancelled' });
        }
        let destination = saveSelection.filePath;
        let overwrite = false;
        const exists = async file => {
          try {
            const stat = await fileSystem.lstat(file);
            if (!stat.isFile()) throw Object.assign(new Error(), { status: 409 });
            return true;
          } catch (error) {
            if (error.code === 'ENOENT') return false;
            throw error;
          }
        };
        const existing = checkpoints.get(current.id);
        if (existing) {
          destination = existing.localPath;
          overwrite = existing.overwrite;
          if (!overwrite && await exists(destination)) throw Object.assign(new Error(), { status: 409 });
        } else if (await exists(destination)) {
          const policy = await resolveConflict(osPath.basename(destination), destination, signal);
          overwrite = policy === 'overwrite';
          if (!overwrite) {
            let index = 0;
            do {
              destination = osPath.join(osPath.dirname(saveSelection.filePath),
                renamed(osPath.basename(saveSelection.filePath), ++index));
            } while (await exists(destination));
          }
        }
        if (signal.aborted) throw Object.assign(new Error(), { kind: 'cancelled' });
        current.name = osPath.basename(destination);
        current.destinationPath = destination;
        current.status = 'active';
        preparations.get(current.id)?.();
        preparations.delete(current.id);
        const temporaryPath = osPath.join(
          osPath.dirname(destination), `.${current.id}.partial`
        );
        try {
          await downloadToFile(filePath, temporaryPath, connection, info.size, signal, onProgress, current, overwrite);
          await publishDownload(temporaryPath, destination, overwrite);
        } catch (error) {
          if (checkpoints.has(current.id)) throw error;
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
      }, undefined, prepared.resolve);
      transferIds.push(record.id);
      await prepared.promise;
      if (stopped || getConnection() !== connection) break;
    }
    return { cancelled: false, transferIds };
  }

  async function cancel(id) {
    const record = records.get(id);
    if (record?.status === 'interrupted') {
      await discard(id, getConnection());
      finish(record, 'cancelled');
      publish();
      return { cancelled: true, status: record.status };
    }
    if (!record || !['queued', 'preparing', 'active'].includes(record.status)) {
      return { cancelled: false, status: record?.status || 'missing' };
    }
    if (record.status === 'queued') {
      clearTimeout(waiting.get(id));
      waiting.delete(id);
      const index = queue.findIndex(job => job.id === id);
      if (index >= 0) queue.splice(index, 1);
      record.retryAt = null;
      await discard(id, getConnection());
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
    for (const timer of waiting.values()) clearTimeout(timer);
    waiting.clear();
    queue.length = 0;
    for (const record of records.values()) {
      if (record.status === 'queued') {
        if (checkpoints.has(record.id)) interrupt(record);
        else finish(record, 'cancelled');
      }
    }
    const tasks = [...active.values()];
    for (const task of tasks) {
      task.job.interrupt = true;
      task.controller.abort();
    }
    await Promise.all(tasks.map((task) => task.done));
    failedJobs.clear();
    publish();
  }

  async function stop() {
    stopped = true;
    await cancelAll();
  }

  function clearCompleted() {
    return clearHistory(undefined, true);
  }

  function resume(id) {
    const record = records.get(id);
    const entry = checkpoints.get(id);
    const connection = getConnection();
    if (stopped || record?.status !== 'interrupted' || !connection?.resumable || entry?.url !== connection.url) return false;
    const run = async (signal, onProgress) => {
      const settings = getSettings();
      if (entry.direction === 'upload') {
        const limit = Math.min(settings.maxUploadBytes || Infinity, getServerLimit() || Infinity);
        if (entry.size > limit) {
          throw Object.assign(new Error(t('File exceeds the upload limit of {limit} bytes.', { limit })), { kind: 'size_limit' });
        }
        await uploadResumable({ connection, resume: entry, signal, onProgress,
          checkpoint: () => checkpoint(record, entry), bytesPerSecond: settings.uploadRate });
      } else {
        const info = await statObject({ baseUrl: connection.url, token: connection.token, filePath: entry.serverPath, signal });
        if (info.type !== 'file' || info.size !== entry.size) throw Object.assign(new Error(), { kind: 'changed' });
        if (entry.overwrite) {
          const { response } = await dialog.showMessageBox(getMainWindow(), {
            type: 'warning', title: t('Confirm overwrite'), message: t('Replace {name}?', { name: record.name }),
            detail: entry.localPath, buttons: [t('Cancel'), t('Overwrite')], defaultId: 0, cancelId: 0
          });
          if (response !== 1 || signal.aborted) throw Object.assign(new Error(), { kind: 'cancelled' });
        }
        await downloadToFile(entry.serverPath, entry.partial, connection, entry.size, signal, onProgress, record, entry.overwrite);
        await publishDownload(entry.partial, entry.localPath, entry.overwrite);
      }
    };
    record.status = 'queued';
    record.preparing = true;
    record.error = null;
    record.startedAt = null;
    queue.push({ id, connection, run, initialAttempts: record.attempts });
    pump();
    publish();
    return true;
  }

  function retry(id) {
    const job = failedJobs.get(id);
    const record = records.get(id);
    if (!job || !record || job.connection !== getConnection() || stopped) return false;
    failedJobs.delete(id);
    Object.assign(record, { status: 'queued', attempts: 0, error: null, transferredBytes: 0,
      startedAt: null, finishedAt: null, retryAt: null });
    queue.push(job);
    publish();
    pump();
    return true;
  }

  function clearHistory(id, completedOnly = false) {
    for (const [key, record] of records) {
      if ((!id || key === id) && (record.status === 'completed'
          || (!completedOnly && ['cancelled', 'failed'].includes(record.status)))) {
        records.delete(key);
        failedJobs.delete(key);
      }
    }
    publish();
    return snapshot();
  }

  function applySettings() {
    pruneHistory();
    pump();
    publish();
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
    clearHistory,
    retry,
    resume,
    applySettings,
    stop
  });
}

module.exports = {
  createTransferManager,
  publicTransferError,
  safeDownloadName,
  MAX_CONCURRENT_TRANSFERS
};
