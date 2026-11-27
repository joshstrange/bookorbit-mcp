# Annotations: highlights and notes

These v3.2.0 endpoints read the configured user's annotations. All MCP annotation calls remain live and uncached; pages start at 1, page size defaults to 25 with maximum 100.

## Hub list

### `GET /api/v1/annotations`

MCP tool: `list_annotations(page?, pageSize?, …)`. The HTTP endpoint returns `{ items, total, page, pageSize, stats }`; the MCP uses `{ annotations, total, page, pageSize, stats }`. Hub stats include book count, notes count, and origin breakdown.

| Parameter                     | Accepted value                                                     |
| ----------------------------- | ------------------------------------------------------------------ |
| `page`, `pageSize`            | One-based page and bounded size.                                   |
| `bookId`                      | Positive book ID.                                                  |
| `search`, `chapter`           | Text/note search (maximum 200 chars), chapter title (maximum 500). |
| `colors`, `styles`, `origins` | Comma-separated values; origins are web/koreader/kobo.             |
| `dateFrom`, `dateTo`          | ISO date/time bounds.                                              |
| `hasNote`, `needsReview`      | Boolean note/review filters.                                       |
| `status`                      | `active` or `trashed`.                                             |
| `sortBy`, `sortDir`           | `createdAt`, `book`, `color`, or `origin`; `asc` or `desc`.        |

MCP `colors`, `styles`, and `origins` inputs are arrays of nonempty strings; the client serializes them as the comma-separated HTTP values listed above. Per-book `colors` uses the same array input convention.

Hub items extend the shared annotation fields with nullable `bookTitle`, `author`, `deletedAt`, and `jumpFileFormat`.

## Annotated book facets

### `GET /api/v1/annotations/books`

MCP tool: `list_annotated_books(q?, limit?, status?, selectedId?)`. Returns a **bounded facet/typeahead array**, not every annotated book. `q` searches title and author (trimmed, maximum 200 characters); `limit` defaults to 20 and has maximum 50. `status` is `active` or `trashed`. `selectedId` ensures the selected book's facet is included if it exists, even outside the search/limit, so the response can include one extra item.

The MCP wraps the HTTP array as `{ bookCount, limit, books }`. `bookCount` is the returned facet count, not an exhaustive total. Each facet is `{ bookId, bookTitle, author, count }`, with nullable title/author and annotation count for that book/status.

## Overview

### `GET /api/v1/annotations/overview`

MCP tool: `get_annotation_overview()`, without filters. Upstream also accepts the hub query DTO; this MCP tool requests the default overview.

The response includes `total`, `books`, `withNotes`, `needsReview`, `trashed`, origin/color breakdowns, the ranked book `shelf`, weekly marking activity, nullable `busiestWeek`, `longestQuietWeeks`, and device summaries. Weekly activity uses UTC Monday dates. `trashed` counts the whole trash independently of the status filter. Device summaries describe annotation sync state; this tool performs no sync mutation. Since v3.6 each device summary also has `deviceModel`, the model a KOReader device reports (null for Kobo).

## One book

### `GET /api/v1/books/{bookId}/annotations`

MCP tool: `get_annotations(bookId, page?, pageSize?, …)`. The MCP **always sends `page`**, default 1, and receives `{ items, total, page, pageSize, stats }`. It returns `{ bookId, annotations, annotationCount, page, pageSize, stats }`, where `annotationCount` is the upstream matching total, not the length of the current page. Page size defaults to 25, maximum 100. Direct HTTP calls without `page` can return an array; the MCP does not use that unbounded mode.

Per-book filters differ from the hub:

| Parameter                | Accepted value                                                     |
| ------------------------ | ------------------------------------------------------------------ |
| `bookFileId`             | Positive file ID.                                                  |
| `sortBy`, `sortDir`      | `position` or `createdAt`; `asc` or `desc`.                        |
| `colors`                 | Comma-separated colors.                                            |
| `search`, `chapter`      | Text/note search (maximum 200 chars), chapter title (maximum 500). |
| `dateFrom`, `dateTo`     | Date/time bounds.                                                  |
| `hasNote`, `needsReview` | Boolean note/review filters.                                       |

`styles`, `origins`, and `status` are hub filters; they are not per-book parameters. `bookFileId` is per-book, not a hub parameter.

Hub and per-book annotation items carry `starredAt` (when the reader starred it, else null) since v3.9; the MCP passes it through. There is no star filter.

Per-book stats retain total/color/origin counts, notes/review counts, chapter titles and breakdowns, and marking activity. Review counts deliberately remove the review filter when computing the review chip's total.

## Annotation locations and timestamps

Shared annotation items preserve IDs, `cfi`, nullable `jumpFileId` and `pageno`, text, color, style, note, chapter title/index, origin, `positionStatus`, `highlightedAt`, `createdAt`, nullable/optional `updatedAt`, and PDF position data where supplied. Position status is `exact`, `repaired`, `failed`, `pending`, or null. `highlightedAt` records the source highlight time, which can differ from local creation time.

BookOrbit annotation chapter indices/CFIs describe its reader model. They are not MCP `list_chapters`/`get_chapter` TOC-section indices. Use locators and titles for context rather than substituting an annotation index as an MCP chapter number. To relate them, call `list_chapters` with `includeLocators: true`: each MCP section reports its `spineHref` and `startAnchor`/`endAnchor`, so a CFI's spine item and target ID can be matched to the section that contains it. Preserving PDF location metadata does not add PDF text extraction.

Verified against [annotation types](https://raw.githubusercontent.com/bookorbit/bookorbit/v3.10.0/packages/types/src/annotation.ts), [response DTO](https://raw.githubusercontent.com/bookorbit/bookorbit/v3.10.0/server/src/modules/annotation/dto/annotation-response.dto.ts), [hub DTO](https://raw.githubusercontent.com/bookorbit/bookorbit/v3.10.0/server/src/modules/annotation/dto/annotation-hub.dto.ts), [per-book DTO](https://raw.githubusercontent.com/bookorbit/bookorbit/v3.10.0/server/src/modules/annotation/dto/annotation-query.dto.ts), [hub service](https://raw.githubusercontent.com/bookorbit/bookorbit/v3.10.0/server/src/modules/annotation/annotation-hub.service.ts), and [per-book controller](https://raw.githubusercontent.com/bookorbit/bookorbit/v3.10.0/server/src/modules/annotation/annotation.controller.ts).

Annotation writes, export, retry, restore, and sync operations are outside this MCP's scope.
