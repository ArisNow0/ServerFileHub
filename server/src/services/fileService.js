const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');
const { HttpError } = require('../lib/errors');
const { resolveSafePath, PathAccessError } = require('../lib/fsGuard');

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
  if (error?.code === 'ENOENT') return new HttpError(404, missingMessage);
  if (error?.code === 'EACCES' || error?.code === 'EPERM') return new HttpError(403, 'Нет доступа к файловому объекту.');
  if (error?.code === 'EEXIST') return new HttpError(409, 'Объект уже существует.');
  if (error?.code === 'ENOTEMPTY' || error?.code === 'EISDIR') return new HttpError(409, 'Для удаления непустой директории требуется recursive=true.');
  if (error?.code === 'ENOTDIR') return new HttpError(409, 'Ожидалась директория.');
  return new HttpError(500);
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
    let entryStat;
    try {
      entryStat = await fs.lstat(path.join(target, entry.name));
    } catch (error) {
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

async function renameObject(rootDir, input, newName) {
  const name = validateNewName(newName);
  const { target, stat } = await lstatSafe(rootDir, input, { allowMissing: false, allowRoot: false });

  const destination = path.join(path.dirname(target), name);
  try {
    resolveSafePath(rootDir, destination, { allowMissing: true, allowRoot: false });
  } catch (error) {
    if (error instanceof PathAccessError) throw new HttpError(403, error.message);
    throw error;
  }

  try {
    await fs.lstat(destination);
    throw new HttpError(409, 'Объект назначения уже существует.');
  } catch (error) {
    if (error instanceof HttpError) throw error;
    if (error.code !== 'ENOENT') throw mapFsError(error);
  }

  try {
    if (stat.isFile()) {
      await fs.link(target, destination);
      await fs.unlink(target);
    } else {
      await fs.rename(target, destination);
    }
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
  normalizeApiPath,
  displayPath,
  listDirectory,
  statObject,
  createDirectory,
  createFile,
  renameObject,
  deleteObject
};
