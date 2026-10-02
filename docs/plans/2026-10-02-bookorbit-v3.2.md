# BookOrbit MCP v3.2.0 update

Approved implementation scope: read-only, single-user/local, EPUB text only, current stable BookOrbit v3.2.0 (d1b3fae7f701ba5e0e95192804aeec95ad49353b). Keep existing 33 MCP tool names and add eight focused tools. Compare upstream against July 15 local-time baseline 014c0af456194d05e4c169bc87b9b1f7d8658ab9. No older-server compatibility layer.

## Tasks

1. Repair client contracts/authentication: shelf `{books,total}`, string series indices, nullable consumed fields, object author refs, response Zod validation, public one-based browse pages mapped to upstream zero-based; native login/rotating body refresh singleflight, static bearer support, 30s timeout and actionable errors. Add read API methods and query schemas for tasks 3/4.
2. Reader/cache correctness: optional fileId on all text tools; primary EPUB then sole alternative else explicit selection; verify ownership; null TOC spine fallback; preserve TOC sections; namespace by server/authenticated user/book/file/parser; authorize before cached content; metadata fingerprint/24h expiry/atomic write/missing-section rebuild; concurrency four.
3. Add `search_library`, `query_books`, `list_custom_metadata_fields`, `get_next_series_book`, `get_annotation_overview`, `get_bookmarks`, `get_reading_attempts`, `get_reading_activity`. Root query wire `{filter,sort,pagination:{page:page-1,size},q,randomSeed,collapseSeries}`, page1 size25 max100 addedAt-desc default. Global search q2..200 limit5 max10. Keep exact upstream filter semantics; reject collection-only root sort.
4. Existing tool updates: search limit20; richer bounded book output/navigation IDs; browse filters/series completion; per-endpoint annotation filters/locators/timestamps; get_annotations always page1 size25 max100 envelope with total annotationCount and pagination; annotate-book facet q/limit/status/selectedId; bookmarks local paging and attempts server paging; sessions filter/sort; currently-reading resume IDs; highlights widget; MCP read-only hints. Mutable data remains uncached.
5. Synthetic contract/protocol tests and sanitized live smoke, docs/examples/API audit revision, changelog and version0.2.0. Require format check, lint, typecheck, tests, build. No publishing or merge into main.

## Boundaries

No write/admin/integration tools, conversion/local nonEPUB parsing, new audiobook/PDF/comic content tools, request workflows, podcasts, exports or RAG. Next-series `formatGroup=epub` is the server's broad ebook group; report returned exact format, do not promise literal EPUB. Preserve existing metadata/progress support. Do not replace TOC sections with TTS spine/block coordinates.

## Implementation verification

Implemented as MCP v0.2.0 with 41 read-only tools. Final checks: 132 offline tests, formatting, ESLint, typecheck, build, live v3.2.0 API smoke, and built MCP stdio smoke passed. Review identified and regression-tested nullable cover paths, distinct book/file endpoint identity, same-snapshot chapter metadata/text, and preservation of collapsed-series counts/navigation. The final scoped review has no outstanding findings.

Implementation choices: native refresh credentials remain in memory; new activity tools expose only supported parameters (no days window); next-series navigation reports exact formats from the broad ebook group; legacy cache provenance is not migrated; older server compatibility and new non-EPUB tools remain outside scope. Work stays on a feature branch for review, without a merge or publication.
