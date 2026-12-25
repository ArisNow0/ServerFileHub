# HTTP API

Все ответы об ошибках используют формат:

```json
{"error":"ERROR_CODE","message":"Описание ошибки"}
```

## Публичные маршруты

### `GET /api/health`

Не требует авторизации. Возвращает JSON с полями `status` и `version`.

```json
{"status":"ok","version":"0.1.0"}
```

## Защищённые маршруты

Передавайте секрет в заголовке:

```http
Authorization: Bearer YOUR_TOKEN
```

Токен нельзя передавать через URL или query-параметры.

### `GET /api/server/info`

Возвращает версию приложения и Node.js, платформу, архитектуру, время работы процесса и нормализованный `ROOT_DIR`. API-токен и содержимое `.env` не возвращаются.

Пример ответа:

```json
{
  "version": "0.1.0",
  "nodeVersion": "v24.0.0",
  "platform": "linux",
  "architecture": "x64",
  "uptime": 42.5,
  "uptimeSeconds": 42.5,
  "rootDir": "/srv/server-file-hub/data"
}
```

Неизвестные маршруты возвращают HTTP 404. Поддерживаемые коды ошибок: 400, 401, 403, 404, 409, 413 и 500.

## Запланированные маршруты

| Метод | Маршрут | Назначение |
| --- | --- | --- |
| GET | `/api/server/info` | Информация о сервере |
| GET | `/api/files/list` | Список каталога |
| POST | `/api/files/mkdir` | Создание папки |
| POST | `/api/files/create` | Создание файла |
| POST | `/api/files/rename` | Переименование |
| DELETE | `/api/files` | Удаление |
| GET | `/api/files/download` | Скачивание |
| PUT | `/api/files/upload` | Загрузка |
| POST | `/api/files/copy` | Копирование |
| POST | `/api/files/move` | Перемещение |
