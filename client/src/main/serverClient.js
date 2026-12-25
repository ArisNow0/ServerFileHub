const { setTimeout: delay } = require('node:timers/promises');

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

async function requestJson(baseUrl, token, path, timeoutMs = 8000) {
  const url = `${baseUrl}${path}`;
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;

  let response;
  try {
    response = await fetch(url, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(timeoutMs)
    });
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
    throw connectionError('api', 'Сервер вернул некорректный ответ API.');
  }
  if (response.status === 401) {
    throw connectionError('authentication', 'Неверный API Token.');
  }
  if (!response.ok) {
    throw connectionError('api', body?.message || 'Ошибка API сервера.');
  }
  return body;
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

module.exports = { normalizeServerUrl, connectToServer, requestJson };
