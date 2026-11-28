# PDF text

BookOrbit has no PDF text or structure API: its PDF reader renders the file in the browser. For PDF text, the MCP downloads the original file through the reader route and extracts the text locally with [pdf.js](https://github.com/mozilla/pdf.js) (`pdfjs-dist`). There is no OCR, rendering, conversion or external service.

## `GET /api/v1/books/files/{fileId}/serve`

The reader's file route, used for the in-browser PDF, EPUB and comic readers. Source: [`book.controller.ts` `serveFile`](https://raw.githubusercontent.com/bookorbit/bookorbit/v3.10.0/server/src/modules/book/book.controller.ts) and `BookService.getFileInfo` / `verifyFileAccess` in [`book.service.ts`](https://raw.githubusercontent.com/bookorbit/bookorbit/v3.10.0/server/src/modules/book/book.service.ts).

**Auth:** Bearer (session JWT or API key). The route has no `@RequirePermission`: access is the file's **library access**, plus the user's content filters (a file hidden by a filter is `404 No file with id {id}`). Unlike `GET /books/files/{fileId}/download`, it does **not** need the `library_download` permission, so text reading works for accounts that cannot download books. It is a `GET` and not marked interactive-only, so a read-only API key may use it.

**Path params:** `fileId` (integer), globally unique; the route takes no `bookId`.

**Request headers:** `Range`, `If-Range` and `If-None-Match` are honored. The MCP sends none of them and reads the whole file.

**Returns:** the raw file bytes with `200`, `Content-Length` set to the file size, `Content-Type` from the format (`application/pdf` for PDF), `Content-Disposition: inline`, `Accept-Ranges: bytes`, `ETag`, `Last-Modified` and `Cache-Control: private, no-cache`. A missing file on disk is `404 File {id} not found on disk`; an audio format is `404 File route not found`.

## MCP behavior

**File selection** (all four text tools). An explicit `fileId` must belong to the book and have the literal format `epub` or `pdf` (case-insensitive); any other format is refused. Without `fileId`, EPUB wins: the primary EPUB, else the sole EPUB, and several EPUBs require a `fileId`. Only a book with no EPUB falls back to PDF, by the same rules: the primary PDF, else the sole PDF, else a `fileId` is required. The book detail (`GET /books/{id}`) is read first on every call, which re-checks access and proves the file belongs to the book before `/serve` is called.

**Sections.** Outline (bookmark) entries become MCP sections, in page order, labeled with the entry title; entries that start on the same page are joined with `/`, and nested entries are flattened. Pages before the first entry become a `Page N` or `Pages N–M` section. A PDF with no usable outline has one section per page. Entries without a destination, or whose destination is not a page, are skipped. Each page's text is preceded by a `[Page N]` line, pages are separated by a blank line, and sections carry `pageStart` / `pageEnd`. `emptyPages` lists pages with no extractable text: usually scanned images, which would need OCR (not provided).

**Tool output.** `list_chapters` adds `format`, `pageCount`, `emptyPages` and each chapter's `pageStart` / `pageEnd`; `get_chapter` adds the chapter's pages and its `emptyPages`; `search_in_book` hits add `page`; `get_book_text` marks add `pageStart` / `pageEnd`, with the page's `emptyPages`. `includeLocators` is EPUB-only and adds nothing for a PDF. The title and author come from BookOrbit's book detail, not the PDF's own metadata.

**Limits** (`PDF_BUILD_LIMITS` in `src/book-service.ts`):

| Limit         | Value      | Why                                                                                                                                                                                                                      |
| ------------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Download size | 64 MiB     | The whole file is in memory while pdf.js parses it, so this matches the EPUB build's 64 MiB of XHTML. Text PDFs, even long illustrated ones, are usually far smaller; bigger files are mostly scans with no text anyway. |
| Pages         | 2,000      | Matches the EPUB section cap, since a PDF without an outline has one section per page.                                                                                                                                   |
| Text          | 10,000,000 | 5,000 characters per page at the page limit, above a dense printed page.                                                                                                                                                 |
| Time          | 90 seconds | Wall-clock limit on one extraction (`PDF_EXTRACT_TIMEOUT_MS`, in milliseconds), under a typical 120-second gateway timeout. The other limits bound memory, not CPU: a pathological PDF could otherwise parse forever.    |

The size is checked against the file's `sizeBytes` before downloading, against a declared `Content-Length`, and while the body is read. Over any limit, the tool fails with "Book {id}'s PDF is too large to extract: …" naming the limit, and nothing is cached. A file pdf.js cannot open (malformed, password-protected, not a PDF) fails with "Book {id}'s PDF could not be read: …". Only one PDF is downloaded and parsed at a time per process; concurrent calls for the same file share one build.

**Worker thread and deadline.** In Node, pdf.js runs its "fake worker" on the calling thread, so the MCP runs each extraction in a `node:worker_threads` worker (`dist/pdf-worker.js`) and transfers the downloaded bytes to it without a copy. The main thread keeps answering other tool calls and `/health` while a large PDF is parsed. Each extraction starts a fresh worker, which loads pdf.js again (a few hundred milliseconds; the result is cached). When an extraction runs past `PDF_EXTRACT_TIMEOUT_MS` (default 90,000 ms; a whole number from 1 to 2147483647, anything else stops startup with an error naming the variable), the worker is terminated and the tool fails with "Book {id}'s PDF took too long to extract: it ran past the 90-second limit (PDF_EXTRACT_TIMEOUT_MS). Nothing was cached."; the next queued PDF build then starts. A retry extracts from scratch. pdf.js is loaded on first use, with font-program evaluation off (`isEvalSupported: false`), system fonts and font faces off, XFA off and pdf.js warnings off; it reads its bundled CMaps and standard-font data from disk.

**Cache.** PDF text uses the same namespaced disk cache as EPUB, with its own parser version: separated by server, user, book, file and metadata fingerprint (book `updatedAt`, the file's ID, format, role, size, filename, `fileHash` and `contentVersion`), 24-hour expiry, atomic publishing, and the post-build re-check (a book that changed or became inaccessible during extraction is discarded with "try again"). Every call re-checks access before using cached text.

**Dependencies.** `pdfjs-dist` is pinned to the 5.6 line (`~5.6.205`), the newest that still supports Node 20 (it needs Node 20.19 or later); 5.7 and later require Node 22.13. Its optional `@napi-rs/canvas` must be installed: in Node, pdf.js polyfills `DOMMatrix`, `ImageData` and `Path2D` from it, constructs a `DOMMatrix` while its display module loads, and uses one when it compiles Type3 font glyphs, which text extraction loads too. Without the package pdf.js does not load, and PDF calls fail with "pdf.js could not be loaded …; reinstall without --omit=optional". Nothing is rendered. The container image keeps it and deletes the pdfjs-dist files text extraction never loads: the modern `build/`, the `web/` viewer, `image_decoders/`, the scripting sandbox, `types/` and source maps.
