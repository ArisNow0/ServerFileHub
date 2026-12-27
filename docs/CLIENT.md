**# Electron Client**

**## Installation**

From the project root, if pnpm is available:

```powershell
pnpm install --frozen-lockfile
```

npm commands are also available in this environment:

```powershell
npm.cmd --prefix client start
```

Do not use `--ignore-scripts`: Electron downloads the `electron.exe` binary during postinstall. If the package policy blocks build scripts, approve `electron` (`pnpm approve-builds electron`) and repeat the installation. To verify the installation, use `pnpm --filter server-file-hub-client exec electron --version`.

Electron can be launched from the project root:

```powershell
npm run dev:client
```

Or from the `client` directory:

```powershell
npm start
```

Before connecting, start the Ubuntu API and configure an existing `ROOT_DIR`, a non-empty `API_TOKEN`, and the required `PORT`.

**## Connection**

On the Connection screen, enter the server hostname or IP address and port, for example:

```text
Address: 192.168.1.100

Port: 3000
```

Enter the Bearer token from `API_TOKEN`. The token is transmitted in the `Authorization: Bearer ...` header; it is not included in the URL.

The client sequentially checks `/api/health` and `/api/server/info`. After a successful connection, the address, API version, Node.js version, platform, and uptime are displayed, and the Files screen opens. To return to the form, use the connection card in the sidebar. The application navigates between pages within the same window.

The save checkbox stores the address and token. Saved servers are displayed on the Connection page; selecting a saved entry connects to it without displaying the token. If `safeStorage` is unavailable, the token is not stored in plaintext.

**## Storage**

The address and connection name are stored in an Electron settings file. The API token is encrypted using Electron `safeStorage` and stored separately. The regular JSON file does not contain the token.

If `safeStorage` is unavailable, saving is skipped. Connecting without saving remains available. Do not store tokens in the repository or send them through URLs.

Use the trash button next to a saved server and confirm to remove its address and saved API token. An active connection continues until you disconnect.

**## Security**

- `contextIsolation: true`
- `nodeIntegration: false`
- `sandbox: true`
- The Renderer does not receive Node.js APIs.
- Preload exposes only restricted methods for connection, navigation, file listing, and storage.
- Tokens are not included in logs or transmitted through URLs.

**## State and Navigation Stage 6.2**

The Main Process owns the application's unified state: `connectionStatus`, `currentPage`, `serverInfo`, and `lastConnectionError`. The status can be `disconnected`, `connecting`, `connected`, `auth_error`, or `connection_error`. The Renderer receives only a state snapshot without the API Token; the secret remains in the Main Process, and saved tokens are loaded through `safeStorage`.

Navigation between Connection, Files, Transfers, and Server Overview is performed through a restricted IPC navigation method, with pages loaded in the same BrowserWindow. Without an active connection, the Main Process redirects navigation to Connection. After checking `/api/health` and the authenticated `/api/server/info`, the application opens Files. The connection is periodically rechecked; after losing connectivity, the state changes to an error and the application returns to Connection. On Connection, the Disconnect button terminates the connection.

Global notifications have Success, Error, Warning, and Info levels. Connection errors remain on screen until dismissed by the user; notifications of other levels disappear automatically. Main Process diagnostics do not include the API Token.

**## File Browser Stage 6.3**

If `ROOT_DIRS` is configured on the server, the top bar in Files displays drive and folder tabs. Locations and `..` at the top level return to the location list. When Remember directory is enabled, each tab remembers its last directory until disconnected from the server. Drag a file onto a tab to move it into that directory, or hold Ctrl to copy it. In the destination field, specify a path including the location name, for example `/Backup/photos`.

- The Files page loads the current directory through `GET /api/files/list?path=...`. The request goes through a dedicated IPC method; the Bearer token remains in the Main Process.
- A directory opens with a double-click on a folder; breadcrumbs and `Backspace`/`Alt+Left` return to the parent directory. The Refresh button repeats the request.
- List/Grid, current-directory search, sorting by name/type/size/date, and selection operate locally on the retrieved list.
- `Ctrl+A`/`Cmd+A` selects visible search results, `Ctrl`/`Cmd`+click adds or removes items from the selection, `Shift`+click selects a range, and `Escape` clears the selection.
- The list includes only information from the API response. Missing values are displayed as `—`; file names are rendered as text, not HTML.
- If an error occurs, the list is preserved; a notification explains the problem, and Refresh allows the request to be repeated.

**## File Operations Stage 6.4**

- New Folder and New File create an empty folder or file in the current directory. Rename is available for a single selected file or folder through the context menu.
- Delete processes selected items sequentially. The Main Process displays a system confirmation dialog before the request; deleting a folder includes its contents only after confirmation. The result is displayed for each item, including in cases of partial success.
- Copy and Move accept a target root-relative directory path, for example `/backups`; the source name is preserved. Bulk operations are performed one object per request, and conflicts and errors remain visible.
- Copy Path places the selected object's server path into the local clipboard.
- All operations go through dedicated Preload/IPC and ServerClient methods. The API Token remains in the Main Process; the Main Process validates input paths and names, while the server independently revalidates path and filesystem security.
- File operations use the existing `/api/files/mkdir`, `/create`, `/rename`, `/delete`, `/copy`, and `/move` endpoints. Overwriting during Copy/Move is not performed; copying or moving a directory into itself or one of its descendants is prohibited.

**## File Transfers Stage 6.5**

- Upload opens a system file selection dialog in the Main Process; the destination directory is specified using a root-relative path. Download opens a separate Save Dialog for each selected file; directories and symbolic links are not downloaded as files.
- Transfers use streams through ServerClient. Download saves the file alongside the selected destination under a temporary name and publishes it after verifying its size.
- The Main Process stores the queue and history of completed tasks until the application is closed. By default, two tasks run simultaneously. Incomplete transfers that support Resume are restored from the journal.
- Cancel stops the stream and scheduled retries, removes the local partial copy, and requests deletion of the Upload session. If the server is unavailable, the session expires after 24 hours.

**## Drag & Drop Stage 7.1–7.3**

- In Files, drag a row or tile onto a folder to move the object. Hold Ctrl while releasing the mouse button to copy it. If the source object is selected, the operation applies to the entire selection. In case of a conflict, you can cancel the operation or skip items with duplicate names.
- Drag up to 100 files from Windows Explorer onto a folder or an empty area of the list. In the latter case, files are uploaded to the currently open directory. Local folders and links are rejected. Upload and cancellation are available in Transfers.
- To transfer files to Windows, click the monitor icon next to a file name. The client downloads a temporary copy through Transfers. Once the green checkmark appears, drag the icon into Explorer or onto the desktop. To transfer multiple files, select them and use the icon of one of the selected files.
- Prepared copies are available for another drag gesture for five minutes. After Windows paths are transferred, the client stores temporary files until cleanup after 24 hours. Checks are performed at startup and every hour. Electron does not report the final path or result of the system Drop operation.

**## Clipboard and Files Keyboard Shortcuts**

- Ctrl+C and Ctrl+X store selected server paths in the memory of the current connection. Cut items are displayed semi-transparently. Ctrl+V copies or moves them into the currently open folder. After a partial move, only paths that were not moved remain in the clipboard.
- On Windows, the client reads the Explorer file list through CF_HDROP. A new system file selection takes priority over previously selected server objects. Ctrl+V uploads up to 100 regular files through Transfers. When cutting files in Explorer, the original files remain on the computer.
- To save server files to the PC, select Paste to Windows from the Files context menu. The client opens a save dialog for each file. To transfer folders, create an archive on the server first.
- Ctrl+A selects visible items. F2 renames, Delete requests deletion confirmation, Ctrl+Shift+N creates a folder, Enter opens an object, Backspace returns to the parent folder, and Ctrl+R refreshes the list. Escape closes a dialog or clears the selection. Text commands apply inside input fields and the editor.

**## Queue and Settings**

- In Settings → General → Interface language, you can select a language from the available dictionaries. After saving, the current page reloads, and new console windows use the selected language.
- Transfer settings are stored in `transfer-settings.json` inside Electron `userData`. Main validates the values and writes the file through a temporary file and rename. If reading a corrupted JSON file fails, default values are applied. Tokens are stored separately.
- The Upload limit is the lower of the user-defined limit and the server's `MAX_UPLOAD_SIZE`. Unlimited disables the client-side limit. Upload and Download speeds are configured per transfer. Changes take effect when the next attempt starts. The number of slots can be changed from 1 to 10. When the limit is reduced, current tasks are allowed to finish, while new tasks wait for an available slot.
- The download folder determines the initial path of the system dialog. When file names conflict, the available options are to request a decision, skip, automatically append a number, or replace with separate confirmation. Replacing files on the server requires an updated API.
- Maximum retry attempts specifies the number of automatic retries after the initial attempt. During Retry delay, a task releases its slot. Transfers displays the attempt number, next retry time, and countdown. Automatic retries handle HTTP 429, 502, 503, 504, temporary session unavailability, and network failures during downloads or active Upload sessions. For temporary Drag & Drop files, retry preparation is started again using the monitor icon.

**## Resume and Global Search**

- On a server with `resumableTransfers`, the client sends Upload data in 4 MiB chunks and checks the confirmed offset before resuming. Download uses Range and ETag. The client saves the prefix checksum when stopping and approximately every 4 MiB. If the application terminates unexpectedly, the client verifies the saved prefix and discards any unconfirmed trailing data.
- Electron encrypts the incomplete transfer journal in `userData/transfer-journal` using safeStorage. Records contain paths, server address, size, offset, identifiers, attempt number, and source version. The API Token is stored separately. If safeStorage or server support is unavailable, regular streaming transfers without Resume are used.
- After restarting, connect to the original server and open Transfers. For Interrupted entries, select Resume or Cancel. When resuming, the client verifies the source and partial copy. If the file has changed, start a new transfer after verification.
- In Files, open Global Search. By default, the search covers the entire ROOT_DIR. You can specify a directory, part of a file name, extension, type, size range in bytes, and modification dates. Load More adds the next page. Sorting applies to loaded results. Open and the Actions menu navigate to the parent directory and use the standard Files commands.

## Autostart

Open **Autostart** from the sidebar and sign in with your console credentials. Select **New script**, enter a name and PowerShell or Bash commands, then save. Each server can store up to 16 scripts. The startup checkbox is enabled by default for new scripts.

Enabled scripts start once when ServerFileHub starts, even when the client is closed. Each script has its own named console session. Use **Run** to start a saved script immediately and **Open console** to join its session. The same session appears by name in the console list. Closing the window leaves it running.

Edits apply on the next launch. **Stop** terminates the current session. Clear the startup checkbox and save to skip future automatic launches. Stop a running script before deleting it.

## Console

After connecting, select Console from the sidebar. On Linux, enter the username, its password, and the console password. On Windows, enter the console password. The client uses the API Token of the current connection.

In Files, the sidebar Console button starts a session in the current folder. Right-click a folder or disk and select **Open console here** to start there without navigating into it. Right-click empty space in a folder to use the current folder. New sessions in that window start in the same folder.

After the first successful login, the client encrypts the login credentials through Electron safeStorage and stores them in the Windows Credential Manager until the OS account is logged out. The entry is bound to the server address, platform, and current API Token. New windows and reconnections after restarting the application use this entry. If the storage is unavailable or the entry exceeds its size limit, the client remembers the login only until the application is closed. The Forget login button deletes the login credentials and closes all open consoles for this server. If the server rejects the saved password, the client displays the login form again.

Opening Console or selecting New window creates a session. Use the session list to switch to any running session available to your account. New session starts another shell in the same window. Up to four shells can run on each server, including detached sessions. When all slots are in use, select an existing session.

Closing a window or selecting Disconnect leaves the shell running. Reconnect returns to the last selected session if it is still running. The server restores the current screen, cursor position and recent scrollback. Windows connected to the same session share input, output and terminal size.

Select End session or run `exit` to close the shell for all attached windows. Stopping the server ends its sessions. Ctrl+C copies selected text. With no selection, Ctrl+C interrupts the running command. Ctrl+V pastes text. Ctrl+Shift+C and Ctrl+Shift+V also work.

**## Other Pages and Limitations**

- `Connection` checks API availability and Bearer authentication.
- `Transfers` displays transfers from the current session and restored records. `Server Overview` provides CPU, RAM, disk usage for `ROOT_DIR`, network, OS information, system uptime, and API uptime. Data is updated every 15 seconds and on button press. CPU and RAM charts retain up to 24 measurements in the open tab.
- On Linux, the network displays total traffic across interfaces excluding loopback. On Windows, it displays traffic from ServerFileHub HTTP connections. An updated server is required to display metrics.
- HTML pages use separate embedded CSS and CSP; external CDN fonts and Tailwind require network access.
- The Main Process allows navigation only between four local HTML pages and blocks new windows/remote navigation. Connection checks request resource metrics only on the Server Overview tab.
