const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const { createHash, randomUUID } = require('node:crypto');
const path = require('node:path');
const { PRIVATE_FOLDER, resolveSafePath } = require('../lib/fsGuard');
const { HttpError } = require('../lib/errors');
const { mapFsError, withDestination } = require('./fileService');

const CHUNK = 4 * 1024 * 1024;
const TTL = 24 * 60 * 60 * 1000;
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const hash = value => createHash('sha256').update(value).digest('hex');

async function targetVersion(target) {
  const stat = await fs.lstat(target, { bigint: true });
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
}

function owner(req) {
  const client = req.get('x-sfh-client');
  if (!uuid.test(client)) throw new HttpError(400, 'Некорректный идентификатор клиента.');
  return hash(req.get('authorization') + ':' + client);
}

function destination(root, remote) {
  if (typeof remote !== 'string' || remote.length > 4096 || !remote.startsWith('/')
      || /[\\\x00-\x1f\x7f]/.test(remote)
      || remote.split('/').slice(1).some(part => !part || part === '.' || part === '..'
        || part.trim() !== part || Buffer.byteLength(part) > 255 || part.includes(':'))) {
    throw new HttpError(400, 'Некорректный путь назначения.');
  }
  try {
    const target = resolveSafePath(root, remote.slice(1), { allowRoot: false, noSymlinks: true });
    const parent = resolveSafePath(root, path.dirname(target), { allowMissing: false, noSymlinks: true });
    if (parent !== path.dirname(target)) throw new HttpError(403);
    return target;
  } catch (error) {
    throw mapFsError(error);
  }
}

function createUploadSessions(root, maxSize, now = Date.now) {
  const directory = path.join(root, PRIVATE_FOLDER);
  const busy = new Set();
  const noFollow = constants.O_NOFOLLOW || 0;
  async function ensureDirectory() {
    await fs.mkdir(directory, { mode: 0o700 }).catch(error => {
      if (error.code !== 'EEXIST') throw error;
    });
    const stat = await fs.lstat(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new HttpError(403);
  }
  const part = id => path.join(directory, id + '.part');
  const metadata = id => path.join(directory, id + '.json');
  async function remove(id) {
    await fs.rm(metadata(id) + '.tmp', { force: true });
    await fs.rm(part(id), { force: true });
    await fs.rm(metadata(id), { force: true });
  }
  async function save(session) {
    const temp = metadata(session.id) + '.tmp';
    session.updated = now();
    await fs.writeFile(temp, JSON.stringify(session), { flag: 'wx', mode: 0o600 });
    try {
      await fs.rename(temp, metadata(session.id));
    } catch (error) {
      await fs.rm(temp, { force: true });
      throw error;
    }
  }
  async function read(id) {
    const file = await fs.open(metadata(id), constants.O_RDONLY | noFollow);
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size > 8 * 1024 * 1024) throw new HttpError(409);
      const session = JSON.parse(await file.readFile('utf8'));
      if (session.id !== id || typeof session.overwrite !== 'boolean' || !Number.isSafeInteger(session.updated)
          || !Array.isArray(session.hashes) || !Number.isSafeInteger(session.size)
          || !Number.isSafeInteger(session.offset) || session.offset < 0 || session.offset > session.size
          || session.hashes.length !== Math.ceil(session.offset / CHUNK)) throw new HttpError(409);
      return session;
    } finally {
      await file.close();
    }
  }
  function view(session) {
    return { id: session.id, path: session.path, size: session.size, offset: session.offset, chunkSize: CHUNK };
  }
  async function create(req, remote = req.body?.path) {
    const { size, overwrite = false } = req.body || {};
    if (Object.keys(req.query || {}).length) throw new HttpError(400);
    if (Object.keys(req.body || {}).some(key => !['path', 'size', 'overwrite'].includes(key))) throw new HttpError(400);
    if (!Number.isSafeInteger(size) || size < 0 || typeof overwrite !== 'boolean') throw new HttpError(400);
    if (size > maxSize) throw new HttpError(413);
    const target = destination(root, remote);
    const session = { id: randomUUID(), path: remote, size, offset: 0, owner: owner(req), hashes: [], overwrite };
    await ensureDirectory();
    await withDestination(target, async () => {
      if (overwrite) session.targetVersion = await targetVersion(target);
      const file = await fs.open(part(session.id), 'wx', 0o600);
      await file.close();
      try {
        await save(session);
      } catch (error) {
        await remove(session.id);
        throw error;
      }
    }, overwrite);
    return view(session);
  }
  async function access(req, operation) {
    const id = req.params.id;
    if (Object.keys(req.query || {}).length || Object.keys(req.body || {}).length) throw new HttpError(400);
    if (!uuid.test(id)) throw new HttpError(400);
    if (busy.has(id)) throw new HttpError(409, 'Сессия занята.', 'SESSION_BUSY');
    busy.add(id);
    try {
      await ensureDirectory();
      const session = await read(id);
      if (session.owner !== owner(req)) throw new HttpError(403);
      if (now() - session.updated >= TTL) {
        await remove(id);
        throw new HttpError(410);
      }
      if (operation === 'cancel') return await remove(id);
      if (session.size > maxSize) throw new HttpError(413);
      const target = destination(root, session.path);
      const stat = await fs.lstat(part(id));
      if (!stat.isFile() || stat.size !== session.offset) throw new HttpError(409, 'Частичный файл повреждён.', 'PART_CHANGED');
      if (operation === 'chunk') await append(req, session);
      if (operation === 'complete') await complete(session, target);
      return view(session);
    } catch (error) {
      throw mapFsError(error);
    } finally {
      busy.delete(id);
    }
  }
  async function contains(id) {
    if (!uuid.test(id)) throw new HttpError(400);
    try {
      const stat = await fs.lstat(directory);
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw new HttpError(403);
      return (await fs.lstat(metadata(id))).isFile();
    } catch (error) {
      if (error.code === 'ENOENT') return false;
      throw mapFsError(error);
    }
  }
  async function append(req, session) {
    const offset = req.get('x-offset');
    const checksum = req.get('x-chunk-sha256');
    const expected = Math.min(CHUNK, session.size - session.offset);
    if (offset !== String(session.offset)) throw new HttpError(409, 'Неверное смещение.', 'OFFSET_MISMATCH');
    if (!expected || !req.is('application/octet-stream') || req.get('content-length') !== String(expected)
        || !/^[a-f0-9]{64}$/.test(checksum)) throw new HttpError(400);
    const file = await fs.open(part(session.id), constants.O_RDWR | noFollow);
    const digest = createHash('sha256');
    let written = 0;
    try {
      for await (const chunk of req) {
        if (written + chunk.length > expected) throw new HttpError(413);
        const result = await file.write(chunk, 0, chunk.length, session.offset + written);
        if (result.bytesWritten !== chunk.length) throw new HttpError(500);
        digest.update(chunk);
        written += chunk.length;
      }
      if (written !== expected || digest.digest('hex') !== checksum) throw new HttpError(400, 'Ошибка контрольной суммы.');
      await file.sync();
      const next = { ...session, offset: session.offset + written, hashes: [...session.hashes, checksum] };
      await save(next);
      Object.assign(session, next);
    } catch (error) {
      await file.truncate(session.offset);
      throw error;
    } finally {
      await file.close();
    }
  }
  async function complete(session, target) {
    if (session.offset !== session.size) throw new HttpError(409, 'Загрузка не закончена.');
    const file = await fs.open(part(session.id), constants.O_RDONLY | noFollow);
    try {
      const buffer = Buffer.allocUnsafe(Math.min(CHUNK, session.size));
      for (let i = 0; i < session.hashes.length; i++) {
        const length = Math.min(CHUNK, session.size - i * CHUNK);
        const { bytesRead } = await file.read(buffer, 0, length, i * CHUNK);
        if (bytesRead !== length || hash(buffer.subarray(0, length)) !== session.hashes[i]) {
          throw new HttpError(409, 'Частичный файл повреждён.', 'PART_CHANGED');
        }
      }
    } finally {
      await file.close();
    }
    await withDestination(target, async () => {
      if (session.overwrite && await targetVersion(target) !== session.targetVersion) {
        throw new HttpError(409, 'Файл назначения изменился. Требуется новое подтверждение.');
      }
      if (session.overwrite || process.platform === 'win32') await fs.rename(part(session.id), target);
      else await fs.link(part(session.id), target);
    }, session.overwrite);
    await remove(session.id);
  }
  async function sweep() {
    const stat = await fs.lstat(directory).catch(() => null);
    if (!stat?.isDirectory()) return;
    const entries = await fs.readdir(directory).catch(error => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    for (const name of entries) {
      const id = name.split('.')[0];
      if (!uuid.test(id) || busy.has(id)) continue;
      const file = path.join(directory, name);
      const entry = await fs.lstat(file).catch(() => null);
      if (entry?.isFile() && !busy.has(id) && now() - entry.mtimeMs >= TTL) await fs.unlink(file).catch(() => {});
    }
  }
  void sweep().catch(() => {});
  const timer = setInterval(() => sweep().catch(() => {}), 3600000);
  timer.unref();
  return { create, access, contains, sweep, stop: () => clearInterval(timer) };
}

module.exports = { createUploadSessions, CHUNK, TTL };
