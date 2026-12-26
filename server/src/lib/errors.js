const messages = Object.freeze({
  400: ['BAD_REQUEST', 'Некорректный запрос.'],
  401: ['UNAUTHORIZED', 'Требуется авторизация.'],
  403: ['FORBIDDEN', 'Доступ запрещён.'],
  404: ['NOT_FOUND', 'Ресурс не найден.'],
  409: ['CONFLICT', 'Конфликт состояния ресурса.'],
  410: ['EXPIRED', 'Срок действия сессии истёк.'],
  412: ['FILE_CHANGED', 'Файл изменился.'],
  416: ['INVALID_RANGE', 'Недопустимый диапазон.'],
  413: ['PAYLOAD_TOO_LARGE', 'Размер запроса превышает допустимый.'],
  500: ['INTERNAL_SERVER_ERROR', 'Внутренняя ошибка сервера.']
});

class HttpError extends Error {
  constructor(status, message, code) {
    const [defaultCode, defaultMessage] = messages[status] ?? messages[500];
    super(message ?? defaultMessage);
    this.status = messages[status] ? status : 500;
    this.code = code ?? defaultCode;
  }
}

function errorHandler(error, req, res, next) {
  if (res.headersSent) return next(error);
  let mapped = error;
  if (error?.type === 'entity.parse.failed') mapped = new HttpError(400);
  else if (error?.type === 'entity.too.large') mapped = new HttpError(413);
  else if (error?.type === 'charset.unsupported') {
    mapped = new HttpError(400, 'Неподдерживаемая кодировка запроса.', 'UNSUPPORTED_ENCODING');
  }
  else if (!(error instanceof HttpError)) mapped = new HttpError(500);
  res.status(mapped.status).json({ error: mapped.code, message: mapped.message });
}

module.exports = { HttpError, errorHandler };
