const { createHash } = require('node:crypto');

const CRED_TYPE_GENERIC = 1;
const CRED_PERSIST_SESSION = 1;
const MAX_BYTES = 2560;

function windowsVault(koffi, safeStorage) {
  const advapi = koffi.load('advapi32.dll');
  const credential = koffi.struct({
    Flags: 'uint32', Type: 'uint32', TargetName: 'str16', Comment: 'str16',
    LastWritten: 'uint64', CredentialBlobSize: 'uint32', CredentialBlob: 'void *',
    Persist: 'uint32', AttributeCount: 'uint32', Attributes: 'void *',
    TargetAlias: 'str16', UserName: 'str16'
  });
  const write = advapi.func('__stdcall', 'CredWriteW', 'bool', [koffi.pointer(credential), 'uint32']);
  const read = advapi.func('bool __stdcall CredReadW(str16, uint32, uint32, _Out_ void **)');
  const remove = advapi.func('bool __stdcall CredDeleteW(str16, uint32, uint32)');
  const free = advapi.func('void __stdcall CredFree(void *)');
  return {
    save(target, login) {
      const blob = safeStorage.encryptString(JSON.stringify(login));
      if (blob.length > MAX_BYTES) return false;
      return write({
        Type: CRED_TYPE_GENERIC, TargetName: target, Persist: CRED_PERSIST_SESSION,
        CredentialBlobSize: blob.length, CredentialBlob: blob, UserName: 'ServerFileHub'
      }, 0);
    },
    load(target) {
      const out = [null];
      if (!read(target, CRED_TYPE_GENERIC, 0, out)) return null;
      try {
        const item = koffi.decode(out[0], credential);
        if (item.Persist !== CRED_PERSIST_SESSION || !item.CredentialBlob
            || item.CredentialBlobSize < 1 || item.CredentialBlobSize > MAX_BYTES) return null;
        const blob = Buffer.from(koffi.decode(item.CredentialBlob, 'uint8', item.CredentialBlobSize));
        return JSON.parse(safeStorage.decryptString(blob));
      } finally {
        free(out[0]);
      }
    },
    forget: target => remove(target, CRED_TYPE_GENERIC, 0)
  };
}

function targetFor(connection, platform) {
  const digest = createHash('sha256').update(JSON.stringify([connection.url, platform, connection.token])).digest('hex');
  return 'ServerFileHub/Console/' + digest;
}

function createConsoleCredentials() {
  const memory = new Map();
  let vault;
  if (process.platform === 'win32' && process.versions.electron) {
    try {
      const { safeStorage } = require('electron');
      if (safeStorage.isEncryptionAvailable()) vault = windowsVault(require('koffi'), safeStorage);
    } catch {
      // A restricted Windows account may only support an in-process session.
    }
  }
  return {
    load(target) {
      if (memory.has(target)) return memory.get(target);
      try {
        return vault?.load(target) || null;
      } catch {
        return null;
      }
    },
    save(target, login) {
      try {
        if (vault?.save(target, login)) {
          memory.delete(target);
          return true;
        }
      } catch {
        // Fall back to the application's lifetime if the vault is unavailable.
      }
      memory.set(target, login);
      return false;
    },
    forget(target) {
      memory.delete(target);
      vault?.forget(target);
    }
  };
}

module.exports = { createConsoleCredentials, targetFor };
