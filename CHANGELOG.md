# Changelog

## Unreleased

- BookOrbit v3.7+ App Attest: `list_currently_reading` and the guarded `get_dashboard_widget` kinds now use `POST /dashboard/widgets/batch`; a failed widget is a tool error. `get_smart_scope_books` uses `POST /smart-scopes/{id}/books/query` and gains optional `filter` and `sort`. Removed `get_reading_activity` (no unguarded route) and the `highlights` widget kind (use `list_annotations`). 42 tools.
- External metadata providers (BookOrbit v3.6+): `search_requestable_books`, `request_book` and community-rating query rules accept external provider keys alongside the built-ins, and external candidates and provider statuses are no longer dropped.
- Query grammar: `moreThanAgo`, the `authorGender`, `storyGuide` and `originalPublishedYear` fields, the `originalPublishedYear` sort, and validated `format` values including `djvu`, `epub:plain` and `epub:readalong`.
- Linked editions: `get_book` returns `linkedBooks`, `linkSelf`, `linkGroupId`, `linkIsLead`, `editionName` and `originalPublishedYear`; book cards carry `linked` and `editionName`; `collapseLinked` on `query_books`, `get_smart_scope_books`, `get_series_books` and `get_author_books`.
- API key auth (BookOrbit v3.8+): `BOOKORBIT_API_KEY` is validated at startup, sent only as `Authorization: Bearer`, and never refreshed or re-authenticated; a 401 reports an invalid, expired or revoked key. Precedence is API key, then `BOOKORBIT_TOKEN`, then username and password, with ignored variable names on stderr. A `bok_` value in `BOOKORBIT_TOKEN` is rejected.
- Actionable errors: known BookOrbit failures add a `Hint:` line to the tool error (App Attest codes, `API_KEY_READ_ONLY`, `API_KEY_ROUTE_FORBIDDEN`, `API_KEYS_DISABLED`, invalid keys, `Missing permission`, library access, `BOOK_MERGED` with its `targetBookId`, request destination codes, and 404s on an ID pointing to the matching discovery tool). `BookOrbitError` keeps `errorMeta`.
- Added the read-only `get_server_info` tool: MCP name/version, configured auth mode, BookOrbit health (`/health`), version and features (`/app-info`), and the authenticated user (`/auth/me`), each part with its own error. Only whitelisted fields are returned. 43 tools.
- Server `instructions` at `initialize` (about 500 characters): IDs come from discovery tools, the `get_book` → `list_chapters` → `get_chapter` read flow, and `request_book`/`WRITE:` tools need explicit user intent.
- Tool annotations: `openWorldHint: true` on `search_requestable_books`, `search_author_metadata` and `request_book` (external metadata providers) and `false` on every other tool; `request_book` stays `destructiveHint: false`, `idempotentHint: false`.
- Bounded retries: a `GET` outside `/auth/*` or an allowlisted read-only query POST (`/books/query`, `/smart-scopes/{id}/books/query`, `/genres|tags/{id}/books/query`, `/dashboard/widgets/batch`) is retried once after 300 ms on 502/503/504 or a network error. Timeouts are retried only for `GET`. Auth routes, request availability, `POST /book-requests` and writes are never retried.
- New pass-through fields: author `gender`/`workCount`, book `providerIds`/`providerLinks`, series volume counts and `workCount`, attempt `rating`, session `sessionType`/`device`, annotation `starredAt`.
- Reading history (BookOrbit v3.6+): `get_reading_history` (finished reads, completed only by default, with outcome, year/quarter, search, book and sort filters; MCP pages translated to BookOrbit's offset/limit, default 25, maximum 100), `get_reading_history_summary` (totals, records, goal) and `get_reading_history_marks` (a read's highlight and journal preview). They replace the removed `get_reading_activity` where possible; linked editions count as one work. 46 tools.
- Genres and tags (BookOrbit v3.9+): `list_genres(kind)` pages the `/genres` or `/tags` index (MCP pages translated to zero-based), `get_genre` adds the per-library counts and similar names, and `get_genre_books` uses the read-only `POST /genres|tags/{id}/books/query` with the `query_books` grammar. `get_book` returns `genreRefs`/`tagRefs` (cards carry names only). 49 tools.
- Your book requests: `list_my_book_requests` (`GET /book-requests`, one-based pages with BookOrbit's `limit`, view/status/media/q filters and sorting, plus per-view counts from `/book-requests/view-counts`) and `get_book_request`. Statuses and reasons are validated as open strings; `requesterUserId` is never sent; the admin-only summary counts are not exposed. 51 tools.
- `request_book` accepts an optional `targetBookId` to file the EPUB into an existing book that has no ebook-kind file (for example audiobook-only), and returns `targetBookId` (null when BookOrbit dropped the target). `SUBMIT_TARGET_BOOK_HAS_MEDIUM` and `SUBMIT_TARGET_BOOK_NOT_FOUND` get hints. The write is still never retried.
- Metadata cache (BookOrbit v3.4+): `fresh` on `search_requestable_books` and `search_author_metadata` sends `cache=refresh`; results report `cache` (`fetchedAt`, `stale`) when the cache answered, plus `cacheHits`. `search_requestable_books` also takes `resultsPerProvider` (1–20, BookOrbit default 5).
- Added the read-only `get_library_facets` (BookOrbit v3.5+): `POST /libraries/{id}/books/facets` with an optional `query_books` `q`/`filter`, returning the matching `total`, `libraryTotal` and per-format book counts. The facets POST joins the retry allowlist. 52 tools.
- Added the read-only `list_reading_progress` (BookOrbit v3.6+, `GET /reading-progress`): text, narration, Kobo and KOReader positions for every file of a book (unread files included) or for one file, with exactly one of `bookId`/`fileId`. Percentages are 0–100, the same scale as `get_reading_progress`; files are paged locally (default 25, maximum 100). 53 tools.

## 0.3.0 — 2026-10-02

- Added `search_requestable_books` for bounded external metadata search with provider identities, availability, destination defaults and partial-search warnings.
- Added the beta `request_book` write tool for the explicitly selected EPUB ebook. Canonical provider lookup precedes creation; server deduplication can subscribe to an existing request.
- Requests use normal account permissions and configured approval/automation; optional language, note and destination overrides are supported. No automatic self-fulfilment or admin actions.
- MCP annotations distinguish the single write from 42 read-only tools. Submission failure handling avoids automatic retries after an uncertain outcome.

## 0.2.0 — 2026-10-02

Targets BookOrbit v3.2.0 stable (`d1b3fae7f701ba5e0e95192804aeec95ad49353b`), audited against the July 15 baseline (`014c0af456194d05e4c169bc87b9b1f7d8658ab9`).

- Added eight read-only tools: `search_library`, `query_books`, `list_custom_metadata_fields`, `get_next_series_book`, `get_annotation_overview`, `get_bookmarks`, `get_reading_attempts`, and `get_reading_activity`. All existing 33 tool names remain.
- Updated HTTP contracts, response validation, string series indices, author references, shelves, and one-based MCP browse pagination. Book details retain navigation IDs and custom metadata; browse and session tools expose supported filters/sorts.
- Bounded annotation responses by default, retained locators and timestamps, and exposed annotation filters, overview, and bounded book facets. Added reading-resume IDs and the `highlights` dashboard widget.
- Replaced cookie-dependent authentication with native login and rotating refresh tokens in memory; deduplicated refreshes and added 30-second request timeouts. Static bearer tokens still require an active session and do not refresh automatically.
- Added explicit EPUB file selection, null-TOC fallback, and cache authorization/isolation by server/user/book/file/parser. Cache metadata fingerprints, 24-hour expiry, corruption recovery, atomic publishing, and four-way fetch concurrency replace legacy per-book caches.
- Revised configuration, tool examples, scope, and API references using the pinned v3.2.0 source. Text extraction remains EPUB-only; next-series candidates preserve their exact format.
- Chapter labels and text are read from one authorized cache snapshot, preventing mixed revisions during a file replacement.
- Collapsed-series cards preserve group counts and series navigation; author book pages retain their underlying book totals.
