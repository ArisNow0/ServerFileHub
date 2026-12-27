const { setTimeout: delay } = require('node:timers/promises');
const fs = require('node:fs');
const fsPromises = require('node:fs/promises');
const path = require('node:path');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { randomUUID, createHash } = require('node:crypto');

const FILE_OPERATION_TIMEOUT_MS = 60000;
const MAX_EDITABLE_FILE_BYTES = 1024 * 1024;
const MAX_IMAGE_PREVIEW_BYTES = 8 * 1024 * 1024;
const IMAGE_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/bmp',
  'image/svg+xml'
]);

function normalizeServerUrl(input) {
  if (typeof input !== 'string') throw new TypeError('Server Address должен быть строкой.');
  const trimmed = input.trim();
  if (!/^https?:\/\//i.test(trimmed)) {
    throw new TypeError('Укажите полный адрес сервера, например http://192.168.1.100:3000.');
  }
  let url;
  try {
    url = new URL(trimmed);
  } catch {
    throw new TypeError('Неверный адрес сервера.');
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new TypeError('Неверный адрес сервера.');
  }
  if (url.pathname !== '/' || url.search || url.hash) {
    throw new TypeError('Адрес сервера не должен содержать путь или параметры.');
  }
  return url.origin;
}

function connectionError(kind, message) {
  const error = new Error(message);
  error.kind = kind;
  return error;
}

function normalizeDirectoryPath(input) {
  if (typeof input !== 'string' || input.length > 4096 || /[\0-\x1f\x7f]/.test(input)) {
    throw connectionError('invalid_request', 'The directory path is invalid.');
  }

  const normalized = input.replace(/\\/g, '/');
  if (!normalized.startsWith('/') || normalized.startsWith('//')
      || /^[A-Za-z]:/.test(normalized)) {
    throw connectionError('invalid_request', 'The directory path is invalid.');
  }

  const segments = normalized.split('/').filter((segment) => segment && segment !== '.');
  if (segments.includes('..')) {
    throw connectionError('invalid_request', 'The directory path is invalid.');
  }
  return segments.length ? `/${segments.join('/')}` : '/';
}

async function requestJson(baseUrl, token, endpoint, timeoutMs = 8000, options = {}) {
  const url = `${baseUrl}${endpoint}`;
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (options.clientId) headers['X-SFH-Client'] = options.clientId;
  const requestOptions = {
    method: options.method || 'GET',
    headers,
    signal: options.signal
      ? AbortSignal.any([options.signal, AbortSignal.timeout(timeoutMs)])
      : AbortSignal.timeout(timeoutMs)
  };
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    requestOptions.body = JSON.stringify(options.body);
  }

  let response;
  try {
    response = await fetch(url, requestOptions);
  } catch (error) {
    if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
      throw connectionError('timeout', 'Время ожидания ответа сервера истекло.');
    }
    if (error?.cause?.code === 'ECONNREFUSED' || error?.cause?.code === 'ENOTFOUND') {
      throw connectionError('connection', 'Сервер недоступен или адрес указан неверно.');
    }
    throw connectionError('connection', 'Не удалось подключиться к серверу.');
  }

  let body;
  try {
    body = await response.json();
  } catch {
    if (response.status === 401) {
      throw connectionError('authentication', 'Неверный API Token.');
    }
    if (!response.ok) {
      const error = connectionError('api', 'Ошибка API сервера.');
      error.status = response.status;
      throw error;
    }
    throw connectionError('api', 'Сервер вернул некорректный ответ API.');
  }
  if (response.status === 401) {
    throw connectionError('authentication', 'Неверный API Token.');
  }
  if (!response.ok) {
    const error = connectionError('api', 'Ошибка API сервера.');
    error.status = response.status;
    error.apiCode = typeof body?.error === 'string' ? body.error : undefined;
    throw error;
  }
  return body;
}

function invalidFileListResponse() {
  return connectionError('api', 'Сервер вернул некорректный список файлов.');
}

function validateFileListResponse(body, requestedPath) {
  if (!body || typeof body !== 'object' || Array.isArray(body)
      || typeof body.path !== 'string' || !Array.isArray(body.items)) {
    throw invalidFileListResponse();
  }

  let responsePath;
  try {
    responsePath = normalizeDirectoryPath(body.path);
  } catch {
    throw invalidFileListResponse();
  }
  if (responsePath !== requestedPath) throw invalidFileListResponse();

  const items = body.items.map((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)
        || typeof item.name !== 'string' || !item.name || item.name === '.' || item.name === '..'
        || /[\\/\0-\x1f\x7f]/.test(item.name)
        || !['directory', 'file', 'symlink'].includes(item.type)) {
      throw invalidFileListResponse();
    }

    if (item.size !== undefined && item.size !== null
        && (typeof item.size !== 'number' || !Number.isFinite(item.size) || item.size < 0)) {
      throw invalidFileListResponse();
    }
    if (item.modifiedAt !== undefined && item.modifiedAt !== null
        && (typeof item.modifiedAt !== 'string' || !Number.isFinite(Date.parse(item.modifiedAt)))) {
      throw invalidFileListResponse();
    }
    if (item.extension !== undefined && item.extension !== null && typeof item.extension !== 'string') {
      throw invalidFileListResponse();
    }

    const safeItem = { name: item.name, type: item.type };
    if (item.size !== undefined) safeItem.size = item.size;
    if (item.modifiedAt !== undefined) safeItem.modifiedAt = item.modifiedAt;
    if (item.extension !== undefined) safeItem.extension = item.extension;
    return safeItem;
  });

  return { path: responsePath, items };
}

function validateOverview(value) {
  const result = {};
  if (['api', 'host'].includes(value.networkScope)) result.networkScope = value.networkScope;
  for (const key of ['hostname', 'osVersion', 'kernel', 'cpuModel']) {
    if (typeof value[key] === 'string' && value[key].trim() && value[key].length <= 256) {
      result[key] = value[key].trim();
    }
  }
  for (const key of ['ramTotal', 'ramFree', 'ramAvailable', 'diskTotal', 'diskUsed', 'diskAvailable',
    'inbound', 'outbound', 'cpuCores']) {
    if (Number.isSafeInteger(value[key]) && value[key] >= 0) result[key] = value[key];
  }
  if (Number.isFinite(value.cpuPercent) && value.cpuPercent >= 0 && value.cpuPercent <= 100) {
    result.cpuPercent = value.cpuPercent;
  }
  if (Number.isFinite(value.systemUptime) && value.systemUptime >= 0) result.systemUptime = value.systemUptime;
  if (Array.isArray(value.loadAverage) && value.loadAverage.length === 3
      && value.loadAverage.every(number => Number.isFinite(number) && number >= 0)) {
    result.loadAverage = [...value.loadAverage];
  }
  return result;
}

function validateServerInfoResponse(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw connectionError('api', 'Сервер вернул некорректную информацию.');
  }

  const info = {};
  if (body.overview && typeof body.overview === 'object' && !Array.isArray(body.overview)) {
    info.overview = validateOverview(body.overview);
  }
  if (body.resumableTransfers === true) info.resumableTransfers = true;
  if (body.consoleEnabled === true) info.consoleEnabled = true;
  if (body.consoleDirectoryEnabled === true) info.consoleDirectoryEnabled = true;
  if (body.consoleRemoteHttpEnabled === true) info.consoleRemoteHttpEnabled = true;
  if (body.locations !== undefined) {
    if (!Array.isArray(body.locations) || !body.locations.length || body.locations.length > 32) {
      throw connectionError('api', 'Invalid server locations.');
    }
    const seen = new Set();
    info.locations = body.locations.map(location => {
      const name = location?.name;
      if (typeof name !== 'string' || !/^[\p{L}\p{N}_-][\p{L}\p{N} _-]{0,63}$/u.test(name)
          || name.trim() !== name || seen.has(name.toLowerCase())) {
        throw connectionError('api', 'Invalid server location.');
      }
      seen.add(name.toLowerCase());
      return { name, disk: location.disk === true };
    });
  }
  const stringFields = {
    version: 128,
    nodeVersion: 128,
    platform: 128,
    architecture: 128,
    rootDir: 4096
  };
  for (const [field, maxLength] of Object.entries(stringFields)) {
    if (typeof body[field] === 'string' && body[field].trim()
        && body[field].length <= maxLength) {
      info[field] = body[field];
    }
  }
  if (Number.isSafeInteger(body.maxUploadSize) && body.maxUploadSize > 0) {
    info.maxUploadSize = body.maxUploadSize;
  }
  for (const field of ['uptime', 'uptimeSeconds']) {
    if (typeof body[field] === 'number' && Number.isFinite(body[field]) && body[field] >= 0) {
      info[field] = body[field];
    }
  }
  return info;
}

async function searchServer({ baseUrl, token, clientId, query, signal }) {
  const params = new URLSearchParams(query);
  const page = await requestJson(baseUrl, token, '/api/files/search?' + params, 30000, { clientId, signal });
  if (!Array.isArray(page?.items) || page.items.length > 100 || !Number.isSafeInteger(page.count)
      || page.count < 0 || page.count > 5000 || (page.cursor !== null && !/^[a-f0-9-]{36}$/.test(page.cursor))) {
    throw invalidFileListResponse();
  }
  const items = validateFileListResponse({ path: '/', items: page.items }, '/').items;
  for (const [index, item] of items.entries()) {
    const remote = page.items[index].path;
    if (item.type === 'symlink' || normalizeFilePath(remote) !== remote
        || path.posix.basename(remote) !== item.name) throw invalidFileListResponse();
    item.path = remote;
  }
  return { items, count: page.count, cursor: page.cursor, truncated: page.truncated === true,
    skipped: Number.isSafeInteger(page.skipped) ? page.skipped : 0 };
}

async function cancelSearch({ baseUrl, token, clientId, cursor }) {
  await fetch(baseUrl + '/api/files/search/' + cursor, {
    method: 'DELETE', signal: AbortSignal.timeout(3000),
    headers: { Authorization: 'Bearer ' + token, 'X-SFH-Client': clientId }
  });
}

async function listServerDirectory({ baseUrl, token, directoryPath, timeoutMs = 8000 }) {
  const requestedPath = normalizeDirectoryPath(directoryPath);
  const query = new URLSearchParams({ path: requestedPath });
  const body = await requestJson(
    baseUrl,
    token,
    `/api/files/list?${query.toString()}`,
    timeoutMs
  );
  return validateFileListResponse(body, requestedPath);
}

function invalidFileContentResponse() {
  return connectionError('api', 'The server returned an invalid file content response.');
}

function validateTextFileResponse(body, requestedPath) {
  if (!body || typeof body !== 'object' || Array.isArray(body)
      || body.path !== requestedPath
      || typeof body.name !== 'string' || !body.name || /[\\/\0-\x1f\x7f]/.test(body.name)
      || typeof body.content !== 'string'
      || typeof body.version !== 'string' || !/^"sha256:[a-f0-9]{64}"$/.test(body.version)
      || typeof body.writable !== 'boolean'
      || !Number.isSafeInteger(body.size) || body.size < 0
      || Buffer.byteLength(body.content, 'utf8') !== body.size
      || body.size > MAX_EDITABLE_FILE_BYTES) {
    throw invalidFileContentResponse();
  }
  return {
    path: body.path,
    name: body.name,
    content: body.content,
    version: body.version,
    size: body.size,
    writable: body.writable
  };
}

async function readFileText({ baseUrl, token, filePath, timeoutMs = FILE_OPERATION_TIMEOUT_MS }) {
  const requestedPath = normalizeFilePath(filePath);
  const query = new URLSearchParams({ path: requestedPath });
  const body = await requestJson(
    baseUrl,
    token,
    `/api/files/read?${query.toString()}`,
    timeoutMs
  );
  return validateTextFileResponse(body, requestedPath);
}

async function saveFileText({
  baseUrl,
  token,
  filePath,
  content,
  version,
  timeoutMs = FILE_OPERATION_TIMEOUT_MS
}) {
  const requestedPath = normalizeFilePath(filePath);
  if (typeof content !== 'string' || Buffer.byteLength(content, 'utf8') > MAX_EDITABLE_FILE_BYTES
      || typeof version !== 'string' || !/^"sha256:[a-f0-9]{64}"$/.test(version)) {
    throw connectionError('invalid_request', 'The file content or version is invalid.');
  }

  const query = new URLSearchParams({ path: requestedPath });
  let response;
  try {
    response = await fetch(`${baseUrl}/api/files/write?${query.toString()}`, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'text/plain; charset=utf-8',
        'If-Match': version
      },
      body: content,
      signal: AbortSignal.timeout(timeoutMs)
    });
  } catch (error) {
    if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
      throw connectionError('timeout', 'The file operation timed out.');
    }
    throw connectionError('connection', 'Could not connect to the server.');
  }

  let body;
  try {
    body = await response.json();
  } catch {
    if (response.status === 401) throw connectionError('authentication', 'The API Token is incorrect.');
    throw connectionError('api', 'The server returned an invalid file content response.');
  }
  if (response.status === 401) throw connectionError('authentication', 'The API Token is incorrect.');
  if (!response.ok) {
    const error = connectionError('api', 'The server rejected the file content operation.');
    error.status = response.status;
    error.apiCode = typeof body?.error === 'string' ? body.error : undefined;
    throw error;
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)
      || body.path !== requestedPath
      || typeof body.version !== 'string' || !/^"sha256:[a-f0-9]{64}"$/.test(body.version)
      || !Number.isSafeInteger(body.size) || body.size < 0
      || body.size > MAX_EDITABLE_FILE_BYTES) {
    throw invalidFileContentResponse();
  }
  return { path: body.path, version: body.version, size: body.size };
}

async function readImagePreview({ baseUrl, token, filePath, timeoutMs = FILE_OPERATION_TIMEOUT_MS }) {
  const requestedPath = normalizeFilePath(filePath);
  const query = new URLSearchParams({ path: requestedPath });
  let response;
  try {
    response = await fetch(`${baseUrl}/api/files/preview?${query.toString()}`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(timeoutMs)
    });
  } catch (error) {
    if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
      throw connectionError('timeout', 'The image preview timed out.');
    }
    throw connectionError('connection', 'Could not connect to the server.');
  }

  if (response.status === 401) throw connectionError('authentication', 'The API Token is incorrect.');
  if (!response.ok) {
    let body;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    const error = connectionError('api', 'The server rejected the image preview request.');
    error.status = response.status;
    error.apiCode = typeof body?.error === 'string' ? body.error : undefined;
    throw error;
  }

  const mimeType = response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
  if (!IMAGE_MIME_TYPES.has(mimeType) || !response.body) throw invalidFileContentResponse();
  const contentLength = response.headers.get('content-length');
  if (contentLength !== null
      && (!/^\d+$/.test(contentLength) || Number(contentLength) > MAX_IMAGE_PREVIEW_BYTES)) {
    await response.body.cancel().catch(() => {});
    const error = connectionError('api', 'The image exceeds the preview size limit.');
    error.status = 413;
    error.apiCode = 'FILE_TOO_LARGE';
    throw error;
  }

  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_IMAGE_PREVIEW_BYTES) {
        await reader.cancel();
        const error = connectionError('api', 'The image exceeds the preview size limit.');
        error.status = 413;
        error.apiCode = 'FILE_TOO_LARGE';
        throw error;
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }

  return {
    path: requestedPath,
    name: path.posix.basename(requestedPath),
    mimeType,
    size,
    base64: Buffer.concat(chunks, size).toString('base64')
  };
}

function normalizeFilePath(input) {
  const filePath = normalizeDirectoryPath(input);
  if (filePath === '/') throw connectionError('invalid_request', 'The root directory cannot be changed.');
  return filePath;
}

function validateNewName(input) {
  if (typeof input !== 'string' || !input.trim() || Buffer.byteLength(input, 'utf8') > 255
      || input === '.' || input === '..'
      || /[\\/\0-\x1f\x7f]/.test(input)) {
    throw connectionError('invalid_request', 'Enter a valid file or folder name.');
  }
  return input;
}

function operationPathForName(directoryPath, name) {
  const parent = normalizeDirectoryPath(directoryPath);
  const safeName = validateNewName(name);
  return parent === '/' ? `/${safeName}` : `${parent}/${safeName}`;
}

function validateOperationResult(body, requiredFields, booleanFields = []) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw connectionError('api', 'The server returned an invalid file operation response.');
  }
  const result = {};
  for (const field of requiredFields) {
    if (typeof body[field] !== 'string') {
      throw connectionError('api', 'The server returned an invalid file operation response.');
    }
    result[field] = normalizeFilePath(body[field]);
  }
  for (const field of booleanFields) {
    if (typeof body[field] !== 'boolean') {
      throw connectionError('api', 'The server returned an invalid file operation response.');
    }
    result[field] = body[field];
  }
  return result;
}

function isSameOrDescendantPath(sourcePath, destinationPath) {
  const source = normalizeFilePath(sourcePath);
  const destination = normalizeFilePath(destinationPath);
  const relative = path.posix.relative(source, destination);
  return relative === '' || (relative !== '..' && !relative.startsWith('../')
    && !path.posix.isAbsolute(relative));
}

async function statServerObject({ baseUrl, token, filePath, timeoutMs = 8000, signal }) {
  const sourcePath = normalizeFilePath(filePath);
  const query = new URLSearchParams({ path: sourcePath });
  const body = await requestJson(
    baseUrl,
    token,
    `/api/files/stat?${query.toString()}`,
    timeoutMs, { signal }
  );
  if (!body || typeof body !== 'object' || Array.isArray(body)
      || body.name !== path.posix.basename(sourcePath)
      || !['file', 'directory', 'symlink'].includes(body.type)
      || (body.size !== null && (!Number.isSafeInteger(body.size) || body.size < 0))) {
    throw connectionError('api', 'The server returned invalid file information.');
  }
  return { name: body.name, type: body.type, size: body.size };
}

function transferError(kind, message, details = {}) {
  return Object.assign(connectionError(kind, message), details);
}

function transferRequestSignal(signal, timeoutMs) {
  if (!timeoutMs) return { signal };
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  return {
    signal: signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal,
    timeoutSignal
  };
}

function transferRequestError(error, signal, timeoutSignal) {
  if (signal?.aborted) return transferError('cancelled', 'The transfer was cancelled.');
  if (timeoutSignal?.aborted || error?.name === 'TimeoutError') {
    return transferError('timeout', 'The transfer timed out.');
  }
  if (error?.kind) return error;
  if (error?.cause?.code === 'ECONNREFUSED' || error?.cause?.code === 'ENOTFOUND') {
    return transferError('connection', 'The server is unavailable or the address is incorrect.');
  }
  return transferError('connection', 'The connection was interrupted during the transfer.');
}

async function transferApiError(response) {
  let apiCode;
  try {
    const body = await response.json();
    apiCode = typeof body?.error === 'string' ? body.error : undefined;
  } catch {
    apiCode = undefined;
  }
  if (response.status === 401) {
    return transferError('authentication', 'Authorization failed.');
  }
  return transferError('api', 'The server rejected the transfer.', {
    status: response.status,
    apiCode
  });
}

function validateTransferFileName(name) {
  if (typeof name !== 'string' || !name || name === '.' || name === '..'
      || Buffer.byteLength(name, 'utf8') > 255 || /[\\/\0-\x1f\x7f]/.test(name)) {
    throw transferError('invalid_name', 'The file name is not supported by the server.');
  }
  return name;
}

function reportTransferProgress(onProgress, transferredBytes, totalBytes) {
  if (typeof onProgress !== 'function') return;
  try {
    onProgress({ transferredBytes, totalBytes });
  } catch {
    // Progress reporting must not interrupt the stream.
  }
}

// Pace payload bytes at the stream boundary. The consumer controls when the next chunk is read.
async function* limitedChunks(source, bytesPerSecond, signal) {
  let next = performance.now();
  for await (const chunk of source) {
    if (!bytesPerSecond) {
      yield chunk;
      continue;
    }
    const step = Math.max(1, Math.floor(bytesPerSecond / 10));
    for (let offset = 0; offset < chunk.length; offset += step) {
      const part = chunk.subarray(offset, offset + step);
      next = Math.max(next, performance.now()) + part.length * 1000 / bytesPerSecond;
      await delay(Math.ceil(next - performance.now()), undefined, { signal });
      yield part;
    }
  }
}

async function uploadServerFile({
  baseUrl,
  token,
  localPath,
  directoryPath,
  remoteName,
  overwrite = false,
  maxUploadBytes = 0,
  bytesPerSecond = 0,
  signal,
  timeoutMs = 0,
  onProgress
}) {
  if (typeof localPath !== 'string' || !localPath || localPath.includes('\0')) {
    throw transferError('invalid_request', 'The selected local file is invalid.');
  }
  if (typeof token !== 'string' || !token) {
    throw transferError('authentication', 'An API Token is required.');
  }
  const targetDirectory = normalizeDirectoryPath(directoryPath);
  const name = validateTransferFileName(remoteName ?? path.basename(localPath));
  const targetPath = targetDirectory === '/' ? `/${name}` : `${targetDirectory}/${name}`;

  let stat;
  try {
    stat = await fsPromises.stat(localPath);
  } catch (error) {
    throw transferError('local_read', 'The selected local file could not be read.', {
      code: error?.code
    });
  }
  if (!stat.isFile() || !Number.isSafeInteger(stat.size)) {
    throw transferError('local_read', 'The selected path is not a regular file.');
  }

  if (maxUploadBytes && stat.size > maxUploadBytes) {
    throw transferError('size_limit', 'File exceeds the upload limit.');
  }
  const boundary = `----ServerFileHub${randomUUID()}`;
  const escapedName = name.replace(/(["\\])/g, '\\$1');
  const prefix = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${escapedName}"\r\n`
      + 'Content-Type: application/octet-stream\r\n\r\n'
  );
  const suffix = Buffer.from(`\r\n--${boundary}--\r\n`);
  const requestSignal = transferRequestSignal(signal, timeoutMs);
  const fileStream = fs.createReadStream(localPath, { signal: requestSignal.signal });
  let transferredBytes = 0;
  const multipartBody = Readable.from((async function* streamFile() {
    try {
      yield prefix;
      for await (const chunk of limitedChunks(fileStream, bytesPerSecond, requestSignal.signal)) {
        yield chunk;
        transferredBytes += chunk.length;
        reportTransferProgress(onProgress, transferredBytes, stat.size);
      }
      yield suffix;
    } catch (error) {
      if (error?.code) {
        throw transferError('local_read', 'The selected local file could not be read.', {
          code: error.code
        });
      }
      throw error;
    } finally {
      fileStream.destroy();
    }
  })());

  const query = new URLSearchParams({ path: targetDirectory });
  if (overwrite) query.set('overwrite', 'true');
  try {
    const response = await fetch(
      `${normalizeServerUrl(baseUrl)}/api/files/upload?${query.toString()}`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': `multipart/form-data; boundary=${boundary}`,
          'Content-Length': String(prefix.length + stat.size + suffix.length)
        },
        body: multipartBody,
        duplex: 'half',
        ...(requestSignal.signal ? { signal: requestSignal.signal } : {})
      }
    );
    if (!response.ok) throw await transferApiError(response);
    let result;
    try {
      result = await response.json();
    } catch {
      throw transferError('api', 'The server returned an invalid upload response.');
    }
    if (!result || typeof result.path !== 'string' || result.path !== targetPath
        || result.size !== stat.size) {
      throw transferError('api', 'The server returned an invalid upload response.');
    }
    return { path: targetPath, size: stat.size };
  } catch (error) {
    throw transferRequestError(error, signal, requestSignal.timeoutSignal);
  } finally {
    multipartBody.destroy();
    fileStream.destroy();
  }
}

async function restoreDownloadPrefix(file, resume) {
  const stat = await file.stat({ bigint: true });
  const digest = createHash('sha256');
  if (!resume.etag) return digest;
  const changed = () => transferError('changed', 'The partial file changed. Start a new download.');
  const version = fileVersion(stat);
  const grew = Number(stat.size) > resume.offset && resume.prefixHash
    && version.split(':').slice(0, 2).join(':') === resume.partVersion.split(':').slice(0, 2).join(':');
  if (!stat.isFile() || (!grew && version !== resume.partVersion)) throw changed();
  if (resume.offset) {
    const stream = file.createReadStream({ start: 0, end: resume.offset - 1, autoClose: false });
    for await (const chunk of stream) digest.update(chunk);
  }
  if (resume.prefixHash && digest.copy().digest('hex') !== resume.prefixHash) throw changed();
  if (grew) await file.truncate(resume.offset);
  return digest;
}

async function downloadServerFile({
  baseUrl,
  token,
  filePath,
  localPath,
  bytesPerSecond = 0,
  resume,
  checkpoint,
  signal,
  timeoutMs = 0,
  onProgress
}) {
  const sourcePath = normalizeFilePath(filePath);
  if (typeof localPath !== 'string' || !localPath || localPath.includes('\0')) {
    throw transferError('invalid_request', 'The selected save location is invalid.');
  }
  if (typeof token !== 'string' || !token) {
    throw transferError('authentication', 'An API Token is required.');
  }

  const requestSignal = transferRequestSignal(signal, timeoutMs);
  const query = new URLSearchParams({ path: sourcePath });
  let output = null;
  let outputFile = null;
  let saveProgress;
  let response;
  try {
    const offset = resume?.offset || 0;
    if (resume?.etag && offset === resume.size) {
      const stat = await fsPromises.lstat(localPath, { bigint: true });
      if (!stat.isFile() || fileVersion(stat) !== resume.partVersion) throw transferError('changed', 'Partial data changed.');
      const check = await fetch(`${normalizeServerUrl(baseUrl)}/api/files/download?${query}`, {
        method: 'HEAD', signal, headers: { Authorization: 'Bearer ' + token, 'If-Match': resume.etag }
      });
      if (!check.ok) throw await transferApiError(check);
      if (check.headers.get('etag') !== resume.etag) throw transferError('changed', 'Remote data changed.');
      return { transferredBytes: offset, totalBytes: offset };
    }
    const headers = { Authorization: `Bearer ${token}` };
    if (resume?.etag) headers['If-Match'] = resume.etag;
    if (offset) {
      headers.Range = `bytes=${offset}-`;
      headers['If-Range'] = resume.etag;
    }
    response = await fetch(
      `${normalizeServerUrl(baseUrl)}/api/files/download?${query.toString()}`,
      {
        headers,
        ...(requestSignal.signal ? { signal: requestSignal.signal } : {})
      }
    );
    if (!response.ok) throw await transferApiError(response);
    if (!response.body) throw transferError('api', 'The server returned an empty download stream.');

    const contentLength = response.headers.get('content-length');
    const parsedLength = contentLength === null ? null : Number(contentLength);
    const totalBytes = Number.isSafeInteger(parsedLength) && parsedLength >= 0
      ? parsedLength + offset
      : null;
    const etag = response.headers.get('etag');
    if (resume && (!etag || totalBytes !== resume.size || (resume.etag && resume.etag !== etag)
        || (offset && (response.status !== 206
          || response.headers.get('content-range') !== `bytes ${offset}-${totalBytes - 1}/${totalBytes}`)))) {
      await response.body.cancel();
      throw transferError('changed', 'The remote file changed. Start a new download.');
    }
    let transferredBytes = offset;
    try {
      if (resume?.etag && !(await fsPromises.lstat(localPath)).isFile()) {
        throw transferError('changed', 'Invalid partial file.');
      }
      outputFile = await fsPromises.open(localPath, resume?.etag ? 'r+' : 'wx');
    } catch (error) {
      if (error?.code === 'ENOSPC') {
        throw transferError('local_write', 'There is not enough disk space to save the file.', {
          code: error.code
        });
      }
      throw transferError('local_write', 'The file could not be written to the selected location.', {
        code: error?.code
      });
    }
    if (resume) {
      const digest = await restoreDownloadPrefix(outputFile, resume);
      resume.etag = etag;
      saveProgress = async () => {
        await outputFile.sync();
        resume.offset = transferredBytes;
        resume.partVersion = fileVersion(await outputFile.stat({ bigint: true }));
        resume.prefixHash = digest.copy().digest('hex');
        await checkpoint();
      };
      await saveProgress();
      await pipeline(
        Readable.fromWeb(response.body),
        source => limitedChunks(source, bytesPerSecond, requestSignal.signal),
        async source => {
          for await (const chunk of source) {
            if (transferredBytes + chunk.length > totalBytes) throw transferError('changed', 'Invalid download length.');
            const { bytesWritten } = await outputFile.write(chunk, 0, chunk.length, transferredBytes);
            if (bytesWritten !== chunk.length) throw transferError('local_write', 'Incomplete disk write.');
            digest.update(chunk);
            transferredBytes += bytesWritten;
            reportTransferProgress(onProgress, transferredBytes, totalBytes);
            if (transferredBytes - resume.offset >= 4 * 1024 * 1024) await saveProgress();
          }
        },
        ...(requestSignal.signal ? [{ signal: requestSignal.signal }] : [])
      );
      if (transferredBytes !== totalBytes) throw transferError('connection', 'Incomplete download.');
      await saveProgress();
      await outputFile.close();
      return { transferredBytes, totalBytes };
    }
    const progressStream = new Transform({
      transform(chunk, _encoding, callback) {
        transferredBytes += chunk.length;
        reportTransferProgress(onProgress, transferredBytes, totalBytes);
        callback(null, chunk);
      }
    });
    output = outputFile.createWriteStream({ start: offset });
    await pipeline(
      Readable.fromWeb(response.body),
      source => limitedChunks(source, bytesPerSecond, requestSignal.signal),
      progressStream,
      output,
      ...(requestSignal.signal ? [{ signal: requestSignal.signal }] : [])
    );
    return { transferredBytes, totalBytes };
  } catch (error) {
    if (response?.body && !response.body.locked) await response.body.cancel().catch(() => {});
    output?.destroy();
    if (outputFile) {
      let cleanupFailure = null;
      if (saveProgress && error.kind !== 'changed' && error.kind !== 'local_write') {
        await saveProgress().catch(failure => { cleanupFailure = failure; });
      }
      try {
        await outputFile.close();
      } catch (closeError) {
        if (closeError?.code !== 'ERR_FILE_CLOSED') cleanupFailure = closeError;
      }
      try {
        if (!resume) {
          await fsPromises.rm(localPath, { force: true });
        }
      } catch (removeError) {
        cleanupFailure = cleanupFailure || removeError;
      }
      if (cleanupFailure) {
        throw transferError('local_write', 'An incomplete download could not be removed.', {
          code: cleanupFailure.code
        });
      }
    }
    if (error?.code === 'ENOSPC') {
      throw transferError('local_write', 'There is not enough disk space to save the file.', {
        code: error.code
      });
    }
    if (['EACCES', 'EPERM', 'EROFS'].includes(error?.code)) {
      throw transferError('local_write', 'The file could not be written to the selected location.', {
        code: error.code
      });
    }
    if (error?.kind === 'api' || error?.kind === 'authentication' || error?.kind === 'changed'
        || error?.kind === 'local_write') throw error;
    throw transferRequestError(error, signal, requestSignal.timeoutSignal);
  }
}

function fileVersion(stat) {
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
}

async function createFileObject(baseUrl, token, endpoint, directoryPath, name, timeoutMs) {
  const targetPath = operationPathForName(directoryPath, name);
  const body = await requestJson(baseUrl, token, endpoint, timeoutMs, {
    method: 'POST',
    body: { path: targetPath }
  });
  const result = validateOperationResult(body, ['path']);
  if (result.path !== targetPath) {
    throw connectionError('api', 'The server returned an invalid file operation response.');
  }
  return result;
}

async function createDirectory({ baseUrl, token, directoryPath, name, timeoutMs = FILE_OPERATION_TIMEOUT_MS }) {
  return createFileObject(baseUrl, token, '/api/files/mkdir', directoryPath, name, timeoutMs);
}

async function createFile({ baseUrl, token, directoryPath, name, timeoutMs = FILE_OPERATION_TIMEOUT_MS }) {
  return createFileObject(baseUrl, token, '/api/files/create', directoryPath, name, timeoutMs);
}

async function renameFile({ baseUrl, token, filePath, newName, timeoutMs = FILE_OPERATION_TIMEOUT_MS }) {
  const sourcePath = normalizeFilePath(filePath);
  const safeName = validateNewName(newName);
  const body = await requestJson(baseUrl, token, '/api/files/rename', timeoutMs, {
    method: 'POST',
    body: { path: sourcePath, newName: safeName }
  });
  return validateOperationResult(body, ['path']);
}

async function deleteFile({ baseUrl, token, filePath, recursive = false, timeoutMs = FILE_OPERATION_TIMEOUT_MS }) {
  const sourcePath = normalizeFilePath(filePath);
  if (typeof recursive !== 'boolean') {
    throw connectionError('invalid_request', 'Invalid recursive delete option.');
  }
  const body = await requestJson(baseUrl, token, '/api/files/delete', timeoutMs, {
    method: 'DELETE',
    body: { path: sourcePath, recursive }
  });
  return validateOperationResult(body, ['path'], ['deleted']);
}

function operationDestination(sourcePath, destinationDirectory, operation) {
  const source = normalizeFilePath(sourcePath);
  const destinationParent = normalizeDirectoryPath(destinationDirectory);
  const name = path.posix.basename(source);
  const destination = destinationParent === '/' ? `/${name}` : `${destinationParent}/${name}`;
  if (isSameOrDescendantPath(source, destination)) {
    throw connectionError('conflict', `Cannot ${operation} this object into itself or a descendant.`);
  }
  return { source, destination };
}

async function transferFileObject(baseUrl, token, operation, sourcePath, destinationDirectory, timeoutMs) {
  const { source, destination } = operationDestination(sourcePath, destinationDirectory, operation);
  const body = await requestJson(baseUrl, token, `/api/files/${operation}`, timeoutMs, {
    method: 'POST',
    body: { source, destination }
  });
  const result = validateOperationResult(body, ['source', 'destination']);
  if (result.source !== source || result.destination !== destination) {
    throw connectionError('api', 'The server returned an invalid file operation response.');
  }
  return result;
}

async function copyFile({ baseUrl, token, sourcePath, destinationDirectory, timeoutMs = FILE_OPERATION_TIMEOUT_MS }) {
  return transferFileObject(baseUrl, token, 'copy', sourcePath, destinationDirectory, timeoutMs);
}

async function moveFile({ baseUrl, token, sourcePath, destinationDirectory, timeoutMs = FILE_OPERATION_TIMEOUT_MS }) {
  return transferFileObject(baseUrl, token, 'move', sourcePath, destinationDirectory, timeoutMs);
}

async function connectToServer(config) {
  if (!config || typeof config !== 'object') throw connectionError('connection', 'Некорректные настройки подключения.');
  if (typeof config.token !== 'string' || config.token.trim() === '') {
    throw connectionError('authentication', 'API Token не указан.');
  }

  const baseUrl = normalizeServerUrl(config.url);
  const health = await requestJson(baseUrl, null, '/api/health', config.timeoutMs);
  if (health?.status !== 'ok') {
    throw connectionError('api', 'Сервер вернул некорректный health-ответ.');
  }
  const endpoint = config.overview ? '/api/server/info?overview=1' : '/api/server/info';
  const info = validateServerInfoResponse(await requestJson(baseUrl, config.token, endpoint, config.timeoutMs));
  return { health, info, baseUrl };
}

module.exports = {
  normalizeServerUrl,
  normalizeDirectoryPath,
  connectToServer,
  listServerDirectory,
  searchServer,
  cancelSearch,
  fileVersion,
  limitedChunks,
  transferRequestError,
  transferApiError,
  readFileText,
  saveFileText,
  readImagePreview,
  createDirectory,
  createFile,
  renameFile,
  deleteFile,
  copyFile,
  moveFile,
  statServerObject,
  validateTransferFileName,
  uploadServerFile,
  downloadServerFile,
  isSameOrDescendantPath,
  validateFileListResponse,
  validateServerInfoResponse,
  requestJson,
  MAX_EDITABLE_FILE_BYTES,
  MAX_IMAGE_PREVIEW_BYTES,
  validateTextFileResponse
};
