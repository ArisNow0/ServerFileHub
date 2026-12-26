**# Development**

**## Environment**

Use Node.js 24 LTS and pnpm 11.25.0. The `server` and `client` packages are combined into a pnpm workspace; the shared `pnpm-lock.yaml` file locks dependency versions.

**## Commands**

```powershell
pnpm install --frozen-lockfile
```

The workspace allows installation scripts for Electron, Koffi, and electron-winstaller. When developing the client, install dependencies without `--ignore-scripts`.

For local configuration, copy `server/.env.example` to `server/.env`. Set an existing absolute path in `ROOT_DIR`, a non-empty random `API_TOKEN`, as well as `HOST`, `PORT`, and `NODE_ENV`. Environment variables take precedence over values from the file. An empty token, invalid port, or non-existent root directory will prevent startup.

The upload limit is configured through `MAX_UPLOAD_SIZE` in bytes. The default is 10 GiB (`10737418240` bytes). The value can be changed in `server/.env`, for example, `MAX_UPLOAD_SIZE=21474836480` for a 20 GiB limit; restart the server after making changes. The server disk must also have sufficient free space.

Run from the project root:

```powershell
npm run dev
npm start
```

Run these commands separately. To check the response, use `curl [http://localhost:3000/api/health](http://localhost:3000/api/health)`. In PowerShell, you can invoke `curl.exe`.

Authentication is performed using the `Authorization: Bearer <API_TOKEN>` header only on protected routes. `/api/health` remains publicly accessible.

```powershell
curl.exe -H "Authorization: Bearer <YOUR_API_TOKEN>" [http://localhost:3000/api/server/info](http://localhost:3000/api/server/info)
```

The `fsGuard` module allows operations only within `ROOT_DIR`, normalizes relative and absolute paths, and checks existing path components and symbolic links. A non-existent final path is allowed for future creation. Operations on `ROOT_DIR` itself are prohibited.

The `fileService` module performs file operations through `fs/promises`; HTTP routes are located in `routes/files.js`. `lstat` is used for list and stat operations, so symbolic links do not expose the contents of their targets. Empty file creation uses the exclusive flag, renaming checks the destination object before the operation, and recursive deletion processes child links as separate objects.

The editor uses the restricted `/api/files/read` and `/api/files/write` endpoints: regular UTF-8 files only, up to 1 MiB. Content is validated using its SHA-256 version, and saving is performed through a temporary file followed by `rename`. The `/api/files/preview` endpoint accepts only images with recognized extensions and a maximum size of 8 MiB. Symbolic links are prohibited for these operations; the Renderer invokes them only through specific Preload/IPC methods, while the Bearer token remains in the Main Process.

Local `prismjs` is included only with the required language grammars for syntax highlighting in the editor. Files are not executed. The text editor remains size-limited; unknown file types are offered for download.

Guard security is based on validation before an operation. If a directory or symbolic link changes after validation (TOCTOU), a simple check cannot fully eliminate the race condition: file operations require repeated validation and, where possible, file descriptors or OS-level directory-relative access.

Write version validation serializes competing saves within a single process, but it is not an inter-process lock. An external process can modify a file between the final validation and the atomic `rename`; Node.js does not provide a portable `openat2`-like comparison and replacement mechanism relative to a pinned directory descriptor here.

**## Translations**

Dictionaries are located in `client/src/locales/`. The original English string serves as the key. In `en.json`, the value matches the key. In translations, change only the values and preserve variables such as `{name}` and `{count}`. If a translation is unavailable, the interface displays the English text.

To add a new language, copy `en.json` into the same directory and name the copy using the BCP 47 language code, for example, `fr.json` or `pt-BR.json`. Translate the values and verify the keys and variables. After restarting, the client will automatically add the language to Settings → General → Interface language.

**## Development Workflow**

1. Backend Core: HTTP server startup and configuration loading.
2. File API: browsing and modifying files.
3. Transfer API: streaming transfers, copying, and moving.
4. Electron: window, connection, and inter-process communication.
5. File Manager UI: navigation and file operations.
6. Advanced UX: queue, search, sorting, and keyboard shortcuts.
7. Build and installation.

Each stage is accompanied by local checks. Testing on Ubuntu is performed separately when a server is available.