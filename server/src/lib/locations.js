const path = require('node:path');
const fs = require('node:fs');
const { HttpError } = require('./errors');

function configuredRoots(value) {
  const config = JSON.parse(value);
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error();
  const entries = Object.entries(config);
  if (!entries.length || entries.length > 32) throw new Error();
  const roots = [];
  for (const [name, directory] of entries) {
    if (!/^[\p{L}\p{N}_-][\p{L}\p{N} _-]{0,63}$/u.test(name) || name.trim() !== name
        || typeof directory !== 'string' || !path.isAbsolute(directory)
        || !fs.statSync(directory).isDirectory()) throw new Error();
    const rootDir = fs.realpathSync.native(directory);
    if (roots.some(root => root.name.toLowerCase() === name.toLowerCase()
        || path.relative(root.rootDir, rootDir) === '')) throw new Error();
    const parent = path.dirname(rootDir);
    const disk = rootDir === parent || (process.platform === 'linux'
      && fs.statSync(parent).dev !== fs.statSync(rootDir).dev);
    roots.push({ name, rootDir, disk });
  }
  return roots;
}

function createLocations(rootDir, roots) {
  const virtual = Boolean(roots?.length);
  const entries = virtual ? roots : [{ name: '', rootDir }];
  const byName = new Map(entries.map(root => [root.name, root]));
  function resolve(input) {
    if (!virtual) return { rootDir, input, prefix: '' };
    if (typeof input !== 'string' || !input.startsWith('/') || input.length > 4096
        || /[\\:\x00-\x1f\x7f]/.test(input)) throw new HttpError(400, 'Некорректный путь.');
    const parts = input.slice(1).split('/');
    const name = parts.shift();
    if (parts.at(-1) === '') parts.pop();
    if (parts.some(part => !part || part === '.' || part === '..' || part.trim() !== part
        || (process.platform === 'win32' && part.endsWith('.')))) {
      throw new HttpError(403, 'Путь находится вне разрешённого каталога.');
    }
    if (!name) throw new HttpError(403, 'Выберите диск или папку.');
    const root = byName.get(name);
    if (!root) throw new HttpError(404, 'Диск или папка не найдены.');
    return { rootDir: root.rootDir, input: parts.join('/') || '.', prefix: '/' + name };
  }
  return { virtual, entries, resolve };
}

function virtualPath(prefix, localPath) {
  return prefix && localPath === '/' ? prefix : prefix + localPath;
}

module.exports = { configuredRoots, createLocations, virtualPath };
