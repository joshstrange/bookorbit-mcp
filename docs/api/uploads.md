# Book uploads

The MCP tool `create_upload_url(libraryId, filename, folderId?)` and the MCP server's own `PUT /upload/<token>` route add one EPUB or PDF to a library. Both exist only in HTTP mode with `MCP_PUBLIC_URL` set and read-only mode off.

Verified against BookOrbit v3.14.0 source: the [upload controller](https://github.com/bookorbit/bookorbit/blob/v3.14.0/server/src/modules/upload/upload.controller.ts), [service](https://github.com/bookorbit/bookorbit/blob/v3.14.0/server/src/modules/upload/upload.service.ts), [validator](https://github.com/bookorbit/bookorbit/blob/v3.14.0/server/src/modules/upload/upload-validator.service.ts), [session controller](https://github.com/bookorbit/bookorbit/blob/v3.14.0/server/src/modules/upload/upload-session.controller.ts) and [shared types](https://github.com/bookorbit/bookorbit/blob/v3.14.0/packages/types/src/upload.ts). No live server was used; examples are synthetic.

## BookOrbit routes used

### `GET /api/v1/uploads/capabilities`

Called by `create_upload_url` to refuse a bad target before any file is sent. Any signed-in user or API key may call it. The MCP reads `maxFileSizeBytes`, `canUploadToLibrary` (the `library_upload` permission) and `libraries[]` (`id`, `name`, `allowedFormats`, `folders[]` of `{ id, name }`). Since v3.14, `libraries` lists only those the account can edit: viewer access is not enough. It is empty without the permission. An empty `allowedFormats` allows every format.

### `POST /api/v1/libraries/{id}/upload`

**Auth:** the `library_upload` permission and, since v3.14, editor access to the library; an API key must be a write key.
**Query:** `folderId` (optional; must belong to the library, default its lowest folder id).
**Body:** `multipart/form-data` with one file part. The part's filename decides the format.
**Returns:** 201 `UploadResult`:

```json
{ "bookId": 41, "filename": "Lecture notes.pdf", "format": "pdf", "sizeBytes": 18234 }
```

BookOrbit stores the file by the library's naming pattern, so `filename` can differ from the one sent. It extracts metadata after it answers.

| Status | `errorCode`                                                                                              | Meaning                                                |
| ------ | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| 400    | `UPLOAD_EMPTY`, `UPLOAD_FORMAT_UNSUPPORTED`, `UPLOAD_FORMAT_NOT_ALLOWED`, `UPLOAD_CONTENT_INVALID`, none | Refused file, or a `folderId` from another library     |
| 403    | none                                                                                                     | Missing permission, or no editor access to the library |
| 409    | `UPLOAD_DESTINATION_CONFLICT`                                                                            | A file already exists at the destination; not changed  |
| 413    | `UPLOAD_TOO_LARGE`                                                                                       | Over the server's upload limit                         |
| 507    | `UPLOAD_STORAGE_FULL`                                                                                    | No space; the MCP reports it as unconfirmed            |

BookOrbit does not compare contents on this route: the same file under another name becomes a second book.

## `PUT /upload/<token>`

The whole request body is the file (`curl -T`). The server writes it to a private temporary directory, checks its size and first bytes (`%PDF-`, or a ZIP header for EPUB), sends it to BookOrbit, and deletes it. The limit is 256 MiB or BookOrbit's, whichever is lower. Receiving must finish within 5 minutes (Node's request timeout), and BookOrbit has 10 minutes to take the file and answer.

201 returns `{ ok, bookId, libraryId, filename, format, sizeBytes, note }`. Every failure returns `{ ok: false, error, urlStillValid }`, except 403 and 405, which carry only `ok` and `error`.

| Status   | When                                                                                         | `urlStillValid` |
| -------- | -------------------------------------------------------------------------------------------- | --------------- |
| 400, 413 | Refused here: empty, the wrong kind of file, or too large                                    | true            |
| 400–499  | BookOrbit refused it (its status; a 401 becomes 502)                                         | false           |
| 403      | An `Origin` header, or a `Host` not in `MCP_ALLOWED_HOSTS` and not the public URL's          | –               |
| 404      | The URL is unknown, expired, in use or already used                                          | false           |
| 405      | Not `PUT`                                                                                    | –               |
| 502      | BookOrbit could not be reached, so nothing was sent                                          | true            |
| 502      | "Could not confirm": BookOrbit may have added the book; check `search_books` before retrying | false           |

The token is 32 random bytes and is the route's only credential. The server keeps its SHA-256 in memory, never logs it, and forgets every URL on restart. At most 100 unused URLs exist at once.
