const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { pipeline } = require('node:stream/promises');
const { randomUUID } = require('node:crypto');
const { Formidable: IncomingForm } = require('formidable');
const { HttpError } = require('../lib/errors');
const { resolveSafePath, PathAccessError, protectAncestors } = require('../lib/fsGuard');
const { normalizeApiPath, ensureDestinationFree, withDestination, openRegularFile } = require('./fileService');

function mapFsError(error, missingMessage = 'Объект не найден.') {
  if (error instanceof HttpError) return error;
  if (error instanceof PathAccessError) return new HttpError(403, error.message);
  if (error?.code === 'ENOENT') return new HttpError(404, missingMessage);
  if (error?.code === 'EACCES' || error?.code === 'EPERM') return new HttpError(403, 'Нет доступа к файловому объекту.');
  if (error?.code === 'EEXIST') return new HttpError(409, 'Объект уже существует.');
  if (error?.code === 'ENOTEMPTY') return new HttpError(409, 'Директория не пустая.');
  if (error?.code === 'ENOSPC') {
    return new HttpError(413, 'Недостаточно места для выполнения операции.', 'INSUFFICIENT_STORAGE');
  }
  if (error?.code === 'EXDEV') return error;
  return new HttpError(500);
}

function resolveTarget(rootDir, input, options = {}) {
  try {
    const relative = normalizeApiPath(input, rootDir);
    return resolveSafePath(rootDir, relative, options);
  } catch (error) {
    if (error instanceof PathAccessError) throw new HttpError(403, error.message);
    if (error?.code === 'ENOENT') throw new HttpError(404, 'Объект не найден.');
    throw error;
  }
}

function displayPath(rootDir, target) {
  const relative = path.relative(path.resolve(rootDir), target);
  return relative ? `/${relative.replace(/\\/g, '/')}` : '/';
}

function validateName(name) {
  if (typeof name !== 'string' || name.trim() === '' || name === '.' || name === '..') {
    throw new HttpError(400, 'Некорректное имя файла.');
  }
  if (name.includes('/') || name.includes('\\') || name.includes('\0')) {
    throw new HttpError(400, 'Имя файла должно быть без пути.');
  }
  if (/[\u0000-\u001f\u007f]/.test(name)) {
    throw new HttpError(400, 'Имя файла содержит недопустимые символы.');
  }
  return name;
}

function parseFormidable(req, uploadDir, maxFileSize) {
  return new Promise((resolve, reject) => {
    const form = new IncomingForm({
      multiples: false,
      maxFiles: 1,
      maxFields: 10,
      maxFieldsSize: 64 * 1024,
      maxFileSize,
      keepExtensions: true,
      uploadDir
    });
    form.parse(req, (error, fields, files) => {
      if (error) {
        reject(error);
        return;
      }
      resolve(files.file?.[0] ?? files.file);
    });
  });
}

async function uploadFile(rootDir, directoryInput, req, maxUploadSize = 10737418240, overwrite = false) {
  const targetDir = resolveTarget(rootDir, directoryInput, { allowRoot: true, allowMissing: false });
  let directoryStat;
  try {
    directoryStat = await fsp.lstat(targetDir);
  } catch (error) {
    throw mapFsError(error);
  }
  if (!directoryStat.isDirectory() || directoryStat.isSymbolicLink()) {
    throw new HttpError(404, 'Каталог назначения не найден.');
  }

  const tempDir = await fsp.mkdtemp(path.join(rootDir, '.server-file-hub-upload-'));
  let tempFile = null;
  let responseSent = false;
  try {
    const file = await parseFormidable(req, tempDir, maxUploadSize);
    if (!file) throw new HttpError(400, 'Файл не найден в multipart-запросе.');
    tempFile = file.filepath;
    const name = validateName(file.originalFilename);
    const finalPath = resolveTarget(rootDir, path.join(directoryInput.replace(/^\/+/, ''), name), {
      allowRoot: false,
      allowMissing: true
    });

    const tempStat = await fsp.lstat(tempFile);
    if (tempStat.size > maxUploadSize) throw new HttpError(413, 'Размер файла превышает допустимый лимит.');

    try {
      await withDestination(finalPath, async () => {
        if (overwrite || process.platform === 'win32') {
          await fsp.rename(tempFile, finalPath);
          tempFile = null;
        } else {
          // On Ubuntu link fails atomically if the name was taken during upload.
          await fsp.link(tempFile, finalPath);
        }
      }, overwrite);
    } catch (error) {
      throw mapFsError(error);
    }
    responseSent = true;
    return { path: displayPath(rootDir, finalPath), size: tempStat.size };
  } catch (error) {
    const diskError = error?.code === 'ENOSPC' ? error : error?.cause;
    if (diskError?.code === 'ENOSPC') throw mapFsError(diskError);
    if (error?.code === 'ETOOBIG' || error?.code === 'LIMIT_FILE_SIZE' || error?.code === 1009 || error?.httpCode === 413) {
      throw new HttpError(413, 'Размер файла превышает допустимый лимит.');
    }
    if (error?.code === 'ECONNRESET' || error?.code === 'ABORT_ERR') {
      throw new HttpError(400, 'Передача файла была прервана.');
    }
    throw error;
  } finally {
    if (tempFile) await fsp.unlink(tempFile).catch(() => {});
    await fsp.rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }
}

function contentTypeForName(name) {
  const extension = path.extname(name).toLowerCase();
  const types = {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.json': 'application/json',
    '.txt': 'text/plain; charset=utf-8',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.pdf': 'application/pdf',
    '.zip': 'application/zip',
    '.jar': 'application/java-archive',
    '.mp3': 'audio/mpeg',
    '.mp4': 'video/mp4'
  };
  return types[extension] ?? 'application/octet-stream';
}

async function downloadFile(rootDir, input, req, res, next) {
  let opened;
  try {
    opened = await openRegularFile(rootDir, input);
  } catch (error) {
    if (error.status === 409) throw new HttpError(400, 'Скачивание директорий не поддерживается.');
    throw mapFsError(error);
  }
  const { target, handle, stat } = opened;
  const identity = await handle.stat({ bigint: true });
  const etag = '"' + [identity.dev, identity.ino, identity.size, identity.mtimeNs, identity.ctimeNs].join('-') + '"';
  res.set('Accept-Ranges', 'bytes');
  res.set('ETag', etag);
  if (req.get('if-match') && req.get('if-match') !== etag) {
    await handle.close();
    throw new HttpError(412);
  }
  const range = req.get('range');
  let start = 0;
  let end = stat.size - 1;
  if (range && (!req.get('if-range') || req.get('if-range') === etag)) {
    const match = /^bytes=(\d+)-(\d*)$/.exec(range);
    start = Number(match?.[1]);
    if (match?.[2]) end = Math.min(end, Number(match[2]));
    if (!Number.isSafeInteger(start) || start > end) {
      await handle.close();
      res.set('Content-Range', `bytes */${stat.size}`);
      throw new HttpError(416);
    }
    res.status(206).set('Content-Range', `bytes ${start}-${end}/${stat.size}`);
  }
  const name = path.basename(target);
  const fallback = name.replace(/[^\x20-\x7e]|["\\]/g, '_');
  const encoded = encodeURIComponent(name).replace(/['()*]/g, char =>
    '%' + char.charCodeAt(0).toString(16).toUpperCase());
  res.setHeader('Content-Type', contentTypeForName(name));
  res.setHeader('Content-Length', end - start + 1);
  res.setHeader('Content-Disposition', `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`);

  let stream;
  try {
    stream = handle.createReadStream(stat.size ? { start, end } : {});
  } catch (error) {
    await handle.close();
    throw mapFsError(error);
  }
  stream.on('error', (error) => {
    if (!res.headersSent) next(mapFsError(error));
    else res.destroy(error);
  });
  req.on('aborted', () => stream.destroy());
  res.on('close', () => {
    if (!res.writableFinished) stream.destroy();
  });

  try {
    await pipeline(stream, res);
  } catch (error) {
    if (error?.code !== 'ECONNRESET' && error?.code !== 'EPIPE' && !res.destroyed) {
      if (!res.headersSent) throw mapFsError(error);
      res.destroy(error);
    }
  }
}

function isInside(parent, candidate) {
  const relative = path.relative(parent, candidate);
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}

async function ensureObjectSafe(rootDir, sourceTarget) {
  const stat = await fsp.lstat(sourceTarget);
  if (stat.isSymbolicLink()) throw new HttpError(403, 'Символические ссылки не поддерживаются.');
  return stat;
}

async function copyFileExclusive(source, destination) {
  await fsp.copyFile(source, destination, fs.constants.COPYFILE_EXCL);
}

async function copyObjectRecursive(rootDir, destinationRoot, source, destination, onCreated) {
  resolveSafePath(rootDir, source, { allowRoot: false, allowMissing: false });
  resolveSafePath(destinationRoot, destination, { allowRoot: false, allowMissing: true });
  const stat = await ensureObjectSafe(rootDir, source);

  if (stat.isFile()) {
    await copyFileExclusive(source, destination);
    return;
  }
  if (!stat.isDirectory()) throw new HttpError(409, 'Неподдерживаемый тип объекта.');

  await fsp.mkdir(destination);
  onCreated?.();
  const entries = await fsp.readdir(source);
  for (const name of entries) {
    await copyObjectRecursive(rootDir, destinationRoot, path.join(source, name), path.join(destination, name));
  }
}

async function copyObject(rootDir, sourceInput, destinationInput, destinationRoot = rootDir) {
  const source = resolveTarget(rootDir, sourceInput, { allowRoot: false, allowMissing: false });
  const destination = resolveTarget(destinationRoot, destinationInput, { allowRoot: false, allowMissing: true });
  if (source === path.resolve(rootDir)) throw new HttpError(403, 'Копирование ROOT_DIR запрещено.');

  const sourceStat = await ensureObjectSafe(rootDir, source);
  if (sourceStat.isDirectory() && isInside(source, destination)) {
    throw new HttpError(409, 'Нельзя копировать директорию внутрь самой себя.');
  }

  await withDestination(destination, async () => {
    let created = false;
    try {
      await copyObjectRecursive(rootDir, destinationRoot, source, destination, () => { created = true; });
    } catch (error) {
      if (created) await fsp.rm(destination, { recursive: true, force: true }).catch(() => {});
      throw mapFsError(error);
    }
  });
  return { source: displayPath(rootDir, source), destination: displayPath(destinationRoot, destination) };
}

async function deleteOriginalTree(rootDir, target) {
  const stat = await fsp.lstat(target);
  if (stat.isSymbolicLink()) throw new HttpError(403, 'Символические ссылки не поддерживаются.');
  if (!stat.isDirectory()) {
    await fsp.unlink(target);
    return;
  }
  const entries = await fsp.readdir(target);
  for (const name of entries) {
    const child = path.join(target, name);
    resolveSafePath(rootDir, child, { allowRoot: false, allowMissing: false });
    await deleteOriginalTree(rootDir, child);
  }
  await fsp.rmdir(target);
}

async function moveObject(rootDir, sourceInput, destinationInput, destinationRoot = rootDir) {
  const source = resolveTarget(rootDir, sourceInput, { allowRoot: false, allowMissing: false });
  const destination = resolveTarget(destinationRoot, destinationInput, { allowRoot: false, allowMissing: true });
  if (source === path.resolve(rootDir)) throw new HttpError(403, 'Перемещение ROOT_DIR запрещено.');

  const sourceStat = await ensureObjectSafe(rootDir, source);
  if (sourceStat.isDirectory()) {
    try { protectAncestors(source); } catch (error) { throw mapFsError(error); }
  }
  if (sourceStat.isDirectory() && isInside(source, destination)) {
    throw new HttpError(409, 'Нельзя перемещать директорию внутрь самой себя.');
  }

  await withDestination(destination, () => moveToFreeDestination(rootDir, destinationRoot, source, destination, sourceStat));
  return { source: displayPath(rootDir, source), destination: displayPath(destinationRoot, destination) };
}

async function moveToFreeDestination(rootDir, destinationRoot, source, destination, sourceStat) {
  try {
    await fsp.rename(source, destination);
  } catch (error) {
    if (error.code !== 'EXDEV') throw mapFsError(error);

    const temp = path.join(path.dirname(destination), `.server-file-hub-move-${randomUUID()}`);
    try {
      await copyObjectRecursive(rootDir, destinationRoot, source, temp);
      const tempStat = await fsp.lstat(temp);
      if (tempStat.isDirectory() !== sourceStat.isDirectory() || tempStat.isSymbolicLink()) {
        throw new Error('Не удалось проверить результат копирования.');
      }
      await ensureDestinationFree(destination);
      await fsp.rename(temp, destination);
    } catch (copyError) {
      await fsp.rm(temp, { recursive: true, force: true }).catch(() => {});
      throw mapFsError(copyError);
    }

    try {
      await deleteOriginalTree(rootDir, source);
    } catch (deleteError) {
      // Удаление могло прерваться после удаления части файлов. Копия уже опубликована.
      throw new HttpError(
        mapFsError(deleteError).status,
        'Копия сохранена в месте назначения. Не удалось полностью удалить исходный объект.',
        'MOVE_SOURCE_CLEANUP_FAILED'
      );
    }
  }
}

module.exports = {
  uploadFile,
  downloadFile,
  copyObject,
  moveObject
};
