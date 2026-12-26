const fs = require('node:fs');
const path = require('node:path');
const PRIVATE_FOLDER = '.server-file-hub-sessions';
const privateFiles = new Set();

function fileKey(file) {
  const absolute = path.resolve(file);
  return process.platform === 'win32' ? absolute.toLowerCase() : absolute;
}

function protectFile(file) {
  if (!file) return;
  privateFiles.add(fileKey(file));
  if (fs.existsSync(file)) privateFiles.add(fileKey(fs.realpathSync.native(file)));
}

function isPrivateFile(file) {
  return privateFiles.has(fileKey(file));
}

function protectAncestors(directory) {
  for (const file of privateFiles) {
    if (isInside(directory, file)) throw new PathAccessError('Каталог содержит настройки сервера.');
  }
}

class PathAccessError extends Error {
  constructor(message = 'Путь находится вне рабочей директории.') {
    super(message);
    this.code = 'PATH_FORBIDDEN';
  }
}

function normalizeSeparators(input) {
  return String(input).replace(/\\/g, '/');
}

function isAbsoluteInput(input) {
  const normalized = normalizeSeparators(input);
  return normalized.startsWith('/') || /^[A-Za-z]:\//.test(normalized) || /^\/\//.test(normalized);
}

function isInside(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}

function resolveSafePath(rootDir, input, options = {}) {
  if (typeof input !== 'string' || input.includes('\0')) {
    throw new PathAccessError('Некорректный путь.');
  }
  if (!rootDir || typeof rootDir !== 'string') {
    throw new PathAccessError('Рабочая директория не настроена.');
  }

  const rootLexical = path.resolve(rootDir);
  const rootReal = fs.realpathSync.native(rootLexical);
  const normalized = normalizeSeparators(input).trim();
  if (normalized === '') throw new PathAccessError('Корневая директория недоступна для операции.');

  let candidate;
  if (isAbsoluteInput(normalized)) {
    if (/^\/\//.test(normalized) || (/^[A-Za-z]:\//.test(normalized) && process.platform !== 'win32')) {
      throw new PathAccessError();
    }
    candidate = path.resolve(normalized);
  } else {
    candidate = path.resolve(rootReal, normalized);
  }

  if (!isInside(rootLexical, candidate) && !isInside(rootReal, candidate)) {
    throw new PathAccessError();
  }

  if (isAbsoluteInput(normalized) && isInside(rootLexical, candidate) && !isInside(rootReal, candidate)) {
    candidate = path.resolve(rootReal, path.relative(rootLexical, candidate));
  }

  let current = rootReal;
  const relative = path.relative(rootReal, candidate);
  if (relative === '' && options.allowRoot === false) {
    throw new PathAccessError('Операции над самой рабочей директорией запрещены.');
  }
  if (isPrivateFile(candidate)) throw new PathAccessError();

  for (const component of relative.split(path.sep).filter(Boolean)) {
    if (component.toLowerCase() === PRIVATE_FOLDER) throw new PathAccessError();
    current = path.join(current, component);
    let stat;
    try {
      stat = fs.lstatSync(current);
    } catch (error) {
      if (error.code === 'ENOENT') break;
      throw error;
    }

    if (stat.isSymbolicLink()) {
      if (options.noSymlinks) throw new PathAccessError();
      let realComponent;
      try {
        realComponent = fs.realpathSync.native(current);
      } catch (error) {
        if (error.code === 'ENOENT') throw new PathAccessError('Символическая ссылка ведёт за пределы рабочей директории.');
        throw error;
      }
      if (!isInside(rootReal, realComponent) || isPrivateFile(realComponent)) throw new PathAccessError();
      if (path.relative(rootReal, realComponent).split(path.sep)
        .some(name => name.toLowerCase() === PRIVATE_FOLDER)) throw new PathAccessError();
    }
  }

  if (options.allowMissing === false) {
    try {
      fs.lstatSync(candidate);
    } catch (error) {
      if (error.code === 'ENOENT') {
        const missing = new Error('Путь не существует.');
        missing.code = 'ENOENT';
        throw missing;
      }
      throw error;
    }
  }

  return candidate;
}

function isPathInsideRoot(rootDir, input) {
  try {
    resolveSafePath(rootDir, input);
    return true;
  } catch {
    return false;
  }
}

function createFsGuard(rootDir) {
  return {
    resolvePath: (input, options) => resolveSafePath(rootDir, input, options),
    isInside: (input) => isPathInsideRoot(rootDir, input)
  };
}

module.exports = {
  PRIVATE_FOLDER,
  protectFile,
  protectAncestors,
  isPrivateFile,
  PathAccessError,
  resolveSafePath,
  isPathInsideRoot,
  createFsGuard
};
