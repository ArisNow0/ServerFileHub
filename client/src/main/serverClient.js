const { setTimeout: delay } = require('node:timers/promises');
const path = require('node:path');

const FILE_OPERATION_TIMEOUT_MS = 60000;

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
  const requestOptions = {
    method: options.method || 'GET',
    headers,
    signal: AbortSignal.timeout(timeoutMs)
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
  const info = await requestJson(baseUrl, config.token, '/api/server/info', config.timeoutMs);
  return { health, info, baseUrl };
}

module.exports = {
  normalizeServerUrl,
  normalizeDirectoryPath,
  connectToServer,
  listServerDirectory,
  createDirectory,
  createFile,
  renameFile,
  deleteFile,
  copyFile,
  moveFile,
  isSameOrDescendantPath,
  validateFileListResponse,
  requestJson
};
