# Installation

This guide covers two ways to install and run the server:

- **From a release archive:** install the packaged server on a machine that will host it.
- **From source:** run the server directly from the repository. You can use npm without installing pnpm.

The server requires Node.js 24 LTS on Linux or Windows. npm is installed alongside Node.js.

## Install the server from a release archive

1. Extract `ServerFileHub-server-*.tar.gz` into a new directory.
2. Install Node.js 24 LTS if it is not already installed.
3. Open a terminal in the extracted server directory, where `package.json` is located.
4. Install production dependencies:

   ```sh
   npm ci --omit=dev --ignore-scripts
   ```

   This command expects the release archive to include `package-lock.json` alongside `package.json`. If the archive does not contain a lockfile, use `npm install --omit=dev --ignore-scripts` instead.

5. Create the environment file. On Linux:

   ```sh
   cp .env.example .env
   ```

   On Windows PowerShell:

   ```powershell
   Copy-Item .env.example .env
   ```

6. Set `ROOT_DIR` to the absolute path of an existing directory and generate a random, non-empty `API_TOKEN` in `.env`.
7. Start the server:

   ```sh
   npm start
   ```

When upgrading, preserve your existing `.env` file and other server configuration. Do not overwrite it with the example file.

## Run the server from source

### Install dependencies with npm (no pnpm required)

Install Node.js 24 LTS, then run the following commands from the repository root.

**Windows PowerShell:**

```powershell
npm --prefix server install
Copy-Item server/.env.example server/.env
```

**Linux:**

```sh
npm --prefix server install
cp server/.env.example server/.env
```

The `--prefix server` option tells npm to use `server/package.json`. It installs the server's dependencies into `server/node_modules`; running `npm install` in the repository root is not a substitute.

Set `ROOT_DIR` to an absolute path of an existing directory, generate a random non-empty `API_TOKEN`, and configure `HOST`, `PORT`, and `NODE_ENV` in `server/.env`.

Start the server from the repository root:

```sh
npm --prefix server start
```

For development with automatic restarts when server files change:

```sh
npm --prefix server run dev
```

You can also enter the server directory and use its scripts directly:

```sh
cd server
npm install
npm start
```

Run `npm run dev` instead of `npm start` when you want automatic restarts.

### Automatic startup and recovery
The supervisor restarts the server process five seconds after it exits. The Windows scheduled task and Linux systemd service also restart the supervisor if it exits unexpectedly.

Stop any manually started ServerFileHub process before installing autostart. The installer checks the configuration, dependencies and listening address. If the port is already in use, stop the other process or change `PORT` in `.env`.

#### Windows
From the server directory, install the current user's logon task:
```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\install-autostart.ps1
```
The task starts the server immediately and at each sign-in for this Windows user. The server runs under that user's permissions and stays up while the user session is active. Logs are written to `%LOCALAPPDATA%\ServerFileHub\server.log`.
To remove the task and stop its server process:
```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\uninstall-autostart.ps1
```
#### Linux
From the server directory, install and enable the systemd service:
```sh
bash ./install-autostart.sh
```
The installer checks the generated unit with `systemd-analyze verify` before installing it. If an earlier installer produced a bad unit file, replace `install-autostart.sh` with the updated script and run it again from the server directory. The installer replaces the unit, reloads systemd and restarts the service.

To check the service status, run `systemctl status serverfilehub.service --no-pager`.

The script uses `sudo` to register the service, but the server runs as the current user. It starts at boot and restarts after a server or supervisor exit. Use `journalctl -u serverfilehub.service -f` to follow service output. Remove it with:
```sh
bash ./uninstall-autostart.sh
```
### Install the complete development workspace with pnpm (optional)

The repository's complete development workspace uses pnpm 11.25.0. To install dependencies for the workspace, including the Electron client, run this from the repository root:

```sh
pnpm install --frozen-lockfile
```

The npm instructions above are an alternative for the server package only. They do not install the Electron client's dependencies.

## Windows PowerShell note

If PowerShell blocks `npm` because it tries to run the `npm.ps1` script, use `npm.cmd` instead. For example:

```powershell
npm.cmd --prefix server install
npm.cmd --prefix server start
```

## Multiple drives and directories

In the server's `.env` file, set `ROOT_DIRS` to a JSON object that maps tab names to absolute paths. Restart the server and reconnect the client after making changes. When set, `ROOT_DIRS` takes precedence over `ROOT_DIR`. Otherwise, the server exposes a single root directory.

**Windows:**

```dotenv
ROOT_DIRS='{"C":"C:/","D":"D:/","Games":"E:/Games"}'
```

**Linux:**

```dotenv
ROOT_DIRS='{"Data":"/srv/data","Backup":"/mnt/backup","Media":"/mnt/media"}'
```

You can configure up to 32 existing directories. Use unique names without slashes or colons. Use forward slashes in Windows paths. Exposing an entire drive grants access to every directory the server account can access on that drive. The file API hides the configuration file and private TLS key. Server Overview shows disk usage for the first location. Windows PowerShell starts in the first directory.

## Network access and HTTPS

For local connections from the same machine, set `HOST=127.0.0.1` and connect to `http://127.0.0.1:3000` (or the port configured in `.env`). This binding does not accept connections from other devices.

To allow connections from other devices, set `HOST=0.0.0.0` or bind to the appropriate server interface. Restrict access with the host firewall and use HTTPS with a trusted certificate. Do not expose the server's plain HTTP port directly to an untrusted network.

To serve HTTPS directly, set both of the following variables in `.env`:

- `TLS_CERT_FILE`: the PEM file containing the server certificate and intermediate certificate chain.
- `TLS_KEY_FILE`: the matching private key.

Both paths refer to files on the server. Restrict access to the private key to the service account and administrators. In the client, use an `https://` address with the hostname listed on the certificate.

```dotenv
TLS_CERT_FILE=/path/to/fullchain.pem
TLS_KEY_FILE=/path/to/privkey.pem
```

On Windows, use absolute paths with forward slashes, such as `D:/certs/fullchain.pem`. If you use a reverse proxy, forward HTTPS requests and WebSocket upgrades to the server bound to `127.0.0.1`.

## Server console

Leave `CONSOLE_PASSWORD` empty to disable the console. To enable it, set a separate password of 12 to 1024 characters in the server's `.env` file and restart the server. Use a password different from `API_TOKEN`. Store the configuration and private TLS key outside `ROOT_DIR`.

- **Linux** requires a local OpenSSH server at `127.0.0.1:22` with password authentication enabled for the user and a readable public key at `/etc/ssh/ssh_host_ed25519_key.pub`. ServerFileHub verifies the key and opens an interactive session for the user. Root login is disabled.
- **Windows** uses Windows PowerShell and ConPTY. The terminal starts in `ROOT_DIR` with the permissions of the account running ServerFileHub. Run the service under a dedicated account with only the permissions it needs.

The console can access every resource available to the operating system account, including paths outside `ROOT_DIR`. The file API's directory restrictions apply only to file operations.

## Autostart scripts

The server loads enabled scripts when it starts listening. Each runs in a separate terminal in `ROOT_DIR`, under the account running ServerFileHub. The server stores the scripts in `.server-file-hub-sessions/autostart.json` next to `.env`. Keep this file with the server configuration when upgrading. The scripts are plain text.

Windows uses PowerShell. Linux uses Bash and requires a non-root service account, a working `node-pty` installation and the same account for the console SSH login. If dependencies were installed with `--ignore-scripts`, install the native build tools and run `npm rebuild node-pty` in the server directory on Linux.
