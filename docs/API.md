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

## Файловые маршруты

Все маршруты раздела требуют `Authorization: Bearer YOUR_TOKEN`.
Пути указываются относительно `ROOT_DIR`: `/` обозначает корень, `/games/server.jar` — файл внутри корня.

### `GET /api/files/list`

Параметр запроса:
- `path` — необязательный виртуальный путь, по умолчанию `/`.

Пример:

```http
GET /api/files/list?path=/games
Authorization: Bearer YOUR_TOKEN
```

Ответ содержит только непосредственных детей с сортировкой папок перед файлами и именами по алфавиту.

```json
{
  "path": "/games",
  "items": [
    {"name":"plugins","type":"directory","size":null,"modifiedAt":"2026-12-26T12:00:00.000Z","extension":null},
    {"name":"server.jar","type":"file","size":102400,"modifiedAt":"2026-12-26T12:00:00.000Z","extension":".jar"}
  ]
}
```

Ошибки: 403 для запрещённого или недоступного пути, 404 для отсутствующей или не-директории.

### `GET /api/files/stat`

Параметр запроса `path` обязателен.

```http
GET /api/files/stat?path=/games/server.jar
Authorization: Bearer YOUR_TOKEN
```

Возвращает имя, тип, размер, время изменения и создания, расширение. Символические ссылки определяются через `lstat` и не раскрывают цель.

Ошибки: 400 для отсутствующего пути, 403 для запрещённого пути или ссылки, 404 для отсутствующего объекта.

### `POST /api/files/mkdir`

Тело запроса:

```json
{"path":"/games/new-server"}
```

Создаёт только одну новую папку. Существующий объект даёт 409, отсутствующий родитель даёт 404.

### `POST /api/files/create`

Тело запроса:

```json
{"path":"/games/config.json"}
```

Создаёт пустой файл в режиме exclusive. Повторное создание даёт 409.

### `POST /api/files/rename`

Тело запроса:

```json
{"path":"/games/old-name","newName":"new-name"}
```

`newName` должен быть непустым именем без `/`, `\`, `..` и `.`. Существующий объект назначения даёт 409; переименование `ROOT_DIR` запрещено с 403.

### `DELETE /api/files/delete`

Тело запроса:

```json
{"path":"/games/old-server","recursive":false}
```

По умолчанию удаляются только файл или пустая папка. Для непустой папки передайте `"recursive": true`. Рекурсивное удаление обрабатывает только реальные дочерние объекты, не переходя по символическим ссылкам.

Ответ:

```json
{"path":"/games/old-server","deleted":true}
```

Ошибки: 400 для некорректного тела, 403 для ROOT_DIR или ссылки вне корня, 404 для отсутствующего объекта, 409 для непустой папки или conflict-состояния.

## Transfer маршруты

Все маршруты требуют Bearer-токен.

### `POST /api/files/upload`

Параметр запроса `path` задаёт существующую директорию назначения, например `/games`.

Тело — `multipart/form-data` с одним полем `file`:

```http
POST /api/files/upload?path=/games
Authorization: Bearer YOUR_TOKEN
Content-Type: multipart/form-data; boundary=BOUNDARY
```

Ответ:

```json
{"path":"/games/server.jar","size":102400}
```

Файл передаётся потоком, временно сохраняется внутри `ROOT_DIR`, а затем атомарно перемещается в конечный путь через rename. Повторное имя даёт 409, превышение `MAX_UPLOAD_SIZE` даёт 413, прерванная передача — 400.

### `GET /api/files/download`

Параметр запроса `path` должен указывать существующий файл.

```http
GET /api/files/download?path=/games/server.jar
Authorization: Bearer YOUR_TOKEN
```

Ответ передаётся Readable Stream с заголовками `Content-Type`, `Content-Length` и безопасным `Content-Disposition`. Скачивание директорий и символических ссылок запрещено. Отсутствующий файл даёт 404.

### `POST /api/files/copy`

Тело запроса:

```json
{
  "source": "/games/server.jar",
  "destination": "/backup/server.jar"
}
```

Поддерживаются файлы и директории. Конечный объект не должен существовать. Копирование ROOT_DIR, символических ссылок и директории внутрь самой себя запрещено.

Ответ:

```json
{"source":"/games/server.jar","destination":"/backup/server.jar"}
```

### `POST /api/files/move`

Тело запроса:

```json
{
  "source": "/games/server.jar",
  "destination": "/backup/server.jar"
}
```

Перемещение выполняется через rename. При `EXDEV` используется временная копия назначения внутри контролируемой директории, проверка результата и удаление оригинала только после успеха.

Ответ:

```json
{"source":"/games/server.jar","destination":"/backup/server.jar"}
```

Перезапись, ROOT_DIR и перемещение директории внутрь самой себя запрещены.

Ограничение upload задаётся `MAX_UPLOAD_SIZE` в байтах; значение по умолчанию — `10737418240` (10 ГиБ). Переменную можно изменить в `server/.env`; после изменения перезапустите сервер.

## Реализованные файловые маршруты

| Метод | Маршрут | Назначение |
| --- | --- | --- |
| GET | `/api/files/list` | Список каталога |
| POST | `/api/files/mkdir` | Создание папки |
| POST | `/api/files/create` | Создание файла |
| POST | `/api/files/rename` | Переименование |
| DELETE | `/api/files/delete` | Удаление |
| GET | `/api/files/download` | Скачивание |
| POST | `/api/files/upload` | Загрузка |
| POST | `/api/files/copy` | Копирование |
| POST | `/api/files/move` | Перемещение |
