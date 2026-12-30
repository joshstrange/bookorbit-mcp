# Annotations: highlights and notes

These endpoints read the configured user's annotations; the [writes](#writes) create and delete EPUB annotations. All MCP annotation calls remain live and uncached; pages start at 1, page size defaults to 25 with maximum 100.

## Hub list

### `GET /api/v1/annotations`

MCP tool: `list_annotations(page?, pageSize?, …)`. The HTTP endpoint returns `{ items, total, page, pageSize, stats }`; the MCP uses `{ annotations, total, page, pageSize, stats }`. Hub stats include book count, notes count, and origin breakdown.

| Parameter                     | Accepted value                                                     |
| ----------------------------- | ------------------------------------------------------------------ |
| `page`, `pageSize`            | One-based page and bounded size.                                   |
| `bookId`                      | Positive book ID.                                                  |
| `search`, `chapter`           | Text/note search (maximum 200 chars), chapter title (maximum 500). |
| `colors`, `styles`, `origins` | Comma-separated values; origins are web/koreader/kobo/import.      |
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

**Page notes (v3.11).** A note on a whole comic or DjVu page has `page: { page }`, a zero-based index, with empty `text` and null `cfi`. The MCP returns it as `notePage`, counted from 1, and leaves the field out for other annotations. The MCP does not create page notes. **Imports (v3.12).** Annotations read from a file have origin `import`.

Shared annotation items preserve IDs, `cfi`, nullable `jumpFileId` and `pageno`, text, color, style, note, chapter title/index, origin, `positionStatus`, `highlightedAt`, `createdAt`, nullable/optional `updatedAt`, and PDF position data where supplied. Position status is `exact`, `repaired`, `failed`, `pending`, or null. `highlightedAt` records the source highlight time, which can differ from local creation time.

BookOrbit annotation chapter indices/CFIs describe its reader model. They are not MCP `list_chapters`/`get_chapter` TOC-section indices. Use locators and titles for context rather than substituting an annotation index as an MCP chapter number. To relate them, call `list_chapters` with `includeLocators: true`: each MCP section reports its `spineHref` and `startAnchor`/`endAnchor`, so a CFI's spine item and target ID can be matched to the section that contains it. Preserving PDF location metadata does not add PDF text extraction.

Verified against [annotation types](https://raw.githubusercontent.com/bookorbit/bookorbit/v3.12.0/packages/types/src/annotation.ts), [response DTO](https://raw.githubusercontent.com/bookorbit/bookorbit/v3.12.0/server/src/modules/annotation/dto/annotation-response.dto.ts), [hub DTO](https://raw.githubusercontent.com/bookorbit/bookorbit/v3.12.0/server/src/modules/annotation/dto/annotation-hub.dto.ts), [per-book DTO](https://raw.githubusercontent.com/bookorbit/bookorbit/v3.12.0/server/src/modules/annotation/dto/annotation-query.dto.ts), [hub service](https://raw.githubusercontent.com/bookorbit/bookorbit/v3.12.0/server/src/modules/annotation/annotation-hub.service.ts), and [per-book controller](https://raw.githubusercontent.com/bookorbit/bookorbit/v3.12.0/server/src/modules/annotation/annotation.controller.ts).

## Writes

MCP tools: `create_annotation`, `update_annotation_style` and `delete_annotation` (not registered in read-only mode, `BOOKORBIT_READ_ONLY`). All need a session or a write-access API key; the controller declares no permission or App Attest requirement, and BookOrbit checks library access on the book (`verifyBookAccess`, a 404 for a book you cannot see). None is retried (`isRetryableRequest`): a 5xx, timeout or lost connection on the `POST`, `PATCH` or `DELETE` is reported as unconfirmed ("Could not confirm the annotation create/update/delete …", with the cause code and a note to check `get_annotations`). A network failure before that, in `create_annotation`'s chapter read `update_annotation_style`'s lookup or `delete_annotation`'s marker check, or a write whose connection never opened (refused, a host name that did not resolve, a refused TLS certificate), says "The annotation create/update/delete was not sent, so nothing changed", with the cause code.

### `POST /api/v1/books/{bookId}/annotations`

`CreateAnnotationDto` (`dto/create-annotation.dto.ts`) takes exactly one location, `cfi` (with a non-empty `text`) or `pdf` (with `bookFileId`), plus optional `bookFileId`, `color` (string, at most 20), `style` (`ANNOTATION_STYLES`: `highlight`, `underline`, `strikethrough`, `squiggly`, `invert`), `note` and `chapterTitle` (at most 500). Defaults are color `yellow` and style `highlight`. The service checks that `bookFileId` belongs to the book, inserts the annotation and an `exact` `cfi` position for that file in one transaction, emits the annotation achievement event, and returns `AnnotationResponseDto` (201). `origin` is always `web`: BookOrbit records no client identity on an annotation. The MCP sends EPUB annotations only:

```json
{
  "cfi": "epubcfi(/6/4!/4/4,/1:9,/3:6)",
  "text": "rang twice, loudly, over",
  "bookFileId": 70,
  "color": "#A5B4FC",
  "style": "highlight",
  "note": "Optional note.",
  "chapterTitle": "The Bell"
}
```

**How the MCP computes `cfi`.** The web reader stores `view.getCFI(index, range)` (`client/public/assets/foliate/view.js`): the spine item's CFI, from `CFI.fromElements($$itemref)` over the package document (`epub.js`), joined with `!` to `CFI.fromRange(range)` over the chapter's XML DOM, both from the vendored foliate-js `epubcfi.js` (which BookOrbit's server mirrors in `position-converter/cfi.utils.ts`). `src/annotation-anchor.ts` ports those functions: child indexing with virtual before/first/last/after positions and one text chunk between elements (comments ignored, adjacent text merged), even steps for elements with `[id]` assertions (escaped with `^`), odd steps with UTF-16 offsets for text, and the shared parent path before the comma-separated start and end. The spine step comes from the package document, which the MCP reads from `GET /epub/{bookId}/file/{containerPath}` as the reader does, so a spine or itemref `id` and a non-standard child order are reproduced (normally `/6/{2(i+1)}`). The chapter is parsed as XML the way the browser parses XHTML (line endings normalized, every whitespace text node kept, entities decoded). epub.js's `Loader` (`loadReplaced`) re-parses a chapter as `text/html` when `DOMParser` reports a `parsererror`, and foliate-js does the same for a root element without a namespace; the HTML tree differs, so a CFI computed over the XML tree would land elsewhere. The MCP therefore refuses what Chromium's XML parser (libxml2) rejects: the chapter is first checked with `saxes` (`xmlns: true`) for XML 1.0 and Namespaces in XML well-formedness (the `Char` and `Name` productions, XML whitespace in tags, comments without `--`, the XML declaration only at offset 0, at most one DOCTYPE and only before the root, bound prefixes, no `xmlns:p=""`, no duplicate expanded attribute names), the DOCTYPE against XML 1.0 production [28], and named entities against Chromium's rule: HTML entities resolve only when the DOCTYPE's public identifier is exactly one of `-//W3C//DTD XHTML 1.0 Transitional//EN`, `… 1.1//EN`, `… 1.0 Strict//EN`, `… 1.0 Frameset//EN`, `… Basic 1.0//EN`, `… 1.1 plus MathML 2.0//EN`, `… 1.1 plus MathML 2.0 plus SVG 1.1//EN`, `-//W3C//DTD MathML 2.0//EN` and `-//WAPFORUM//DTD XHTML Mobile 1.0//EN`, `1.1` and `1.2` (Blink's `XMLDocumentParser`; XHTML Basic 1.1 and XHTML+RDFa are not in it). A root element without a namespace, and a spine item that is not `application/xhtml+xml`, are refused too. Two things Chromium accepts are refused on purpose: an internal DTD subset (its declarations would need a DTD parser) and nesting deeper than 1,000 elements (Chromium's limit is 5,000). `test/xml-fidelity-cases.ts` lists the refused and accepted cases, each checked against Chromium's `DOMParser`. The quote is matched with the same token rules as the text cache's extraction (head, script, style and SVG skipped; block elements and `br` as breaks), whitespace collapsed, within the MCP section's anchor range, and the generated CFI is resolved back through a port of `parse` and `partsToNode` and must cover the same range. The quote must also appear as often in the section's cached text (what `get_chapter` returned) as in the markup. Bounds: a chapter file over 8 MiB of XHTML is refused before parsing, and a quote with more than 1,000 matches is refused as too common, so the synchronous work per call stays linear (about 0.7 s at the cap); the cached text is reused rather than extracted again on every call. `text` is what the reader's own selection of that range stores (`range.toString()`: every text node in it), with whitespace collapsed; BookOrbit's position converter compares it after the same normalization. So a `<br/>` adds no space (`one<br/>two` is stored as `onetwo`) and soft hyphens are kept, as in an annotation made in the reader.

**Marker.** The MCP always sends its marker color (`BOOKORBIT_AI_ANNOTATION_COLOR`, default `#A5B4FC`); `create_annotation` has no color input, so an AI highlight can always be told apart from the user's and found again by `delete_annotation`; none of the palettes in `packages/types/src/annotation.ts` uses it. `list_annotations` and `get_annotations` add `createdByMcp` (the color matches, case-insensitively). Device sync (`annotation-style-map.ts`) projects it to their nearest palette color (KOReader cyan, Kobo blue), and `applyDeviceColor` / `applyKoboDeviceColor` keep the canonical hex when a device echoes that color back, so the marker survives a round trip. Recoloring on a device replaces it, after which `delete_annotation` refuses the annotation.

### `DELETE /api/v1/books/{bookId}/annotations/{annotationId}`

204 with no body. A **soft delete**: `deletedAt` is set and the version bumped, so the annotation moves to the trash (the hub's `status=trashed`), from which `POST /annotations/{id}/restore` or the web app restores it, and devices are told on their next sync. A 404 (`Annotation {id} not found for book {bookId}`) means it is not one of the user's active annotations on that book: not found, already deleted, or another user's. Before sending it, `delete_annotation` pages `GET /books/{bookId}/annotations?colors={marker}&sortBy=createdAt&sortDir=desc` (100 per page, at most 20 pages) and refuses unless the annotation is there with the marker color. It then refuses an AI highlight the user has changed since it was created. BookOrbit's `updatedAt` is not usable for that: `AnnotationListResponse` items (the paginated list) omit it, and the unpaginated `GET /books/{bookId}/annotations` that returns it calls `ensureCfiPositionsForBook` first, which writes positions; it is also bumped by stars and device position corrections. So the check uses what the list does carry: a non-null `starredAt` is refused, and the `note` must be the one `create_annotation` wrote, kept as a SHA-256 (no note counts as empty) per server and annotation id in `CACHE_DIR/annotation-notes.json` (at most 10,000 entries, oldest dropped). With no record, an annotation with a note is refused and one without is deleted. A style change is not detected.

### `PATCH /api/v1/books/{bookId}/annotations/{annotationId}`

`UpdateAnnotationDto` (`dto/update-annotation.dto.ts`, read at v3.14.0) takes optional `note`, `color` (string, at most 20), `style` (`ANNOTATION_STYLES`) and `starred`; omitted fields are kept. A change of note, color or style bumps the version that devices sync from. It returns the annotation (200), or a 404 as for `DELETE`. `update_annotation_style` sends only `color` and `style`, and only the ones that differ; when neither does, it sends nothing.

It first reads `GET /books/{bookId}/annotations?annotationId={id}&page=1&pageSize=1` (`annotationId` is a filter on the paginated list), for the previous color and style and to check the marker. `color` is a name from `ANNOTATION_HIGHLIGHT_COLORS`, sent as its hex, so the marker color can never be put on the user's annotation (which would let `delete_annotation` delete it). An annotation that already has the marker is not recolored.

Changing a note or star, export, retry, restore, bulk and sync operations remain outside this MCP's scope.
