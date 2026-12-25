# Electron-клиент

## Установка

Из корня проекта при наличии pnpm:

```powershell
pnpm install --frozen-lockfile
```

В этой среде также доступны npm-команды:

```powershell
npm.cmd --prefix client test
npm.cmd --prefix client start
```

Не используйте `--ignore-scripts`: Electron загружает бинарник `electron.exe` во время postinstall. Если политика пакетов блокирует build scripts, разрешите `electron` (`pnpm approve-builds electron`) и повторите установку. Чтобы проверить установку, используйте `pnpm --filter server-file-hub-client exec electron --version`.

Electron запускается из корня:

```powershell
npm run dev:client
```

Или из каталога `client`:

```powershell
npm start
```

Перед подключением запустите Ubuntu API и задайте существующий `ROOT_DIR`, непустой `API_TOKEN` и нужный `PORT`.

## Подключение

На экране введите полный HTTP(S)-адрес сервера, например:

```text
http://192.168.1.100:3000
```

Введите Bearer-токен из `API_TOKEN`. Токен передаётся в заголовке `Authorization: Bearer ...`; он не включается в URL.

Клиент последовательно проверяет `/api/health` и `/api/server/info`. При успешном подключении отображаются адрес, версия API, Node.js, платформа и uptime.

## Сохранение

Адрес и название подключения сохраняются в файле настроек Electron. API-токен шифруется через Electron `safeStorage` и сохраняется отдельно. Обычный JSON не содержит токен.

Если `safeStorage` недоступен, сохранение не выполняется. Подключение без сохранения остаётся доступно.

Удаление сохранённого подключения удаляет адрес и связанный секрет.

## Безопасность

- `contextIsolation: true`
- `nodeIntegration: false`
- `sandbox: true`
- Renderer не получает Node.js API.
- Preload предоставляет только ограниченные методы подключения и хранения.
- Токены не включаются в логи и не передаются в URL.

На этом этапе экран файлового менеджера, загрузка, скачивание и управление файлами не реализованы.
