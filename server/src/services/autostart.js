const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { PRIVATE_FOLDER } = require('../lib/fsGuard');

const MAX_SCRIPTS = 16;
const MAX_COMMANDS = 10000;
const MAX_FILE = 4 * 1024 * 1024;

function scriptOwner() {
  if (process.platform === 'win32') return 'windows';
  if (process.platform === 'linux' && process.getuid() !== 0) return os.userInfo().username;
  return null;
}

function validate(script) {
  if (!script || typeof script.name !== 'string' || !script.name.trim() || script.name.length > 80
      || /[\x00-\x1f\x7f]/.test(script.name) || typeof script.enabled !== 'boolean'
      || typeof script.commands !== 'string' || !script.commands.trim() || script.commands.includes('\0')
      || script.commands.length > MAX_COMMANDS) {
    throw new Error('Invalid script');
  }
  return { name: script.name.trim(), enabled: script.enabled, commands: script.commands };
}

function createScriptStore(envFile) {
  const directory = path.join(path.dirname(envFile), PRIVATE_FOLDER);
  const file = path.join(directory, 'autostart.json');
  let scripts = new Map();

  function checkDirectory() {
    const stat = fs.lstatSync(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink()
        || (process.platform === 'linux' && (stat.uid !== process.getuid() || stat.mode & 0o022))) {
      throw new Error('Invalid autostart directory');
    }
  }

  try {
    checkDirectory();
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_FILE
        || (process.platform === 'linux' && (stat.uid !== process.getuid() || stat.mode & 0o022))) {
      throw new Error('Invalid autostart file');
    }
    const entries = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!Array.isArray(entries) || entries.length > MAX_SCRIPTS) throw new Error('Invalid autostart list');
    for (const entry of entries) {
      const { id, revision } = entry;
      if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id) || scripts.has(id)
          || !Number.isSafeInteger(revision) || revision < 1) throw new Error('Invalid script metadata');
      scripts.set(id, { id, revision, ...validate(entry) });
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }

  function persist(next) {
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    checkDirectory();
    const temp = path.join(directory, randomUUID() + '.tmp');
    const data = JSON.stringify([...next.values()]);
    if (Buffer.byteLength(data) > MAX_FILE) throw new Error('Autostart storage limit');
    fs.writeFileSync(temp, data, { flag: 'wx', mode: 0o600 });
    try {
      fs.renameSync(temp, file);
    } catch (error) {
      fs.rmSync(temp, { force: true });
      throw error;
    }
    scripts = next;
  }

  function update(message) {
    const next = new Map(scripts);
    const current = scripts.get(message.id);
    const id = current?.id || randomUUID();
    if (message.id !== undefined && (!current || current.revision !== message.revision)) {
      throw new Error('Script changed');
    }
    if (message.action === 'delete' && current) {
      next.delete(current.id);
    } else if (message.action === 'save') {
      if (!current && scripts.size >= MAX_SCRIPTS) throw new Error('Script limit');
      next.set(id, { id, revision: (current?.revision || 0) + 1, ...validate(message) });
    } else {
      throw new Error('Invalid action');
    }
    persist(next);
    return id;
  }

  return { list: () => [...scripts.values()], get: id => scripts.get(id), update };
}

module.exports = { createScriptStore, scriptOwner };
