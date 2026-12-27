 <div align="center">
  <img src="logo.png" alt="ServerFileHub" width="128">

  # ServerFileHub

  **A desktop file manager for remote file management on Linux and Windows servers.**

  [![GitHub release](https://img.shields.io/github/v/release/ArisNow0/ServerFileHub?include_prereleases&sort=semver)](https://github.com/ArisNow0/ServerFileHub/releases)
  [![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
  [![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20Linux-1f6feb)](#requirements)
</div>

ServerFileHub consists of an HTTP server built with Node.js and a desktop client built with Electron. The client connects using a Bearer token and provides a file manager, transfer queue, server metrics monitoring, and an interactive terminal.

## Features

- Navigate through a single directory or multiple drives using tabs, search, and sorting.
- Preview images and edit UTF-8 text files with Prism syntax highlighting and version conflict protection.
- Upload and download files, resume transfers, retry failed operations, use Drag & Drop, and integrate with the Windows clipboard.
- Global search with filters for file name, type, size, and modification time.
- Monitor server CPU, memory, disk, and network usage.
- Interactive terminal: PowerShell with ConPTY on Windows or an SSH console on Linux.
- [Autostart](#autostart) runs saved scripts in separate console sessions when the server starts.
- Interface available in English, Russian, German, Polish, Ukrainian, and Chinese.

## Project Structure

| Component | Technologies | Purpose |
|---|---|---|
| `server/` | Node.js 24, Express 5 | HTTP API, file operations, and terminal sessions |
| `client/` | Electron 39, HTML, CSS, JavaScript | Desktop application for Windows and Linux |
| `docs/` | Markdown | Installation, client, API, and development documentation |
| `scripts/` | Node.js | ZIP and TAR.GZ release packaging |

## Requirements

- **Desktop client:** Windows or Linux on x64.
- **Server:** Node.js `24 LTS` on Linux or Windows.
- **Server dependencies:** npm (included with Node.js). pnpm `11.25.0` is used for the complete development workspace.
- The server account must have sufficient permissions to access the directories you want to manage.

## Quick Start

The server can be installed and started independently using npm. You do not need pnpm to run the server.

### 1. Install server dependencies

Open a terminal in the `server/` directory:

```powershell
cd server
npm.cmd install
```

On Linux:

```sh
cd server
npm install
```

### 2. Configure the server

While inside the `server/` directory, create the environment file.

**Windows PowerShell:**

```powershell
Copy-Item .env.example .env
```

**Linux:**

```sh
cp .env.example .env
```

Edit `server/.env` and set the following values:

```dotenv
HOST=127.0.0.1
PORT=3000
ROOT_DIR=Directory
API_TOKEN=your-long-random-token
NODE_ENV=development
```

`ROOT_DIR` must point to an existing directory. Use an absolute path on the machine running the server.

For multiple directories or drives, use `ROOT_DIRS` instead:

**Windows:**

```dotenv
ROOT_DIRS='{"C":"C:/","D":"D:/","Games":"E:/Games"}'
```

**Linux:**

```dotenv
ROOT_DIRS='{"Data":"/srv/data","Backup":"/mnt/backup","Media":"/mnt/media"}'
```

By default, `HOST=127.0.0.1` allows connections only from the same machine.

To allow connections from other devices, set:

```dotenv
HOST=0.0.0.0
```

When enabling remote access, configure HTTPS or an HTTPS reverse proxy and restrict network access appropriately.

See the [installation guide](docs/INSTALL.md) for TLS configuration and the complete list of server options.

### 3. Start the server

Run this command from the `server/` directory:

**Windows PowerShell:**

```powershell
npm.cmd start
```

**Linux:**

```sh
npm start
```

Check server availability from the machine hosting the server:

```powershell
curl.exe http://127.0.0.1:3000/api/health
```

### 4. Start the client

The Electron client is a separate package.

To install the complete development workspace, follow [DEVELOPMENT.md](docs/DEVELOPMENT.md).

Start the client:

```powershell
pnpm dev:client
```

In the connection form, enter the server address, port `3000`, and the same token configured in `API_TOKEN`.

For a local connection, use `127.0.0.1`. For a remote server, enter its accessible IP address or hostname and use HTTPS when connecting over an untrusted network.

## Autostart

ServerFileHub can start at Windows sign-in or Linux boot. Once the server starts, it runs each enabled script once in its own named console session, even when the desktop client is closed. Each server can store up to 16 scripts.

### Create and run a script

1. Set a separate `CONSOLE_PASSWORD` of at least 12 characters in `server/.env` and restart the server.
2. Connect in the desktop client, open **Autostart** in the sidebar and sign in with your console credentials.
3. Select **New script**, enter a name and add PowerShell commands on Windows or Bash commands on Linux. For a quick test, name the script **Startup check** and enter `echo "Server started"`.
4. Leave **Run when ServerFileHub starts** checked and select **Save**. The script will run at the next server start. Select **Run** to try it immediately.
5. Select **Open console** or choose **Startup check** from the console session list to see the output and enter more commands. Closing the window leaves the session running.

Scripts start in `ROOT_DIR` under the server account. Edits apply on the next run. **Stop** ends the current session. To skip future automatic runs, clear the startup checkbox and save.

### Start the server automatically

Stop the manually started server first so the port is free. From the `server/` directory, run the installer for your platform.

**Windows PowerShell** starts the server at sign-in for the current user.

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\install-autostart.ps1
```

**Linux** starts the server at boot through systemd.

```sh
bash ./install-autostart.sh
```

Linux scripts require `node-pty` and a non-root service account. Sign in to the console over SSH as that same user. See the [installation guide](docs/INSTALL.md#autostart-scripts) for setup details and [automatic startup and recovery](docs/INSTALL.md#automatic-startup-and-recovery) for logs and removal.

## Windows PowerShell: npm Execution Policy Error

If you encounter an error similar to:

```text
npm.ps1 cannot be loaded because running scripts is disabled on this system.
```

This is a PowerShell execution policy restriction, not a ServerFileHub or npm installation error.

Use `npm.cmd` instead of `npm` in PowerShell:

```powershell
npm.cmd install
npm.cmd start
```

For development:

```powershell
npm.cmd run dev
```

This workaround does not require changing your PowerShell execution policy.

## Installing a Release

Prebuilt packages are published on [GitHub Releases](https://github.com/ArisNow0/ServerFileHub/releases).

- **Windows client:** Extract the entire ZIP archive and run `ServerFileHub.exe`.
- **Linux client:** Extract the client TAR.GZ archive and run `./serverfilehub` from the extracted folder.
- **Server:** Extract the TAR.GZ archive into a separate directory, open a terminal in the extracted server directory, and follow the [installation guide](docs/INSTALL.md).

Do not run the extracted client from a temporary directory or directly from an archive without extracting all package files.

## Development

For the complete development workspace, install dependencies with pnpm from the project root:

```powershell
pnpm install --frozen-lockfile
```

Start the server with automatic restarts when files change.

From the `server/` directory:

```powershell
npm.cmd install
npm.cmd run dev
```

On Linux:

```sh
npm install
npm run dev
```

Start the client from the project root after installing the complete workspace:

```powershell
pnpm dev:client
```

Build both x64 clients and the server from the project root on Windows after installing workspace dependencies:

```powershell
.\build.bat 1.3.0 2.1.0
```

The first version applies to both clients. The second applies to the server. This example creates three archives:

- `Releases/client/v1.3.0/ServerFileHub-client-1.3.0-win-x64.zip`
- `Releases/client/v1.3.0/ServerFileHub-client-1.3.0-linux-x64.tar.gz`
- `Releases/server/v2.1.0/ServerFileHub-server-2.1.0.tar.gz`

Use `-` in place of either version to skip that component. Run `build.bat` without arguments to choose versions interactively.

Additional commands and verification procedures are described in the [development guide](docs/DEVELOPMENT.md).

## Security

- File operations are restricted to directories configured through `ROOT_DIR` or `ROOT_DIRS`.
- The API is protected by a Bearer token, which is never transmitted in URLs.
- Interactive terminal access requires a separate `CONSOLE_PASSWORD` with a minimum length of 12 characters.
- The terminal executes commands with the permissions of the server's operating system account and may access resources outside the configured file directories.
- Use HTTPS or an HTTPS reverse proxy for remote access.
- Do not expose `.env` files, private TLS keys, or stored authentication tokens.

## Documentation

- [Server installation and drive configuration](docs/INSTALL.md)
- [Electron client features and configuration](docs/CLIENT.md)
- [HTTP API](docs/API.md)
- [Development environment and translations](docs/DEVELOPMENT.md)

## License

This project is distributed under the [MIT License](LICENSE).
