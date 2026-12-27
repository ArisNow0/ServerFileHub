**# HTTP API**

All error responses use the following format:

```json
{"error":"ERROR_CODE","message":"Error description"}
```

**## Public Routes**

**### `GET /api/health`**

Does not require authentication. Returns JSON with the `status` and `version` fields.

```json
{"status":"ok","version":"0.1.0"}
```

**## Protected Routes**

Pass the secret in the header:

```http
Authorization: Bearer YOUR_TOKEN
```

The token must not be passed through the URL or query parameters.

**### `GET /api/server/info`**

Returns the application and Node.js versions, platform, architecture, process uptime, and normalized `ROOT_DIR`. The API token and contents of `.env` are not returned.

For Server Overview, use the authenticated request `GET /api/server/info?overview=1`. The `overview` field contains the hostname, OS version, kernel, system uptime in seconds, CPU model, number of logical cores, CPU usage percentage, memory, and filesystem space for `ROOT_DIR` in bytes. On Linux, the average load over 1, 5, and 15 minutes and network traffic excluding loopback are available (`networkScope: host`). On Windows, ServerFileHub HTTP connections are counted (`networkScope: api`). The `inbound` and `outbound` speeds are measured in bytes per second. Unavailable metrics are omitted. Data is collected on request, and the result is reused for one second.

Example response:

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

Unknown routes return HTTP 404. Supported error codes: 400, 401, 403, 404, 409, 413, and 500.

**### `GET /api/console` with WebSocket Upgrade**

When the console is enabled, `GET /api/server/info` returns `consoleEnabled: true`. WebSocket connections require a Bearer token. Use WSS or a loopback connection. With `HOST=0.0.0.0`, the server also allows remote WS connections and reports `consoleRemoteHttpEnabled: true`.

Send `{"type":"login","password":"…","cols":120,"rows":40,"sessions":true}` first. Linux also requires `username` and `userPassword`. The server verifies the Linux account over SSH before listing its sessions. A successful login returns `{"type":"ready","sessions":true}` followed by a `sessions` message. The list updates whenever a session starts, ends or changes its connection status. Each entry contains a UUID `id`, a display `number` and an `attached` flag.

- Send `{"type":"create","cols":120,"rows":40}` to start a shell. Include `userPassword` on Linux. The server returns `limit` when all four slots are occupied.
- When `consoleDirectoryEnabled` is true in the server info, include `directory` in the create message to select a starting folder. Use a Files path such as `/projects` or `/Data/projects` for a named location. The server returns `directory-error` if the path is unavailable, outside the configured locations or points to a file or symbolic link.
- Send `{"type":"attach","id":"…","cols":120,"rows":40}` to switch to an existing session. The server returns `missing` if the session is unavailable.
- Both operations return `{"type":"attached","id":"…","cols":120,"rows":40}` followed by one binary frame containing a snapshot of the current screen and recent scrollback. Reset the terminal to the reported dimensions before writing the snapshot. Later binary frames carry live output. Send input as binary frames. Send `{"type":"resize","cols":120,"rows":40}` to resize the shared terminal. All attached clients receive a `resized` message with the new dimensions.
- Send `{"type":"end","id":"…"}` to terminate the current shell. All attached clients receive an `ended` message. Closing the WebSocket leaves the shell running until it exits, a client ends it or the server stops.

For older clients, omitting `sessions` starts a dedicated shell on login. The server sends `{"type":"ready"}` and ends that shell when the connection closes.

### Console autostart

The authenticated `ready` message includes `autostart: true` for accounts allowed to manage scripts. The server sends an `autostarts` message with a `scripts` array on login and after changes. Each entry includes `id`, `revision`, `name`, `commands`, `enabled` and, while running, `sessionId`. Use the normal `attach` message with this session ID.

- Create a script with `{"type":"autostart","action":"save","name":"Example","commands":"echo ready","enabled":true}`. Include the current `id` and `revision` for edits. Saving applies to the next launch.
- Use `action: "run"` or `action: "delete"` with the current `id` and `revision`. Use `action: "stop"` with `id` and `sessionId` to end the running session.
- Successful saves and deletions return `autostart-saved`. Invalid requests return `autostart-error`. The limit is 16 scripts of up to 10,000 characters each.

**## File Routes**

All routes in this section require `Authorization: Bearer YOUR_TOKEN`.

When `ROOT_DIRS` is configured, the `/api/server/info` response includes `locations` with names and drive indicators. `GET /api/files/list?path=/` returns a list of available locations. Subsequent paths begin with the location name, for example `/C/Users` or `/Backup/archive.zip`. Root entries cannot be deleted, moved, or renamed. Searches under `/` traverse all locations, while copy and move operations support different source and destination locations.

Paths are specified relative to `ROOT_DIR`: `/` represents the root directory, while `/games/server.jar` represents a file inside the root.

**### `GET /api/files/list`**

Query parameter:

- `path` — optional virtual path, defaults to `/`.

Example:

```http
GET /api/files/list?path=/games

Authorization: Bearer YOUR_TOKEN
```

The response contains only immediate children, sorted with directories before files and names in alphabetical order.

```json
{
  "path": "/games",
  "items": [
    {"name":"plugins","type":"directory","size":null,"modifiedAt":"2026-12-26T12:00:00.000Z","extension":null},
    {"name":"server.jar","type":"file","size":102400,"modifiedAt":"2026-12-26T12:00:00.000Z","extension":".jar"}
  ]
}
```

Errors: 403 for a forbidden or inaccessible path, 404 for a missing path or a path that is not a directory.

**### `GET /api/files/stat`**

The `path` query parameter is required.

```http
GET /api/files/stat?path=/games/server.jar

Authorization: Bearer YOUR_TOKEN
```

Returns the name, type, size, modification and creation timestamps, and extension. Symbolic links are identified using `lstat` without resolving their targets.

Errors: 400 for a missing path, 403 for a forbidden path or symbolic link, 404 for a missing object.

**### `GET /api/files/read`**

The `path` query parameter is required. This route is intended for the built-in text editor; UTF-8 files up to 1 MiB are supported.

```http
GET /api/files/read?path=/notes/todo.md

Authorization: Bearer YOUR_TOKEN
```

The response contains UTF-8 `content`, the virtual `path`, `name`, size in bytes, the `writable` flag, and a strong content version in `version`/`ETag`.

```json
{
  "path": "/notes/todo.md",
  "name": "todo.md",
  "content": "Review the deployment plan",
  "version": "\"sha256:...\"",
  "size": 26,
  "writable": true
}
```

Directories, special files, symbolic links, binary data, invalid UTF-8, and files larger than 1 MiB are rejected. The size is limited before reading, and the read stream is terminated if the file grows during the operation.

**### `PUT /api/files/write`**

The `path` parameter is required. Send UTF-8 text as `text/plain` and the original version from the previous response in `If-Match`:

```http
PUT /api/files/write?path=/notes/todo.md

Authorization: Bearer YOUR_TOKEN

Content-Type: text/plain; charset=utf-8

If-Match: "sha256:..."

Updated text
```

The request size is limited to 1 MiB. A successful response contains the new `version`/`ETag` and size. If the content has changed since it was read, the server responds with `409` and the `FILE_CHANGED` error code without replacing the file. Replacement is created in a temporary file in the same directory and performed using `rename`.

**### `GET /api/files/preview`**

The `path` parameter is required. PNG, JPEG, GIF, WEBP, BMP, and SVG files up to 8 MiB are supported. The response contains binary content within this limit, with the MIME type selected based on the extension. Directories, symbolic links, and other extensions are rejected. SVG previews are used only as images, not as HTML documents.

Paths for all content routes are validated relative to `ROOT_DIR`; symbolic links in editor/viewer paths are prohibited. These checks do not eliminate TOCTOU races involving external processes that modify the file tree simultaneously. Version checks and write locks operate within a single server process; they are not inter-process transactions and cannot fully prevent an external file replacement between validation and `rename`.

**### `POST /api/files/mkdir`**

Request body:

```json
{"path":"/games/new-server"}
```

Creates only one new directory. An existing object results in 409, while a missing parent directory results in 404.

**### `POST /api/files/create`**

Request body:

```json
{"path":"/games/config.json"}
```

Creates an empty file in exclusive mode. Attempting to create it again results in 409.

**### `POST /api/files/rename`**

Request body:

```json
{"path":"/games/old-name","newName":"new-name"}
```

`newName` must be a non-empty name without `/`, `\`, `..`, or `.`. An existing destination object results in 409; renaming `ROOT_DIR` is prohibited and results in 403.

**### `DELETE /api/files/delete`**

Request body:

```json
{"path":"/games/old-server","recursive":false}
```

By default, only files or empty directories are deleted. To delete a non-empty directory, pass `"recursive": true`. Recursive deletion processes only actual child objects and does not follow symbolic links.

Response:

```json
{"path":"/games/old-server","deleted":true}
```

Errors: 400 for an invalid body, 403 for `ROOT_DIR` or a link outside the root, 404 for a missing object, 409 for a non-empty directory or a conflict state.

**## Transfer Routes**

All routes require a Bearer token.

**### `POST /api/files/upload`**

The `path` query parameter specifies an existing destination directory, for example `/games`.

The body is `multipart/form-data` with a single `file` field:

```http
POST /api/files/upload?path=/games

Authorization: Bearer YOUR_TOKEN

Content-Type: multipart/form-data; boundary=BOUNDARY
```

Response:

```json
{"path":"/games/server.jar","size":102400}
```

The file is transferred as a stream and temporarily stored inside `ROOT_DIR`. On Ubuntu, the server creates a hard link at the final path and removes the temporary name. On Windows, `rename` is used with the destination name reserved during the operation. A duplicate name results in 409, exceeding `MAX_UPLOAD_SIZE` results in 413, and an interrupted transfer results in 400.

**### Upload Sessions and Search**

All requests use standard authentication. For Upload, pass the same UUID in `X-SFH-Client` throughout the session.

| Method and Path | Action |
| --- | --- |
| `POST /api/files/upload/session` | Create a session with JSON `{"path":"/games/archive.zip","size":102400,"overwrite":false}`. |
| `GET /api/files/upload/session/:id` | Retrieve `id`, `path`, `size`, confirmed `offset`, and `chunkSize`. |
| `PUT /api/files/upload/session/:id/chunk` | Transfer exactly 4 MiB or the remaining bytes. Headers: `Content-Type: application/octet-stream`, `Content-Length`, `X-Offset`, `X-Chunk-SHA256` in hex. |
| `POST /api/files/upload/session/:id/complete` | Verify the size and checksums of all chunks, then publish the file. |
| `DELETE /api/files/upload/session/:id` | Cancel the session and delete temporary data. |
| `GET /api/files/search` | Start a search or request the next page using `cursor`. |
| `DELETE /api/files/search/:id` | Close a search using the cursor identifier. |

The server stores partial files in the protected `.server-file-hub-sessions` directory inside `ROOT_DIR`. A session is bound to the authentication credentials and client UUID. A session expires after 24 hours without any write activity. A duplicate chunk, mismatched offset, or name conflict results in 409. When a replacement is confirmed, the server checks the destination file version before publishing.

Search accepts `q`, `path` (defaults to `/`), `type` (`file`, `directory`, `all`), `extension`, `minSize`, `maxSize` in bytes, `after`, `before` in Unix milliseconds, `depth` up to 32, and `limit` from 1 to 100. The response contains `items`, the total number of matches `count`, `cursor`, `truncated`, and the number of skipped entries `skipped`. When the cursor is non-zero, pass it with the same `X-SFH-Client`. A cursor remains valid for 60 seconds, and searches are limited to 5000 matches. After checking 2000 objects, a page may be empty while the cursor remains valid.

**### `GET /api/files/download`**

The `path` query parameter must point to an existing file.

```http
GET /api/files/download?path=/games/server.jar

Authorization: Bearer YOUR_TOKEN
```

The response is delivered as a Readable Stream with the `Content-Type`, `Content-Length`, and safe `Content-Disposition` headers. Downloading directories and symbolic links is prohibited. A missing file results in 404.

The response includes `Accept-Ranges: bytes` and `ETag`. To resume a download, pass `Range: bytes=1024-` and the original ETag in `If-Match` and `If-Range`. A successful 206 response contains `Content-Range`. A modified version with `If-Match` results in 412, while an invalid range results in 416.

**### `POST /api/files/copy`**

Request body:

```json
{
  "source": "/games/server.jar",
  "destination": "/backup/server.jar"
}
```

Files and directories are supported. The destination object must not already exist. Copying `ROOT_DIR`, symbolic links, and a directory into itself is prohibited.

Response:

```json
{"source":"/games/server.jar","destination":"/backup/server.jar"}
```

**### `POST /api/files/move`**

Request body:

```json
{
  "source": "/games/server.jar",
  "destination": "/backup/server.jar"
}
```

The move operation is performed using `rename`. In case of `EXDEV`, a temporary destination copy is created inside a controlled directory, the result is verified, and the original is deleted only after success.

If deleting the original is interrupted, the server preserves the copy at `destination` and returns the `MOVE_SOURCE_CLEANUP_FAILED` error. Only part of the files may remain at `source`. Check both paths before retrying the operation.

Response:

```json
{"source":"/games/server.jar","destination":"/backup/server.jar"}
```

Overwriting, moving `ROOT_DIR`, and moving a directory into itself are prohibited.

The upload limit is configured through `MAX_UPLOAD_SIZE` in bytes; the default value is `10737418240` (10 GiB). The variable can be changed in `server/.env`; restart the server after making changes. An authenticated `GET /api/server/info` request returns the configured limit in the `maxUploadSize` field.

To confirm replacement of an existing regular file, the client adds `overwrite=true` to the Upload request. The server checks the object type and size limit before replacement. Without this parameter, duplicate names result in 409.

**## Implemented File Routes**

| Method | Route | Purpose |
| --- | --- | --- |
| GET | `/api/files/list` | List directory contents |
| GET | `/api/files/read` | Limited UTF-8 text reading with version |
| PUT | `/api/files/write` | Atomic saving with version validation |
| GET | `/api/files/preview` | Limited image reading |
| POST | `/api/files/mkdir` | Create directory |
| POST | `/api/files/create` | Create file |
| POST | `/api/files/rename` | Rename |
| DELETE | `/api/files/delete` | Delete |
| GET | `/api/files/download` | Download |
| POST | `/api/files/upload` | Upload |
| POST | `/api/files/copy` | Copy |
| POST | `/api/files/move` | Move |
