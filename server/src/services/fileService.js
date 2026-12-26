const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { TextDecoder } = require('node:util');
const { HttpError } = require('../lib/errors');
const { resolveSafePath, PathAccessError, PRIVATE_FOLDER, isPrivateFile, protectAncestors } = require('../lib/fsGuard');

const MAX_TEXT_FILE_BYTES = 1024 * 1024;
const MAX_IMAGE_PREVIEW_BYTES = 8 * 1024 * 1024;
const IMAGE_TYPES = Object.freeze({
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.svg': 'image/svg+xml'
});
const textFileLocks = new Map();

function normalizeApiPath(input, rootDir = null, { required = true } = {}) {
  if (input === undefined && !required) return '/';
  if (typeof input !== 'string' || input.trim() === '') {
    throw new HttpError(400, 'Параметр path должен быть непустой строкой.');
  }

  const normalized = input.replace(/\\/g, '/');
  if (normalized.includes('\0') || /^[A-Za-z]:\//.test(normalized) || normalized.startsWith('//')) {
    throw new HttpError(403, 'Путь находится вне рабочей директории.');
  }
  if (rootDir && normalized.startsWith('/') && normalized !== '/') {
    const absoluteCandidate = path.resolve(normalized);
    const root = path.resolve(rootDir);
    const relativeToRoot = path.relative(root, absoluteCandidate);
    const isOutside = relativeToRoot === '..' || relativeToRoot.startsWith(`..${path.sep}`) || path.isAbsolute(relativeToRoot);
    if (isOutside && fsSync.existsSync(absoluteCandidate)) {
      throw new HttpError(403, 'Путь находится вне рабочей директории.');
    }
  }

  const relative = normalized === '/' ? '.' : normalized.replace(/^\/+/, '');
  return relative;
}

function displayPath(rootDir, target) {
  const relative = path.relative(path.resolve(rootDir), target);
  if (!relative) return '/';
  return `/${relative.replace(/\\/g, '/')}`;
}

function resolveTarget(rootDir, input, options = {}) {
  const relative = normalizeApiPath(input, rootDir, options.normalizeOptions);
  try {
    return resolveSafePath(rootDir, relative, options.guardOptions);
  } catch (error) {
    if (error instanceof PathAccessError) throw new HttpError(403, error.message);
    if (error?.code === 'ENOENT') throw new HttpError(404, 'Объект не найден.');
    throw error;
  }
}

function mapFsError(error, missingMessage = 'Объект не найден.') {
  if (error instanceof HttpError) return error;
  if (error instanceof PathAccessError || error?.code === 'ELOOP') {
    return new HttpError(403, 'Символические ссылки для этой операции запрещены.');
  }
  if (error?.code === 'ENOSPC' || error?.code === 'EDQUOT') {
    return new HttpError(500, 'На сервере недостаточно места для сохранения файла.', 'INSUFFICIENT_STORAGE');
  }
  if (error?.code === 'ENOENT') return new HttpError(404, missingMessage);
  if (error?.code === 'EACCES' || error?.code === 'EPERM') return new HttpError(403, 'Нет доступа к файловому объекту.');
  if (error?.code === 'EEXIST') return new HttpError(409, 'Объект уже существует.');
  if (error?.code === 'ENOTEMPTY' || error?.code === 'EISDIR') return new HttpError(409, 'Для удаления непустой директории требуется recursive=true.');
  if (error?.code === 'ENOTDIR') return new HttpError(409, 'Ожидалась директория.');
  return new HttpError(500);
}

function resolveContentTarget(rootDir, input) {
  const target = resolveTarget(rootDir, input, {
    guardOptions: { allowMissing: false, allowRoot: false }
  });
  const root = fsSync.realpathSync.native(path.resolve(rootDir));
  let current = root;
  const relative = path.relative(root, target);
  for (const component of relative.split(path.sep).filter(Boolean)) {
    current = path.join(current, component);
    const stat = fsSync.lstatSync(current);
    if (stat.isSymbolicLink()) {
      throw new HttpError(403, 'Символические ссылки для этой операции запрещены.');
    }
  }
  return target;
}

async function openRegularFile(rootDir, input) {
  let target;
  try {
    target = resolveContentTarget(rootDir, input);
  } catch (error) {
    throw mapFsError(error);
  }
  let initialStat;
  try {
    initialStat = await fs.lstat(target);
  } catch (error) {
    throw mapFsError(error);
  }
  if (initialStat.isSymbolicLink()) {
    throw new HttpError(403, 'Символические ссылки для этой операции запрещены.');
  }
  if (!initialStat.isFile()) {
    throw new HttpError(409, 'Можно открывать только обычные файлы.');
  }

  let handle;
  try {
    const flags = fsSync.constants.O_RDONLY
      | (fsSync.constants.O_NOFOLLOW || 0)
      | (fsSync.constants.O_NONBLOCK || 0);
    handle = await fs.open(target, flags);
    const openedStat = await handle.stat();
    if (!openedStat.isFile()
        || openedStat.dev !== initialStat.dev
        || openedStat.ino !== initialStat.ino) {
      throw new HttpError(409, 'Файл изменился во время открытия. Повторите попытку.');
    }
    return { target, handle, stat: openedStat };
  } catch (error) {
    if (handle) await handle.close().catch(() => {});
    throw mapFsError(error);
  }
}

async function readHandleBounded(handle, maxBytes) {
  const stream = handle.createReadStream({
    autoClose: false,
    highWaterMark: 64 * 1024,
    start: 0
  });
  const chunks = [];
  let size = 0;
  try {
    for await (const chunk of stream) {
      size += chunk.length;
      if (size > maxBytes) {
        stream.destroy();
        throw new HttpError(413, 'Файл превышает допустимый размер.', 'FILE_TOO_LARGE');
      }
      chunks.push(chunk);
    }
  } catch (error) {
    stream.destroy();
    throw mapFsError(error);
  }
  return Buffer.concat(chunks, size);
}

function textVersion(bytes) {
  return `"sha256:${createHash('sha256').update(bytes).digest('hex')}"`;
}

function containsBinaryControls(bytes) {
  return bytes.some((byte) => byte === 0 || byte < 0x09
    || byte === 0x0b || byte === 0x0c
    || byte > 0x0d && byte < 0x20 || byte === 0x7f);
}

function decodeUtf8Text(bytes) {
  const unsupportedBom = bytes.subarray(0, 4).equals(Buffer.from([0x00, 0x00, 0xfe, 0xff]))
    || bytes.subarray(0, 4).equals(Buffer.from([0xff, 0xfe, 0x00, 0x00]))
    || bytes.subarray(0, 2).equals(Buffer.from([0xfe, 0xff]))
    || bytes.subarray(0, 2).equals(Buffer.from([0xff, 0xfe]));
  if (unsupportedBom) {
    throw new HttpError(400, 'Поддерживается только кодировка UTF-8.', 'UNSUPPORTED_ENCODING');
  }
  if (containsBinaryControls(bytes)) {
    throw new HttpError(400, 'Файл содержит бинарные данные и не может быть открыт как текст.', 'BINARY_FILE');
  }
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new HttpError(400, 'Файл не закодирован в UTF-8.', 'UNSUPPORTED_ENCODING');
  }
}

async function readTextRecord(rootDir, input) {
  const { target, handle, stat } = await openRegularFile(rootDir, input);
  try {
    const bytes = await readHandleBounded(handle, MAX_TEXT_FILE_BYTES);
    const content = decodeUtf8Text(bytes);
    return {
      target,
      bytes,
      content,
      version: textVersion(bytes),
      size: bytes.length,
      stat
    };
  } finally {
    await handle.close();
  }
}

async function withTextFileLock(target, operation) {
  const previous = textFileLocks.get(target) || Promise.resolve();
  let release;
  const current = new Promise((resolve) => { release = resolve; });
  textFileLocks.set(target, current);
  await previous;
  try {
    return await operation();
  } finally {
    release();
    if (textFileLocks.get(target) === current) textFileLocks.delete(target);
  }
}

async function readTextFile(rootDir, input) {
  try {
    const record = await readTextRecord(rootDir, input);
    let writable = true;
    try {
      await fs.access(record.target, fsSync.constants.W_OK);
    } catch (error) {
      if (error?.code === 'EACCES' || error?.code === 'EPERM') writable = false;
      else throw error;
    }
    return {
      path: displayPath(rootDir, record.target),
      name: path.basename(record.target),
      content: record.content,
      version: record.version,
      size: record.size,
      writable
    };
  } catch (error) {
    throw mapFsError(error);
  }
}

async function writeTextFile(rootDir, input, content, expectedVersion) {
  if (typeof content !== 'string') {
    throw new HttpError(400, 'Содержимое файла должно быть текстом.');
  }
  const bytes = Buffer.from(content, 'utf8');
  if (bytes.length > MAX_TEXT_FILE_BYTES) {
    throw new HttpError(413, 'Текстовый файл превышает допустимый размер.', 'FILE_TOO_LARGE');
  }
  if (containsBinaryControls(bytes)) {
    throw new HttpError(400, 'Содержимое содержит бинарные данные.', 'BINARY_FILE');
  }
  if (typeof expectedVersion !== 'string' || !/^"sha256:[a-f0-9]{64}"$/.test(expectedVersion)) {
    throw new HttpError(400, 'Не указана корректная исходная версия файла.');
  }

  let target;
  try {
    target = resolveContentTarget(rootDir, input);
  } catch (error) {
    throw mapFsError(error);
  }

  return withTextFileLock(target, async () => {
    let current;
    try {
      current = await readTextRecord(rootDir, input);
      await fs.access(target, fsSync.constants.W_OK);
    } catch (error) {
      throw mapFsError(error);
    }
    if (current.version !== expectedVersion) {
      throw new HttpError(409, 'Файл изменился на сервере. Загрузите актуальную версию перед сохранением.', 'FILE_CHANGED');
    }

    const temporaryPath = path.join(path.dirname(target), `.serverfilehub-${randomUUID()}.tmp`);
    let handle;
    let temporaryExists = false;
    try {
      handle = await fs.open(temporaryPath, 'wx', current.stat.mode & 0o777);
      temporaryExists = true;
      await handle.writeFile(bytes);
      await handle.sync();
      await handle.close();
      handle = null;

      const latest = await readTextRecord(rootDir, input);
      if (latest.version !== expectedVersion) {
        throw new HttpError(409, 'Файл изменился на сервере. Загрузите актуальную версию перед сохранением.', 'FILE_CHANGED');
      }
      resolveContentTarget(rootDir, input);
      await fs.rename(temporaryPath, target);
      temporaryExists = false;
    } catch (error) {
      if (handle) await handle.close().catch(() => {});
      if (temporaryExists) await fs.unlink(temporaryPath).catch(() => {});
      throw mapFsError(error);
    }

    try {
      const saved = await readTextRecord(rootDir, input);
      return {
        path: displayPath(rootDir, saved.target),
        version: saved.version,
        size: saved.size
      };
    } catch (error) {
      throw mapFsError(error);
    }
  });
}

async function readImagePreview(rootDir, input) {
  const mimeType = IMAGE_TYPES[path.extname(String(input)).toLowerCase()];
  if (!mimeType) throw new HttpError(400, 'Этот формат изображения не поддерживается.');
  const { target, handle, stat } = await openRegularFile(rootDir, input);
  try {
    if (stat.size > MAX_IMAGE_PREVIEW_BYTES) {
      throw new HttpError(413, 'Изображение превышает допустимый размер предварительного просмотра.', 'FILE_TOO_LARGE');
    }
    const data = await readHandleBounded(handle, MAX_IMAGE_PREVIEW_BYTES);
    return {
      path: displayPath(rootDir, target),
      name: path.basename(target),
      mimeType,
      size: data.length,
      data
    };
  } catch (error) {
    throw mapFsError(error);
  } finally {
    await handle.close();
  }
}

async function lstatSafe(rootDir, input, options = {}) {
  const target = resolveTarget(rootDir, input, {
    guardOptions: { allowRoot: options.allowRoot, allowMissing: options.allowMissing }
  });
  try {
    return { target, stat: await fs.lstat(target) };
  } catch (error) {
    throw mapFsError(error);
  }
}

function itemInfo(name, stat) {
  let type = 'file';
  if (stat.isDirectory()) type = 'directory';
  else if (stat.isSymbolicLink()) type = 'symlink';

  return {
    name,
    type,
    size: type === 'directory' ? null : stat.size,
    modifiedAt: stat.mtime.toISOString(),
    createdAt: stat.birthtime.toISOString(),
    extension: type === 'file' ? path.extname(name) || null : null
  };
}

async function listDirectory(rootDir, input = '/') {
  const { target, stat } = await lstatSafe(rootDir, input, { allowMissing: false, allowRoot: true });
  if (!stat.isDirectory() || stat.isSymbolicLink()) {
    throw new HttpError(404, 'Указанный путь не является директорией.');
  }

  let entries;
  try {
    entries = await fs.readdir(target, { withFileTypes: true });
  } catch (error) {
    throw mapFsError(error);
  }

  const items = [];
  for (const entry of entries) {
    if (entry.name.toLowerCase() === PRIVATE_FOLDER) continue;
    if (isPrivateFile(path.join(target, entry.name))) continue;
    let entryStat;
    try {
      entryStat = await fs.lstat(path.join(target, entry.name));
    } catch (error) {
      if (['EACCES', 'EPERM', 'ENOENT'].includes(error.code)) continue;
      throw mapFsError(error, 'Не удалось прочитать файловый объект.');
    }
    const info = itemInfo(entry.name, entryStat);
    delete info.createdAt;
    delete info.extension;
    if (entryStat.isDirectory()) {
      info.extension = null;
    } else if (entryStat.isFile()) {
      info.extension = path.extname(entry.name) || null;
    } else {
      info.extension = null;
    }
    items.push(info);
  }

  items.sort((a, b) => {
    if (a.type !== b.type) {
      if (a.type === 'directory') return -1;
      if (b.type === 'directory') return 1;
    }
    return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
  });

  return { path: displayPath(rootDir, target), items };
}

async function statObject(rootDir, input) {
  const { target, stat } = await lstatSafe(rootDir, input, { allowMissing: false, allowRoot: true });
  const info = itemInfo(path.basename(target), stat);
  if (stat.isDirectory()) info.size = null;
  return info;
}

async function createDirectory(rootDir, input) {
  const target = resolveTarget(rootDir, input, { guardOptions: { allowMissing: true, allowRoot: false } });
  try {
    await fs.lstat(target);
    throw new HttpError(409, 'Папка или объект уже существует.');
  } catch (error) {
    if (error instanceof HttpError) throw error;
    if (error.code !== 'ENOENT') throw mapFsError(error);
  }

  try {
    await fs.mkdir(target);
  } catch (error) {
    throw mapFsError(error);
  }
  return { path: displayPath(rootDir, target) };
}

async function createFile(rootDir, input) {
  const target = resolveTarget(rootDir, input, { guardOptions: { allowMissing: true, allowRoot: false } });
  let handle;
  try {
    handle = await fs.open(target, 'wx');
  } catch (error) {
    throw mapFsError(error);
  }
  try {
    await handle.close();
  } finally {
    // The exclusive open is the only operation that may create the file.
  }
  return { path: displayPath(rootDir, target) };
}

function validateNewName(newName) {
  if (typeof newName !== 'string' || newName.trim() === '') {
    throw new HttpError(400, 'newName должен быть непустым именем.');
  }
  if (newName.includes('/') || newName.includes('\\') || newName === '.' || newName === '..' || newName.includes('\0')) {
    throw new HttpError(400, 'newName должен быть только именем и не может содержать путь или "..".');
  }
  return newName;
}

const reservedDestinations = new Set();

async function ensureDestinationFree(destination) {
  try {
    await fs.lstat(destination);
    throw new HttpError(409, 'Объект назначения уже существует.');
  } catch (error) {
    if (error.code !== 'ENOENT') throw mapFsError(error);
  }
}

async function withDestination(destination, operation, overwrite = false) {
  const key = process.platform === 'win32' ? destination.toLowerCase() : destination;
  if (reservedDestinations.has(key)) throw new HttpError(409, 'Объект назначения занят.');
  reservedDestinations.add(key);
  try {
    if (overwrite) {
      const existing = await fs.lstat(destination);
      if (!existing.isFile()) throw new HttpError(409, 'Заменять можно только обычные файлы.');
    } else {
      await ensureDestinationFree(destination);
    }
    return await operation();
  } finally {
    reservedDestinations.delete(key);
  }
}

async function renameObject(rootDir, input, newName) {
  const name = validateNewName(newName);
  const { target, stat } = await lstatSafe(rootDir, input, { allowMissing: false, allowRoot: false });

  const destination = path.join(path.dirname(target), name);
  try {
    if (stat.isDirectory()) protectAncestors(target);
    resolveSafePath(rootDir, destination, { allowMissing: true, allowRoot: false });
  } catch (error) {
    if (error instanceof PathAccessError) throw new HttpError(403, error.message);
    throw error;
  }

  try {
    await withDestination(destination, async () => {
      if (stat.isFile() && process.platform !== 'win32') {
        await fs.link(target, destination);
        await fs.unlink(target);
      } else {
        await fs.rename(target, destination);
      }
    });
  } catch (error) {
    throw mapFsError(error);
  }
  return { path: displayPath(rootDir, destination) };
}

async function deleteTree(rootDir, target) {
  resolveSafePath(rootDir, target, { allowMissing: false, allowRoot: false });
  const stat = await fs.lstat(target);
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    await fs.unlink(target);
    return;
  }
  const entries = await fs.readdir(target);
  for (const name of entries) {
    await deleteTree(rootDir, path.join(target, name));
  }
  await fs.rmdir(target);
}

async function deleteObject(rootDir, input, recursive = false) {
  const { target, stat } = await lstatSafe(rootDir, input, { allowMissing: false, allowRoot: false });

  if (stat.isSymbolicLink() || stat.isFile()) {
    try {
      await fs.unlink(target);
    } catch (error) {
      throw mapFsError(error);
    }
    return { path: displayPath(rootDir, target), deleted: true };
  }
  if (!stat.isDirectory()) throw new HttpError(409, 'Неподдерживаемый тип файлового объекта.');

  let entries;
  try {
    protectAncestors(target);
    entries = await fs.readdir(target);
  } catch (error) {
    throw mapFsError(error);
  }
  if (entries.length && !recursive) {
    throw new HttpError(409, 'Директория не пустая. Для рекурсивного удаления требуется recursive=true.');
  }
  if (!recursive) {
    try {
      await fs.rmdir(target);
    } catch (error) {
      throw mapFsError(error);
    }
  } else {
    try {
      await deleteTree(rootDir, target);
    } catch (error) {
      throw mapFsError(error);
    }
  }
  return { path: displayPath(rootDir, target), deleted: true };
}

module.exports = {
  openRegularFile,
  itemInfo,
  mapFsError,
  normalizeApiPath,
  displayPath,
  listDirectory,
  statObject,
  createDirectory,
  createFile,
  renameObject,
  ensureDestinationFree,
  withDestination,
  deleteObject,
  readTextFile,
  writeTextFile,
  readImagePreview,
  MAX_TEXT_FILE_BYTES,
  MAX_IMAGE_PREVIEW_BYTES
};
