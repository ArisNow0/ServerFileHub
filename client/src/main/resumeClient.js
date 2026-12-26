const fs = require('node:fs/promises');
const { createHash, randomUUID } = require('node:crypto');
const { Readable } = require('node:stream');
const { requestJson, fileVersion, limitedChunks, transferRequestError, transferApiError } = require('./serverClient');

const endpoint = '/api/files/upload/session';
const changed = message => Object.assign(new Error(message), { kind: 'changed' });

async function uploadResumable({ connection, resume, signal, checkpoint, onProgress, bytesPerSecond }) {
  const { url, token } = connection;
  const { localPath, serverPath, size, clientId } = resume;
  const request = (suffix, method, body) => requestJson(url, token, endpoint + suffix, 30000,
    { clientId, method, body, signal });
  const file = await fs.open(localPath, 'r').catch(error => {
    throw Object.assign(error, { kind: 'local_read' });
  });
  try {
    const stat = await file.stat({ bigint: true });
    const version = fileVersion(stat);
    if (!stat.isFile() || Number(stat.size) !== size || (resume.version && resume.version !== version)) {
      throw changed('The local file changed. Start a new upload.');
    }
    resume.version = version;
    const session = resume.sessionId
      ? await request('/' + resume.sessionId, 'GET')
      : await request('', 'POST', { path: serverPath, size, overwrite: resume.overwrite });
    if (!/^[a-f0-9-]{36}$/.test(session.id) || session.path !== serverPath || session.size !== size
        || session.chunkSize !== 4194304 || !Number.isSafeInteger(session.offset) || session.offset < 0
        || session.offset > size || session.offset < (resume.offset || 0)
        || (resume.sessionId && session.id !== resume.sessionId)) {
      throw changed('The server upload session is invalid or has changed.');
    }
    resume.sessionId = session.id;
    resume.offset = session.offset;
    await checkpoint();
    const buffer = Buffer.allocUnsafe(Math.min(session.chunkSize, size));
    while (resume.offset < size) {
      const offset = resume.offset;
      const length = Math.min(session.chunkSize, size - offset);
      const { bytesRead } = await file.read(buffer, 0, length, offset);
      if (bytesRead !== length || fileVersion(await file.stat({ bigint: true })) !== version) {
        throw changed('The local file changed. Start a new upload.');
      }
      const chunk = buffer.subarray(0, length);
      const digest = createHash('sha256').update(chunk).digest('hex');
      const body = Readable.from((async function* () {
        let count = offset;
        for await (const part of limitedChunks([chunk], bytesPerSecond, signal)) {
          yield part;
          count += part.length;
          onProgress({ transferredBytes: count, totalBytes: size });
        }
      })());
      let response;
      try {
        response = await fetch(url + endpoint + '/' + session.id + '/chunk', {
          method: 'PUT', signal, body, duplex: 'half',
          headers: { Authorization: 'Bearer ' + token, 'X-SFH-Client': clientId, 'X-Offset': String(offset),
            'X-Chunk-SHA256': digest, 'Content-Type': 'application/octet-stream', 'Content-Length': String(length) }
        });
        if (!response.ok) throw await transferApiError(response);
        const result = await response.json();
        if (result.id !== session.id || result.offset !== offset + length) throw changed('Invalid upload offset.');
      } catch (error) {
        throw transferRequestError(error, signal);
      } finally {
        body.destroy();
      }
      resume.offset += length;
      await checkpoint();
    }
    if (fileVersion(await file.stat({ bigint: true })) !== version
        || fileVersion(await fs.stat(localPath, { bigint: true })) !== version) {
      throw changed('The local file changed.');
    }
    await request('/' + session.id + '/complete', 'POST');
  } finally {
    await file.close();
  }
}

async function deleteSession(connection, resume) {
  if (!resume.sessionId || connection?.url !== resume.url) return;
  const response = await fetch(connection.url + endpoint + '/' + resume.sessionId, {
    method: 'DELETE', signal: AbortSignal.timeout(5000),
    headers: { Authorization: 'Bearer ' + connection.token, 'X-SFH-Client': resume.clientId }
  });
  if (!response.ok && ![404, 410].includes(response.status)) throw await transferApiError(response);
}

function newResume(connection, direction, localPath, serverPath, size) {
  return { id: randomUUID(), clientId: randomUUID(), url: connection.url, direction, localPath, serverPath, size, offset: 0 };
}

module.exports = { uploadResumable, deleteSession, newResume };
