# Repository guidance

BookOrbit MCP is a local, single-user MCP server for BookOrbit v3.10.0. It exposes EPUB text through navigation and bounded excerpts, plus live library discovery, annotations, reading state, and statistics. MCP v0.4.0 exposes 60 tools: 52 reads and 8 writes (the beta `request_book`, plus read status, rating, and collection writes for the configured user).

## Development workflow

Use `package.json` for current commands. Required checks are `npm run format:check`, `npm run lint`, `npm run typecheck`, `npm test`, and `npm run build`; CI runs all five. Offline tests use synthetic fixtures. Keep real library metadata, credentials, and copyrighted book text out of committed fixtures and logs.

HTTP mode (`src/http.ts` → `dist/http.js`, handler in `src/http-server.ts`) serves the same `buildServer()` surface as stdio over stateless Streamable HTTP on `POST /mcp` with one shared client/cache per process; the MCP gateway depends on its port 8000, `/mcp`, `/health`, env names and image name, so don't change them without coordinating.

Live checks are `node --import tsx scripts/smoke.mts` and `node --import tsx scripts/mcp-check.mts`. They read a gitignored `.env`; the protocol check uses the built server. Report skipped live checks separately from offline test results.

## Architecture and invariants

`tools.ts` validates MCP inputs and shapes bounded output. `book-service.ts` orchestrates the HTTP client, EPUB structure/text extraction, and disk cache. `bookorbit-client.ts` owns authenticated requests and upstream response validation.

- **Text selection:** the three EPUB text tools accept `fileId`. Resolve a primary EPUB first, then a sole alternative, otherwise require explicit selection. Validate that a selected file belongs to the accessible book and is literal EPUB. BookOrbit's `epub` reader group also contains non-EPUB ebooks; next-series navigation must preserve exact returned formats.
- **Chapters:** flatten TOC entries into anchor-range sections; readable spine files provide fallback sections, including when the TOC is null. Keep MCP section indices distinct from upstream annotation/TTS spine and block indices.
- **Bounded output:** `list_chapters` has no text body; `get_chapter` provides character limits and offset pagination; in-book search provides snippets and refetchable locations. `get_annotations` always requests a page and reports the upstream total as `annotationCount`.
- **Pagination:** public MCP pages start at 1. Translate browse/query requests to zero-based upstream pages and returned envelopes back to MCP pages. Annotations, reading sessions, and reading attempts already use one-based pages. Bookmark paging is local over an upstream array. Preserve endpoint-specific `size` / `pageSize` names.
- **Authentication:** password login uses `clientKind: "native"` and device label `bookorbit-mcp`. Store access/rotating JSON refresh tokens and expiries in memory; deduplicate concurrent refreshes. Static tokens require an active upstream session and `sid`; they have no automatic refresh. Requests have a 30-second timeout.
- **Cache authorization:** verify book access before returning cached text. Namespace by normalized server, authenticated user, book, file, and parser version. Use metadata fingerprints and 24-hour expiry; rebuild missing/corrupt data, publish atomically, deduplicate concurrent builds, and limit spine fetch concurrency to four. Ignore legacy caches scoped only by book ID.
- **Live data:** metadata/discovery, annotations, bookmarks, reading state, dashboard, and statistics call the client directly and remain uncached. Retain annotation CFI/file locators, `positionStatus`, and `highlightedAt`.
- **API distinctions:** detail authors are objects with IDs; search/cards expose author names. Series indices are strings. Shelves return `{ books, total }` upstream; MCP preserves `type`, returned `count`, `books`, and nullable `total`. `list_annotated_books` is a bounded facet/typeahead, not an exhaustive list.
- **Book requests:** `search_requestable_books` is a bounded external metadata SSE search plus read-only availability queries. `request_book` is the request write; rehydrate the selected provider identity, fill sparse lookup fields from bounded short-lived search selections, submit an EPUB preference for the configured account, and report create/subscription/status accurately. Normal server permissions/approval/automation apply. Keep creation tests synthetic, never invoke submission or any other write in live smoke scripts, and never retry an uncertain write automatically. See [request API](docs/api/book-requests.md) when changing this flow.
- **Read-only semantics:** safe querying may use POST (`/books/query`). Set MCP read-only hints for read operations rather than classifying solely by HTTP verb.

When changing an HTTP contract or tool schema, read [docs/api/README.md](docs/api/README.md), then the endpoint's reference and pinned upstream controller/DTO/shared type. The index records the audit version and verification limits. Use upstream source for opaque OpenAPI response schemas; preserve endpoint-specific filter names, enum values, timezone, and units. Update user docs and synthetic contract/protocol tests with changed behavior.

## Scope

Target current stable BookOrbit v3.10.0 without an older-server compatibility layer. Since v3.7, App Attest guards some routes (dashboard widget GETs, `activity-*` statistics, `GET /smart-scopes/:id/books`) for every non-app client; never call a `@RequireAppAttest` route. Text extraction stays EPUB-only through the server reader API; the MCP does not download/unzip books locally. Preserve existing metadata/progress support. Conversion, non-EPUB content parsing, new audiobook/PDF/comic content tools, administrative request actions, podcasts, exports, RAG, administrative writes, library metadata edits, reading-progress writes, and integration mutations are outside scope. Approved user writes are `request_book`, `set_read_status`, `set_rating`, and the collection create/update/delete/add/remove tools; each is explicit, labelled `WRITE:`, never retried automatically, and reports partial or unconfirmed outcomes accurately.

See [README.md](README.md) for user configuration and the complete tool list. The approved implementation record is [docs/plans/2026-10-02-bookorbit-v3.2.md](docs/plans/2026-10-02-bookorbit-v3.2.md); the v3.10.0 retarget and approved additions are in [docs/coverage-review-2026-11.md](docs/coverage-review-2026-11.md).
