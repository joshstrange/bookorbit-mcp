# Series

Endpoints for browsing the library's series and listing the books within one series. A "series" is
a named grouping of books with an ordering index (e.g. book 1, 2, 3); BookOrbit tracks read
progress per series and can flag likely missing volumes.

All endpoints require a Bearer JWT (see [README](authentication.md)). Series and their books
are scoped to the libraries the signed-in user can access.

> **Pagination is zero-based here.** The browse endpoints use `page` (default `0`) and `size` (default
> `50`, max `100`) query params and return the `{ items, total, page, size }` envelope (`Paged<T>`
> in `src/types.ts`); the per-series books endpoint adds a `seriesInfo` object.

### `GET /api/v1/series`

**Purpose:** Paginated, filterable list of series across the accessible libraries. Backs the series
browse view.
**Auth:** Bearer JWT required.
**Query params:**

| Param              | Type    | Default | Description                                                                    |
| ------------------ | ------- | ------- | ------------------------------------------------------------------------------ |
| `q`                | string  | —       | Case-insensitive series-name search (max 500 chars).                           |
| `page`             | integer | `0`     | Zero-based page index.                                                         |
| `size`             | integer | `50`    | Page size, `1`–`100`.                                                          |
| `sort`             | string  | `name`  | One of `relevance`, `name`, `bookCount`, `lastAddedAt`, `readProgress`.        |
| `order`            | string  | `asc`   | `asc` or `desc`.                                                               |
| `libraryId`        | integer | —       | Restrict to a single accessible library.                                       |
| `completionStatus` | string  | —       | Filter by read state: `not_started`, `in_progress`, `complete`, or `has_gaps`. |
| `author`           | string  | —       | Filter to series by a given author name (max 500 chars).                       |

**Returns:** `application/json` — `{ items: SeriesSummary[], total, page, size, facets }`. Facets count `all`, `notStarted`, `inProgress`, `complete`, and `hasGaps` across the result set ignoring the current completion filter.

| Field          | Type           | Description                                                     |
| -------------- | -------------- | --------------------------------------------------------------- |
| `id`           | number         | Series id.                                                      |
| `name`         | string         | Series name.                                                    |
| `bookCount`    | number         | Number of books in the series (in accessible libraries).        |
| `readCount`    | number         | How many of those books the user has read.                      |
| `authors`      | string[]       | Distinct author names across the series.                        |
| `coverBookIds` | number[]       | Book ids whose covers represent the series (for a cover stack). |
| `lastAddedAt`  | string \| null | ISO timestamp of the most recently added book.                  |

**Example:**

```json
{
  "items": [
    {
      "id": 789,
      "name": "Series Name",
      "bookCount": 5,
      "readCount": 2,
      "authors": ["Author Name"],
      "coverBookIds": [456, 457, 458],
      "lastAddedAt": "2024-01-01T00:00:00Z"
    }
  ],
  "total": 1,
  "page": 0,
  "size": 50
}
```

### `GET /api/v1/series/{seriesId}/books`

**Purpose:** Paginated list of the books in one series, ordered by series index by default, plus a
`seriesInfo` block describing the series and any gaps in its numbering.
**Auth:** Bearer JWT required.
**Path params:** `seriesId` (integer) — the series id.
**Query params:**

| Param       | Type    | Default       | Description                               |
| ----------- | ------- | ------------- | ----------------------------------------- |
| `page`      | integer | `0`           | Zero-based page index.                    |
| `size`      | integer | `50`          | Page size, `1`–`100`.                     |
| `sort`      | string  | `seriesIndex` | One of `seriesIndex`, `title`, `addedAt`. |
| `order`     | string  | `asc`         | `asc` or `desc`.                          |
| `libraryId` | integer | —             | Restrict to one accessible library.       |

**Returns:** `application/json` — `{ items: BookCard[], total, page, size, seriesInfo }`. Responds
`404` if the series is not found in an accessible library (when `libraryId` is given and the series
exists in another library, it returns an empty page with `seriesInfo` instead).

Each `BookCard` item is the shared "book card" shape (see
[authors.md → `/authors/{id}/books`](authors.md#get-apiv1authorsidbooks) for the field table; a
subset is typed as `BookListItem` in `src/types.ts`). When a book belongs to multiple series, its
`seriesId`/`seriesName`/`seriesIndex` are set to the values for _this_ series.

The `seriesInfo` object (`SeriesDetail`):

| Field          | Type     | Description                                                                                    |
| -------------- | -------- | ---------------------------------------------------------------------------------------------- |
| `id`           | number   | Series id.                                                                                     |
| `name`         | string   | Series name.                                                                                   |
| `bookCount`    | number   | Books in the series (accessible).                                                              |
| `readCount`    | number   | Books the user has read.                                                                       |
| `authors`      | string[] | Distinct author names.                                                                         |
| `possibleGaps` | number[] | Integer series indices that appear to be missing between the lowest and highest present index. |

**Example:**

```json
{
  "items": [
    {
      "id": 456,
      "title": "Book Title",
      "authors": ["Author Name"],
      "seriesId": 789,
      "seriesName": "Series Name",
      "seriesIndex": "1",
      "files": [{ "id": 1, "format": "epub", "role": "primary", "sizeBytes": 123456 }],
      "publishedYear": 2024,
      "language": "en",
      "genres": ["Genre"],
      "hasCover": true,
      "readingProgress": 0.25,
      "addedAt": "2024-01-01T00:00:00Z"
    }
  ],
  "total": 5,
  "page": 0,
  "size": 50,
  "seriesInfo": {
    "id": 789,
    "name": "Series Name",
    "bookCount": 5,
    "readCount": 2,
    "authors": ["Author Name"],
    "possibleGaps": [3]
  }
}
```

## v3.10.0 series counts

Series summaries (`GET /series`) also carry `workCount` (linked editions counted once), `ownedVolumeCount`, `readVolumeCount` and `readingVolumeCount` (logical volumes, collapsing records that share a whole-numbered position). `seriesInfo` on `GET /series/{seriesId}/books` carries `workCount`, `ownedVolumeCount` and `readVolumeCount`. `list_series` and `get_series_books` pass them through.

`GET /series/{seriesId}/books` accepts `collapseLinked=true|false`; with `true`, linked editions fold into one card and the response adds `bookTotal`. MCP `get_series_books` exposes it as `collapseLinked`.

## Volumes, chapters and issues (v3.11)

Each series membership has a `unit`: `volume`, `chapter`, `issue`, or null when unclassified. Unclassified books count and sort with volumes. A chapter or issue can also name the volume it belongs to, its **run** (`volumeIndex`), because numbers can restart in each one. Series order is volumes and unclassified books, then chapters and issues run by run, then books with neither a unit nor a number.

| Field                             | Where                          | Notes                                                                                                                     |
| --------------------------------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| `seriesUnit`, `seriesVolumeIndex` | book cards, next book          | The MCP's book lists leave them out when null.                                                                            |
| `unit`, `volumeIndex`             | `seriesMemberships` entries    | `get_book` passes them through.                                                                                           |
| `unitCounts`                      | series summaries, `seriesInfo` | `{ volume, chapter, issue }`, adding up to `bookCount`.                                                                   |
| `chapterReadCount`                | series summaries, `seriesInfo` | Chapters and issues read.                                                                                                 |
| `nextUnit`, `nextVolumeIndex`     | series summaries               | Describe the next book.                                                                                                   |
| `chapterGapPositions`             | series summaries, `seriesInfo` | Missing chapters or issues as `{ index, volumeIndex }`. Summaries stop at 8, with the total in `chapterGapPositionCount`. |
| `chapterGaps`, `chapterGapCount`  | series summaries, `seriesInfo` | The same gaps as bare numbers, empty when numbers restart in several runs. The MCP leaves them out.                       |

`gaps`, `possibleGaps`, the `volumes` ladder and the volume counts cover volumes. In a series of **only** chapters or issues they describe those instead, so `gaps` and `chapterGapPositions` then name the same missing books.

`seriesInfo` lists every missing number upstream. MCP `get_series_books` returns at most 50 `possibleGaps` and 50 `chapterGapPositions`, with the totals in `possibleGapsCount` and `chapterGapPositionsCount`.

`GET /series/{seriesId}/books` accepts `unit=volume` (volumes and unclassified books) or `unit=chapter` (chapters and issues). MCP `get_series_books` exposes it as `unit`; omit it for every book. Servers before v3.11 refuse the parameter with a 400.

Next-book navigation stays within the group of the book being read: a volume leads to the next volume, a chapter or issue to the next chapter or issue.

Verified against the v3.12.0 [series types](https://github.com/bookorbit/bookorbit/blob/v3.12.0/packages/types/src/series.ts), [unit types](https://github.com/bookorbit/bookorbit/blob/v3.12.0/packages/types/src/series-unit.ts) and [series books DTO](https://github.com/bookorbit/bookorbit/blob/v3.12.0/server/src/modules/series/dto/list-series-books.dto.ts).

## MCP paging and next-book navigation

MCP `list_series` and `get_series_books` accept page 1 and translate it to upstream page 0. Series list options include `q`, `sort`, `order`, `libraryId`, `completionStatus`, and `author` (author name, not ID). Per-series books accept `sort`, `order`, `unit`, and `libraryId`. Series indices are string labels such as `"1"`, `"1.5"`, or `"1.10"`; preserve them rather than coercing them to numbers.

### `GET /api/v1/series/{seriesId}/books/{bookId}/next`

MCP tool: `get_next_series_book(seriesId, bookId)`. Sends `formatGroup=epub` and returns `{ next }`, where `next` is null or `{ bookId, fileId, format, title, seriesIndex }`. The candidate carries its exact file ID and format. MCP output adds the requested `seriesId` and `bookId` beside `next`. The upstream group named `epub` is broader than literal EPUB and includes MOBI/AZW/FB2 ebooks. A returned non-EPUB candidate cannot be opened by this MCP's text tools; retain the returned format and let the caller inspect it.

Verified against [series controller](https://raw.githubusercontent.com/bookorbit/bookorbit/v3.10.0/server/src/modules/series/series.controller.ts), [next-book DTO](https://raw.githubusercontent.com/bookorbit/bookorbit/v3.10.0/server/src/modules/series/dto/find-next-series-book.dto.ts), [series browse DTO](https://raw.githubusercontent.com/bookorbit/bookorbit/v3.10.0/server/src/modules/series/dto/list-series.dto.ts), [shared series types](https://raw.githubusercontent.com/bookorbit/bookorbit/v3.10.0/packages/types/src/series.ts), and [reader groups](https://raw.githubusercontent.com/bookorbit/bookorbit/v3.10.0/packages/types/src/reader-settings.ts).
