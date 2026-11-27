# Grouped reading progress

### `GET /api/v1/reading-progress`

MCP tool: `list_reading_progress(bookId? | fileId?, page?, pageSize?)`. Feature flag `reading-progress` (BookOrbit v3.6+). JWT or API key, no permission or App Attest guard. Results are live and uncached.

Verified against the v3.10.0 [controller](https://github.com/bookorbit/bookorbit/blob/v3.10.0/server/src/modules/book/reading-progress.controller.ts), [query DTO](https://github.com/bookorbit/bookorbit/blob/v3.10.0/server/src/modules/book/dto/reading-progress.dto.ts) and [shared types](https://github.com/bookorbit/bookorbit/blob/v3.10.0/packages/types/src/reading-progress.ts).

**Send exactly one** of `bookId` or `fileId` (integers ≥1). Both or neither is a 400 `Pass exactly one of fileId or bookId`; the MCP refuses it before sending.

- `?bookId=` checks book access (404 `Book <id> not found`, or 404 `BOOK_MERGED` with `errorMeta.targetBookId`) and returns **one entry per file of the book**, including files never read (zeros and nulls), in the file's sort order.
- `?fileId=` checks access (404 `No file with id <id>`) and returns one entry.

The upstream list has no paging; a multi-track audiobook can hold many files. The MCP pages it locally like bookmarks: 1-based `page`, `pageSize` default 25, maximum 100, and `total` is the file count.

Response `{ items: ReadingProgressEntry[] }`; the MCP returns `{ bookId | fileId, total, page, pageSize, files }` with each entry's documented fields:

| Field        | Type                                                         | Notes                                                                                                                                 |
| ------------ | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| `fileId`     | number                                                       |                                                                                                                                       |
| `percentage` | number                                                       | **0–100** (not 0–1); 0 when never saved. The same scale as `get_reading_progress`.                                                    |
| `updatedAt`  | string \| null                                               | When any position on the file was last saved.                                                                                         |
| `text`       | `{ cfi, page, updatedAt }`                                   | EPUB CFI of the page start, or a 1-based page for PDF and comics.                                                                     |
| `narration`  | `{ seconds, fragment, sectionIndex, percentage, updatedAt }` | Read-along or narrated position; `percentage` 0–100. `sectionIndex` is an upstream **spine** index, not an MCP `list_chapters` index. |
| `kobo`       | `{ source, type, value, contentPercent }`                    | The Kobo resume location; `contentPercent` 0–100 within `source`.                                                                     |
| `koreader`   | string \| null                                               | KOReader XPointer.                                                                                                                    |

```json
{
  "bookId": 3,
  "total": 1,
  "page": 1,
  "pageSize": 25,
  "files": [
    {
      "fileId": 501,
      "percentage": 37.5,
      "updatedAt": "2026-11-20T12:00:00.000Z",
      "text": {
        "cfi": "epubcfi(/6/8!/4/2/1:0)",
        "page": null,
        "updatedAt": "2026-11-20T12:00:00.000Z"
      },
      "narration": {
        "seconds": null,
        "fragment": null,
        "sectionIndex": null,
        "percentage": null,
        "updatedAt": null
      },
      "kobo": { "source": null, "type": null, "value": null, "contentPercent": null },
      "koreader": null
    }
  ]
}
```

`get_reading_progress(bookId)` keeps the older flat `GET /books/{id}/progress` (only files with saved progress, `percentage` also 0–100) plus `GET /books/{id}/audio-progress`; see [books](books.md). `PUT /reading-progress` and `DELETE /reading-progress/{fileId}` are writes and are not used.
