const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { resolveSafePath, PRIVATE_FOLDER, isPrivateFile } = require('../lib/fsGuard');
const { itemInfo, displayPath, mapFsError } = require('./fileService');
const { HttpError } = require('../lib/errors');
const { virtualPath } = require('../lib/locations');

const MAX_DEPTH = 32;
const MAX_RESULTS = 5000;
const MAX_PAGE = 100;
const MAX_SCANNED = 2000;
const TTL = 60000;

function filters(query) {
  const { q = '', type = 'all', extension = '', path: scope = '/' } = query;
  if (typeof q !== 'string' || q.length > 255 || !['all', 'file', 'directory'].includes(type)
      || typeof extension !== 'string' || !/^[^/\\\x00-\x1f]{0,64}$/.test(extension)
      || typeof scope !== 'string' || !scope.startsWith('/') || scope.length > 4096
      || scope.startsWith('//') || /[\\\x00-\x1f\x7f]/.test(scope) || scope.split('/').includes('..')) throw new HttpError(400);
  function number(key, fallback, max = Number.MAX_SAFE_INTEGER) {
    if (query[key] === undefined) return fallback;
    const value = Number(query[key]);
    if (!/^\d+$/.test(query[key]) || !Number.isSafeInteger(value) || value > max) throw new HttpError(400);
    return value;
  }
  const min = number('minSize', 0);
  const max = number('maxSize', Infinity);
  const after = number('after', 0);
  const before = number('before', Infinity);
  const limit = number('limit', 50, MAX_PAGE);
  const depth = number('depth', MAX_DEPTH, MAX_DEPTH);
  if (!limit || min > max || after > before) throw new HttpError(400);
  const needle = q.toLowerCase();
  const ext = extension.toLowerCase().replace(/^\./, '');
  return {
    scope, limit, depth,
    matches(item, stat) {
      return (type === 'all' || item.type === type)
        && item.name.toLowerCase().includes(needle)
        && (!ext || item.extension?.toLowerCase() === '.' + ext)
        && (item.size === null ? min === 0 && max === Infinity : item.size >= min && item.size <= max)
        && stat.mtimeMs >= after && stat.mtimeMs <= before;
    }
  };
}

function createSearch(locations) {
  const searches = new Map();
  const client = req => req.get('x-sfh-client') || 'default';
  async function close(state) {
    state.cancelled = true;
    clearTimeout(state.timer);
    if (searches.get(state.client) === state) searches.delete(state.client);
    await Promise.all(state.stack.splice(0).map(frame => frame.dir.close().catch(() => {})));
  }
  async function page(req, res) {
    const key = client(req);
    if (!/^[a-zA-Z0-9-]{1,64}$/.test(key)) throw new HttpError(400);
    let state = searches.get(key);
    if (req.query.cursor !== undefined) {
      if (Object.keys(req.query).length !== 1 || typeof req.query.cursor !== 'string') throw new HttpError(400);
      if (!state || state.id !== req.query.cursor) throw new HttpError(410);
      if (state.running) throw new HttpError(409);
    } else {
      const options = filters(req.query);
      if (state) void close(state);
      if (searches.size >= 8) throw new HttpError(409, 'Слишком много активных поисков.');
      const all = locations.virtual && options.scope === '/';
      const pending = all
        ? locations.entries.map(({ name }) => locations.resolve('/' + name))
        : [locations.resolve(options.scope)];
      state = { client: key, id: randomUUID(), options, count: 0, stack: [], pending, all, skipped: 0 };
      searches.set(key, state);
    }
    state.running = true;
    clearTimeout(state.timer);
    const abort = () => { if (!res.writableFinished) void close(state); };
    res.once('close', abort);
    const items = [];
    try {
      const { options } = state;
      let scanned = 0;
      while (!state.cancelled && (state.stack.length || state.pending.length) && scanned < MAX_SCANNED
          && items.length < options.limit && state.count < MAX_RESULTS) {
        if (!state.stack.length) {
          state.location = state.pending.shift();
          const { rootDir, input } = state.location;
          try {
            const target = resolveSafePath(rootDir, input.replace(/^\//, '') || '.',
              { noSymlinks: true, allowMissing: false });
            const dir = await fs.opendir(target);
            if (state.cancelled) return dir.close();
            state.stack.push({ target, dir, depth: 0 });
          } catch (error) {
            if (!state.all || !['ENOENT', 'EACCES', 'EPERM', 'ENOTDIR'].includes(error.code)) throw error;
            state.skipped++;
            continue;
          }
        }
        const { rootDir: root, prefix } = state.location;
        const frame = state.stack.at(-1);
        const entry = await frame.dir.read();
        if (state.cancelled) return;
        if (!entry) {
          state.stack.pop();
          await frame.dir.close();
          continue;
        }
        scanned++;
        if (entry.name.toLowerCase() === PRIVATE_FOLDER || entry.isSymbolicLink()
            || /[\\\x00-\x1f\x7f]/.test(entry.name) || entry.name.trim() !== entry.name) continue;
        const target = path.join(frame.target, entry.name);
        if (isPrivateFile(target)) continue;
        try {
          const stat = await fs.lstat(target);
          if (!stat.isFile() && !stat.isDirectory()) continue;
          const item = itemInfo(entry.name, stat);
          if (options.matches(item, stat)) {
            const remote = virtualPath(prefix, displayPath(root, target));
            if (remote.length > 4096 || remote.split('/').includes('..')) {
              state.skipped++;
              continue;
            }
            items.push({ ...item, path: remote });
            state.count++;
          }
          if (stat.isDirectory() && frame.depth < options.depth) {
            resolveSafePath(root, target, { noSymlinks: true, allowMissing: false });
            const dir = await fs.opendir(target);
            if (state.cancelled) return dir.close();
            state.stack.push({ target, dir, depth: frame.depth + 1 });
          }
        } catch (error) {
          if (!['ENOENT', 'EACCES', 'EPERM', 'PATH_FORBIDDEN', 'ENOTDIR'].includes(error.code)) throw error;
          state.skipped++;
        }
      }
      if (state.cancelled) return;
      const truncated = state.count >= MAX_RESULTS;
      const more = (state.stack.length || state.pending.length) && !truncated;
      if (!more) await close(state);
      else {
        state.timer = setTimeout(() => close(state), TTL);
        state.timer.unref();
      }
      res.json({ items, count: state.count, cursor: more ? state.id : null, truncated, skipped: state.skipped });
    } catch (error) {
      await close(state);
      if (!res.destroyed) throw mapFsError(error);
    } finally {
      res.off('close', abort);
      state.running = false;
    }
  }
  return {
    page,
    async cancel(req) {
      const state = searches.get(client(req));
      if (state && req.params.id === state.id) await close(state);
    }
  };
}

module.exports = { createSearch };
