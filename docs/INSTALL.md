# Installation

## Install the server from a release archive

Extract `ServerFileHub-server-*.tar.gz` into a new directory and install Node.js 24 LTS. Run the following command in the directory containing `package.json` to install production dependencies.

```sh
npm ci --omit=dev --ignore-scripts
```

On Linux, run `cp .env.example .env`. On Windows, run `Copy-Item .env.example .env` in PowerShell. Set `ROOT_DIR` to the absolute path of an existing directory and generate a random, non-empty `API_TOKEN`. When upgrading, reuse your existing configuration. Start the server with `npm start`.

## Run the server from source on Ubuntu

For server development, install Node.js 24 LTS and pnpm 11.25.0. Run these commands from the repository root.

```sh
pnpm install --frozen-lockfile
cp server/.env.example server/.env
```

Set the port, data directory and `API_TOKEN` in `server/.env`. Run `pnpm start` from the repository root.

## Windows

To run the client from source, use `pnpm dev:client` from the repository root. Electron downloads its binary during `postinstall`, so install dependencies with scripts enabled. See [DEVELOPMENT.md](DEVELOPMENT.md) for the required versions.

## Multiple drives and directories

In the server's `.env` file, set `ROOT_DIRS` to a JSON object that maps tab names to absolute paths. Restart the server and reconnect the client after making changes. When set, `ROOT_DIRS` takes precedence over `ROOT_DIR`. Otherwise, the server exposes a single root directory.

Windows

```dotenv
ROOT_DIRS='{"C":"C:/","D":"D:/","Games":"E:/Games"}'
```

Linux

```dotenv
ROOT_DIRS='{"Data":"/srv/data","Backup":"/mnt/backup","Media":"/mnt/media"}'
```

You can configure up to 32 existing directories. Use unique names without slashes or colons. Use forward slashes in Windows paths. Exposing an entire drive grants access to every directory the server account can access on that drive. The file API hides the configuration file and private TLS key. Server Overview shows disk usage for the first location. Windows PowerShell starts in the first directory.

## Server console

Leave `CONSOLE_PASSWORD` empty to disable the console. To enable it, set a separate password of 12 to 1024 characters in the server's `.env` file and restart the server. Use a password different from `API_TOKEN`. Store the configuration and private TLS key outside `ROOT_DIR`.

For remote access, use HTTPS with a trusted certificate. To serve HTTPS directly, set both of the following variables in `.env`.

Set `TLS_CERT_FILE` to the PEM file containing the server certificate and intermediate certificate chain. Set `TLS_KEY_FILE` to the matching private key. The certificate identifies the server and the key enables a secure connection. Both paths refer to files on the server. Restrict access to the private key to the service account and administrators. In the client, use an `https://` address with the hostname listed on the certificate.

```dotenv
TLS_CERT_FILE=/path/to/fullchain.pem
TLS_KEY_FILE=/path/to/privkey.pem
```

On Windows, use absolute paths with forward slashes, such as `D:/certs/fullchain.pem`. If you use a reverse proxy, forward HTTPS requests and WebSocket upgrades to the server bound to `127.0.0.1`. For local connections on the same computer, use `http://127.0.0.1:3000`.

- **Linux** requires a local OpenSSH server at `127.0.0.1:22` with password authentication enabled for the user and a readable public key at `/etc/ssh/ssh_host_ed25519_key.pub`. ServerFileHub verifies the key and opens an interactive session for the user. Root login is disabled.
- **Windows** uses Windows PowerShell and ConPTY. The terminal starts in `ROOT_DIR` with the permissions of the account running ServerFileHub. Run the service under a dedicated account with only the permissions it needs.

The console can access every resource available to the operating system account, including paths outside `ROOT_DIR`. The file API's directory restrictions apply only to file operations.
