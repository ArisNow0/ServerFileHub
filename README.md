# ServerFileHub

ServerFileHub — настольный файловый менеджер для работы с каталогами Ubuntu Server из Windows. Сервер использует Node.js и Express, клиент — Electron и обычные HTML, CSS и JavaScript.

## Состояние

Завершены Backend Core, File API и Transfer API: конфигурация запуска, Bearer-авторизация, единый формат ошибок, health-информация, информация о сервере, guard для файловых путей, операции просмотра/создания/переименования/удаления и потоковые upload/download вместе с copy/move.
В клиенте интегрированы четыре HTML-экрана: подключение, файлы, передачи и обзор сервера. Навигация и подключение работают; страницы файлов, передач и мониторинга пока показывают явно обозначенные демонстрационные данные и не выполняют операций с сервером.

## Структура

- `server/` — серверный пакет и пример конфигурации.
- `client/` — пакет настольного приложения.
- `docs/` — описание API, установки и разработки.
- `scripts/` — проверки структуры проекта.

## Подготовка

Установите Node.js 24 LTS и pnpm 11.25.0. Из корня проекта:

```powershell
pnpm install --frozen-lockfile
node --test scripts/project.test.cjs
```

Для локальной конфигурации скопируйте `server/.env.example` в `server/.env` и задайте существующий абсолютный путь к каталогу данных в `ROOT_DIR`. Пример содержит путь для Ubuntu.
Укажите непустой случайный `API_TOKEN`. Токен передавайте только заголовком `Authorization: Bearer <API_TOKEN>` и не публикуйте его в URL, логах или репозитории.

Запуск из корня проекта

```powershell
npm run dev
```

Проверка в другом терминале

```powershell
curl.exe http://localhost:3000/api/health
curl.exe -H "Authorization: Bearer <ВАШ_API_TOKEN>" http://localhost:3000/api/server/info
npm test
```

Для обычного запуска используйте `npm start`. Серверный пакет также поддерживает запуск из каталога `server`.

Установка должна запускать `postinstall` Electron, который загружает приложение `electron.exe`. Workspace разрешает этот install script; не используйте `--ignore-scripts`, иначе Electron не запустится.

Подключение Electron-клиента и ограничения Stage 6.1 описаны в [руководстве клиента](docs/CLIENT.md). Подробнее: [разработка](docs/DEVELOPMENT.md), [установка](docs/INSTALL.md), [план API](docs/API.md).
