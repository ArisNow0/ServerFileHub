# Установка

## Ubuntu Server

Для разработки сервера потребуется Node.js 24 LTS и pnpm 11.25.0. После получения исходников выполните из корня проекта:

```sh
pnpm install --frozen-lockfile
cp server/.env.example server/.env
```

Укажите в `server/.env` порт и путь к каталогу данных. Инструкция запуска службы и unit для systemd будут подготовлены на этапе сборки.

## Windows

Клиент запускается из корня проекта командой `pnpm dev:client`. Установка зависимостей должна выполнять Electron `postinstall`; не используйте `--ignore-scripts`, иначе бинарник Electron не будет загружен. Для разработки используйте версии инструментов из [DEVELOPMENT.md](DEVELOPMENT.md).
