# Changelog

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
