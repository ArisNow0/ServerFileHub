# Установка

## Ubuntu Server

Для разработки сервера потребуется Node.js 24 LTS и pnpm 11.25.0. После получения исходников выполните из корня проекта:

```sh
pnpm install --frozen-lockfile --ignore-scripts
cp server/.env.example server/.env
```

Укажите в `server/.env` порт и путь к каталогу данных. Инструкция запуска службы и unit для systemd будут подготовлены на этапе сборки.

## Windows

Клиент будет поставляться установщиком Windows. На этапе подготовки проекта установщик ещё не создан. Для разработки используйте версии инструментов из [DEVELOPMENT.md](DEVELOPMENT.md).
