# EPUB reader

These two endpoints are BookOrbit's **server-side EPUB reader backend** — and they are exactly
how _this MCP server_ reads books. Rather than shipping whole EPUB zips to clients, BookOrbit
opens the archive server-side and exposes its structure (`/info`) plus individual internal files
(`/file/{path}`). The MCP's `src/epub-structure.ts` consumes `/info` to flatten the spine + TOC
into navigable sections, and `html-to-text.ts` pulls one internal XHTML file at a time via
`/file/{path}`. See also the [project overview](../../CLAUDE.md).

> **How the server does it:** on first access it opens the EPUB zip, parses
> `META-INF/container.xml` → the OPF package (manifest/spine/metadata) and the nav document
> (EPUB 3 `nav`, falling back to NCX) into a nested TOC, and caches the parsed structure keyed by
> file mtime. `/file/{path}` streams a single entry straight out of the zip. Clients never
> download or unzip the EPUB themselves.

Both endpoints require a **Bearer JWT** and enforce library access on the book. Both accept an
optional `fileId` query param to target a **specific** EPUB file of the book. The MCP's three text tools expose this option and validate file ownership/format before sending it. When omitted at the MCP layer, choose a primary EPUB, then a sole alternative EPUB; several alternatives require explicit selection. Only literal EPUB is accepted for text, regardless of the server's broader ebook reader group.

---

### `GET /api/v1/epub/{bookId}/info`

**Purpose:** Return the EPUB's structure and metadata — the spine (reading order), a nested table
of contents, the manifest (every internal file), and Dublin Core metadata. This is the map a
reader (or the MCP) uses to know what chapters exist and which internal files hold them.
**Auth:** Bearer JWT; caller must have access to the book's library.
**Path params:** `bookId` (integer) — the book id (not a file id).
**Query params:** `fileId` (integer, optional) — a specific EPUB file of the book; defaults to
the primary EPUB file.
**Returns:** `application/json` — matches [`EpubInfo`](../../src/types.ts).

| Field           | Type           | Description                                                                                               |
| --------------- | -------------- | --------------------------------------------------------------------------------------------------------- |
| `containerPath` | string         | Path to the OPF package file inside the zip (from `container.xml`)                                        |
| `rootPath`      | string         | Directory prefix that internal hrefs resolve against (may be `""`)                                        |
| `spine`         | array          | Reading order: `{ idref, href, mediaType, linear }` per document                                          |
| `manifest`      | array          | Every internal file: `{ id, href, mediaType, size }`                                                      |
| `optionalFiles` | array?         | Present optional META-INF files (encryption, display-options, calibre bookmarks)                          |
| `toc`           | object \| null | Nested table of contents (see below); may be `null` if none was parseable                                 |
| `metadata`      | object         | Dublin Core: `title`, `creator`, `language`, `publisher`, `description`, `identifier` (only present keys) |
| `coverPath`     | string \| null | Internal path of the cover image, if identified                                                           |

`toc` nodes are `{ label, href?, children? }` and nest arbitrarily. `href` values are resolved
against `rootPath` and may carry a `#fragment` — that's how one spine document can hold many TOC
entries (the MCP treats each flattened TOC entry as a "chapter" and slices the XHTML by anchor
range).

**Example:**

```json
{
  "containerPath": "OEBPS/content.opf",
  "rootPath": "OEBPS/",
  "spine": [
    {
      "idref": "chapter1",
      "href": "OEBPS/chapter1.xhtml",
      "mediaType": "application/xhtml+xml",
      "linear": true
    }
  ],
  "manifest": [
    {
      "id": "chapter1",
      "href": "OEBPS/chapter1.xhtml",
      "mediaType": "application/xhtml+xml",
      "size": 12345
    },
    { "id": "css", "href": "OEBPS/style.css", "mediaType": "text/css", "size": 678 },
    {
      "id": "cover-image",
      "href": "OEBPS/cover.jpg",
      "mediaType": "image/jpeg",
      "size": 45678
    }
  ],
  "optionalFiles": [],
  "toc": {
    "label": "Table of Contents",
    "children": [
      { "label": "Chapter One", "href": "OEBPS/chapter1.xhtml#ch001" },
      { "label": "Chapter Two", "href": "OEBPS/chapter1.xhtml#ch002" }
    ]
  },
  "metadata": {
    "title": "Book Title",
    "creator": "Author Name",
    "language": "en",
    "publisher": "Publisher Name",
    "identifier": "urn:isbn:0000000000000"
  },
  "coverPath": "OEBPS/cover.jpg"
}
```

### `GET /api/v1/epub/{bookId}/file/{path}`

**Purpose:** Fetch one raw internal file out of the EPUB — an XHTML content document, a
stylesheet, an image, a font, etc. This is how a reader loads chapter markup and assets, and how
the MCP pulls the XHTML for a section before extracting its text.
**Auth:** Bearer JWT; caller must have access to the book's library.
**Path params:**

- `bookId` (integer) — the book id.
- `path` (string) — the file's **internal EPUB path**, and it may contain `/` (it's a wildcard
route segment, e.g. `OEBPS/chapter1.xhtml`). Each segment is URL-decoded server-side; the path
is normalized and validated against the manifest, so `..` traversal and entries not in the
archive are rejected (`403`/`404`).
**Query params:** `fileId` (integer, optional) — target a specific EPUB file of the book;
defaults to the primary EPUB file.
**Returns:** the file's **raw bytes**. `Content-Type` **varies by file** — it comes from the
manifest's declared media type (falling back to an extension guess), e.g.
`application/xhtml+xml` for content, `text/css`, `image/jpeg`/`image/png`/`image/svg+xml`,
`font/woff2`, etc. `Content-Length` is set when known, and responses carry
`Cache-Control: public, max-age=3600`. This is a binary/passthrough endpoint — there is no JSON
body.
</content>

## MCP sections and cache

A null or absent TOC falls back to whole readable spine sections. With `includeLocators: true`, `list_chapters`, `get_chapter` and `search_in_book` hits add each section's `spineHref`, `startAnchor` and `endAnchor` (the TOC fragment where the section starts, and the next section's fragment in the same file where it ends; `null` for a file boundary). They are omitted by default, and the section count is capped (see build limits below), so the listing stays bounded. Flattened TOC anchor ranges remain the chapter model; BookOrbit TTS spine/block coordinates and annotation indices are separate.

`get_book_text` reads the same cached sections, joined in order with `\n\n`, and pages that joined text with `offset` / `maxChars` (default 24,000, maximum 50,000). Its `sections` field marks each MCP section in the page (`textOffset` in the page, `chapterOffset` for `get_chapter`, `continued`). It makes no extra upstream request beyond the book-detail authorization (and the build on a cold cache).

Every text call authorizes current book access before using disk content. Cache isolation includes server, authenticated user, book, file, parser version, and metadata fingerprint. The fingerprint covers the book's `updatedAt` and the selected file's ID, format, role, size, filename, `fileHash` and `contentVersion` (the file row's `updatedAt`, from [book detail](books.md#single-book)); the last two catch a file replaced in place. A 24-hour expiry or invalid/missing sections triggers a rebuild; after a build the book detail is read again, and if its fingerprint changed (or access was lost) the build is discarded with "Book {id} changed while its text was being extracted; try again." instead of publishing mixed content; complete generations are published atomically, with at most four concurrent XHTML requests across builds. Legacy per-book caches are ignored.

Each XHTML response is read at most 32 MiB (`RESPONSE_LIMITS.resource` in `src/bookorbit-client.ts`). Build limits (`EPUB_BUILD_LIMITS` in `src/book-service.ts`): at most 2,000 MCP sections and 1,000 distinct spine files (both checked from `/info` before any XHTML request), 64 MiB of fetched XHTML in total (UTF-8 bytes) and 32,000,000 extracted characters. Exceeding one fails the tool with "Book {id}'s EPUB is too large to extract: …" naming the limit, and nothing is cached. The first failed XHTML request stops the build: requests already in flight finish, and no new ones start. Only extracted EPUB content is cached. Extraction keeps element text with paragraph breaks and drops `script`, `style`, `head` and `svg` content; the XML declaration, the DOCTYPE (with or without a public id or internal subset), other `<!…>` declarations, processing instructions and comments never reach the text, and a CDATA section contributes only its content.

The MCP resolves explicit file IDs from [book detail](books.md#single-book). Without a `fileId` it uses the primary EPUB, else the sole EPUB; several EPUBs require a `fileId`. A book with no EPUB falls back to PDF by the same rules, read through [PDF text](pdf.md) instead of these routes; an explicit `fileId` may select a PDF. Other formats are refused. The upstream reader request contract is defined by the [EPUB controller](https://raw.githubusercontent.com/bookorbit/bookorbit/v3.10.0/server/src/modules/reader/epub/epub.controller.ts).
