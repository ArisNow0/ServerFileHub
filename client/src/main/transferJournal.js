const fs = require('node:fs/promises');
const path = require('node:path');
const { normalizeDirectoryPath, normalizeServerUrl } = require('./serverClient');

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
function valid(entry, id) {
  return entry?.id === id && uuid.test(entry.clientId)
    && ['upload', 'download'].includes(entry.direction)
    && path.isAbsolute(entry.localPath) && !entry.localPath.includes('\0')
    && normalizeServerUrl(entry.url) === entry.url
    && normalizeDirectoryPath(entry.serverPath) === entry.serverPath && entry.serverPath !== '/'
    && Number.isSafeInteger(entry.size) && entry.size >= 0
    && Number.isSafeInteger(entry.offset) && entry.offset >= 0 && entry.offset <= entry.size
    && (entry.attempts === undefined || Number.isSafeInteger(entry.attempts) && entry.attempts >= 0)
    && (entry.prefixHash === undefined || /^[a-f0-9]{64}$/.test(entry.prefixHash))
    && (!entry.sessionId || uuid.test(entry.sessionId))
    && (entry.direction === 'upload' ? typeof entry.version === 'string' && uuid.test(entry.sessionId)
      : typeof entry.etag === 'string' && typeof entry.partVersion === 'string'
        && entry.partial === path.join(path.dirname(entry.localPath), '.' + id + '.partial'));
}

async function createTransferJournal(userData, safeStorage) {
  if (!safeStorage.isEncryptionAvailable()) return null;
  const folder = path.join(userData, 'transfer-journal');
  await fs.mkdir(folder, { recursive: true, mode: 0o700 });
  const filename = id => path.join(folder, id + '.bin');
  const entries = [];
  for (const name of await fs.readdir(folder)) {
    const id = name.slice(0, -4);
    if (!name.endsWith('.bin') || !uuid.test(id)) continue;
    try {
      const entry = JSON.parse(safeStorage.decryptString(await fs.readFile(filename(id))));
      if (valid(entry, id)) entries.push(entry);
    } catch {
      // A damaged journal must never become a filesystem operation.
    }
  }
  async function save(entry) {
    if (!uuid.test(entry.id) || !valid(entry, entry.id)) throw new Error('Invalid transfer journal');
    const temporary = filename(entry.id) + '.tmp';
    const encrypted = safeStorage.encryptString(JSON.stringify(entry));
    await fs.writeFile(temporary, encrypted, { mode: 0o600 });
    await fs.rename(temporary, filename(entry.id));
  }
  return { entries, save, remove: id => fs.rm(filename(id), { force: true }) };
}

module.exports = { createTransferJournal };
