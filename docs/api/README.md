# BookOrbit HTTP API reference

This reference supports **bookorbit-mcp v0.10.0** against **BookOrbit v3.14.0**, re-audited **2026-12-29** from source. The pinned stable commit is `d4463fbcbf0117da7fc669faf0642a3b81da0cde` (`v3.14.0`). The original audit (2026-10-02) pinned v3.2.0 `d1b3fae7f701ba5e0e95192804aeec95ad49353b`; the re-audit diffed every consumed controller, DTO and shared type v3.2.0 → v3.9.0 → v3.10.0 → v3.12.0 → v3.13.0 → v3.14.0 and wrote new pages for the endpoints added since. Pages that still cite an older version describe contracts that later diffs found unchanged for the MCP. See the [coverage review](../coverage-review-2026-11.md).

The live `GET /api/docs-json` identified v3.2.0 and **655 paths** during the original audit; the November re-audit made no live calls. It establishes routes and request schemas, but many response schemas are opaque. Pinned upstream controllers, DTOs, services, and shared types establish the selected response contracts documented here. A future live spec may describe a different release; it does not replace this versioned audit.

**Read-only is semantic.** `POST /books/query` reads library data; HTTP authentication POSTs establish/refresh the configured account session. `request_book` is the explicit beta write exception; the other tools inspect data. The broader reference includes historical HTTP reader/image/download routes that are not MCP tools.

## Base URL, authentication, and paging

Library endpoints use `<BOOKORBIT_URL>/api/v1/...`. Configure the instance base URL, without `/api/v1`; the client strips a trailing slash. Bearer authentication is required unless a page explicitly says otherwise. See [authentication.md](authentication.md) for API keys, native login, rotating refresh tokens, and static-session requirements.

**Retries.** `isRetryableRequest` in `src/bookorbit-client.ts` is an explicit allowlist: `GET` routes outside `/auth/*`, and the read-only query POSTs `/books/query`, `/smart-scopes/{id}/books/query`, `/genres/{id}/books/query`, `/tags/{id}/books/query` (with or without `?libraryId=`), `/libraries/{id}/books/facets` and `/dashboard/widgets/batch`. Those are retried once, after 300 ms, on 502, 503, 504 or a network error; a timeout is retried only for a `GET`. Auth routes, `POST /book-requests/availability`, `POST /book-requests`, `POST /books/bulk-set-status`, `POST /books/bulk-set-rating`, the collection writes, the annotation create and delete and any other write are never retried, so an uncertain write is never repeated. A request with no response (fetch's `TypeError`, or the 30-second timeout) becomes `UpstreamNetworkError`: the message names the method, the path without its query and the cause code from `error.cause` (`ECONNREFUSED`, `ECONNRESET`, `UND_ERR_SOCKET`, …), tool errors add a `Hint:` for the code, and each failed attempt logs one stderr line (`bookorbit-mcp: <METHOD> <path> got no response from BookOrbit (<code>).`, no headers, bodies or query). A write that fails this way while sent is `WriteNotConfirmedError` ("Could not confirm …", plus the read to check); one that fails before it is sent (sign-in, or the tool's own lookup), or whose own connection never opened (`neverSent`: `ECONNREFUSED`, `ENOTFOUND`, `EAI_AGAIN`, `UND_ERR_CONNECT_TIMEOUT` and the TLS certificate codes in `TLS_CERTIFICATE_CODES`, all raised before undici writes the request), is `WriteNotSentError` ("… was not sent, so nothing changed"). A sign-in (`/auth/login` or `/auth/refresh`) that fails in a way BookOrbit may already have processed (a reset, a closed connection, a timeout) says "… was not sent: … Signing in may have renewed the session, but the write itself was never sent, so trying again is safe" instead, because BookOrbit may have created or rotated a session whose answer was lost; the client keeps its session (an SSO file is not marked rejected) and the next call signs in again as usual, saving a rotated session. `ECONNRESET`, `EPIPE`, `UND_ERR_SOCKET`, `UND_ERR_CLOSED`, `ETIMEDOUT`, `EHOSTUNREACH`, a failure without a code and the timeout stay unconfirmed.

**Redirects and response size.** Every upstream request (including login, refresh, login options and `/health`) is sent with `redirect: "error"`; a redirect, or a 3xx from a fetch implementation that does not follow it, raises `UpstreamRedirectError` ("BookOrbit redirected {path}; set BOOKORBIT_URL to the final https URL") and is not retried. Bodies pass through a byte counter while read (`RESPONSE_LIMITS`): 16 MiB for JSON and other API responses, 32 MiB for `/epub/{bookId}/file/{path}` and the cover/author image routes, and 64 MiB for a PDF from `/books/files/{id}/serve` ([PDF text](pdf.md)). A declared `Content-Length` over the limit is refused before reading. Exceeding a limit raises `ResponseTooLargeError` and is not retried.

MCP pages are **one-based**. Upstream browse, `/genres`/`/tags` and the `.../books/query` pages are **zero-based**. `/reading-history` uses **offset/limit**. `/reading-timeline/days` uses a **day cursor**. Upstream annotations, book sessions, reading attempts and `/book-requests` are **one-based**. Bookmarks and `/reading-progress` return unpaged arrays; the MCP slices them locally. Pages below describe HTTP conventions and explicitly identify MCP shaping where they differ.

All examples are synthetic placeholders. Nullable fields stay nullable, series indices are string labels, and author representations differ: detail objects provide IDs; search/cards provide display names.

## Audited contracts and additions

| Reference                                                       | Contracts                                                                     |
| --------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| [Authentication](authentication.md)                             | API keys, native password and SSO login, body refresh, static session JWTs    |
| [Global search](search.md)                                      | `/search` groups, matched fields, limits                                      |
| [Structured query](query.md)                                    | Read-only `/books/query`, nested filters, sorting, zero-based wire pagination |
| [Custom metadata](custom-metadata.md)                           | Active fields for `custom:<id>` rules/sorts                                   |
| [Books](books.md)                                               | Search/detail, per-book annotations/bookmarks/sessions and progress           |
| [EPUB reader](epub.md)                                          | File selection, nullable TOC, structure/files and MCP cache behavior          |
| [PDF text](pdf.md)                                              | `/books/files/{id}/serve`, local pdf.js extraction, outline sections, limits  |
| [Annotations](annotations.md)                                   | Hub filters, bounded book facets, overview, per-book pagination and locators  |
| [Series](series.md)                                             | Browse, string indices, next candidate and exact file format                  |
| [Genres and tags](genres.md)                                    | `/genres` and `/tags` index, detail, similar names, book query POST (v3.9+)   |
| [Library facets](libraries.md#post-apiv1librariesidbooksfacets) | Read-only per-library format counts under a query filter (v3.5+)              |
| [Reading attempts](reading-attempts.md)                         | Server-paginated attempt history and outcomes                                 |
| [Reading history](reading-history.md)                           | Finished reads (offset/limit), summary, per-read marks (v3.6+)                |
| [Reading timeline](reading-timeline.md)                         | Every reading day by cursor, or one day in full (v3.14+)                      |
| [Reading activity](reading-activity.md)                         | Unavailable since v3.7 (App Attest); no MCP tool                              |
| [Dashboard](dashboard.md)                                       | Widget batch, App Attest routing, resume IDs, shelf envelope                  |
| [Server info](server-info.md)                                   | `/health`, `/app-info` version and features, `/auth/me` identity              |
| [Collection writes](collections.md#writes)                      | Create, update, delete, add/remove books; ownership and 409/403/404 handling  |
| [Book uploads](uploads.md)                                      | Upload capabilities, the library upload, and the MCP's one-time upload URL    |
| [Reading-state writes](reading-state-writes.md)                 | `bulk-set-status` and `bulk-set-rating`: selection, side effects, permissions |
| [Annotation writes](annotations.md#writes)                      | EPUB create with a computed CFI, color/style update, marker-checked delete    |

## Additional reference pages

[Authors](authors.md), [collections](collections.md), [libraries](libraries.md), [metadata facets](metadata.md), [library statistics](statistics.md), [user statistics](user-statistics.md), [reader preferences](reader.md), [comic reader](cbz.md), and [OPDS](opds.md) retain useful endpoint descriptions. Only selected claims were rechecked in this v3.2.0 audit; detailed legacy examples on these pages are illustrative, not a complete verified response schema. Follow their pinned source links where present and verify any new consumed field against the target release before implementing it.

The [project README](../../README.md) lists the **65 MCP tools**. HTTP routes documented here do not imply additional MCP functionality. EPUB and PDF text, local single-user operation, and library inspection plus beta ebook requests define this release's scope. Conversion, local parsing of other formats, OCR, new audiobook/comic content tools, administrative request workflows, podcasts (disabled upstream in v3.2), exports, RAG, administrative writes, and integration mutations are excluded.

## Source discipline

Use the [v3.14.0 source tree](https://github.com/bookorbit/bookorbit/tree/d4463fbcbf0117da7fc669faf0642a3b81da0cde) as the primary contract source. Individual pages link directly to raw shared types and server code at `v3.10.0`. Controller route and DTO validation establish accepted inputs; shared types plus service/DTO response mapping establish payload fields. The original sanitized live audit (v3.2.0) verified deployment/version and representative responses without storing real book content or credentials; the v3.10.0 re-audit is source-only, so run the live checks before relying on a newly consumed field.

## Writes

MCP v0.3.0 added [book requests](book-requests.md): a bounded metadata search and `POST /book-requests` for the selected record. The search and availability pass are read-only. v0.4.0 adds [reading-state writes](reading-state-writes.md) (`set_read_status` and `set_rating`, `POST /books/bulk-set-status` and `/books/bulk-set-rating`) and [collection writes](collections.md#writes) for collections the user owns. v0.6.0 adds [annotation writes](annotations.md#writes), which create EPUB highlights at a quoted passage (`POST /books/{id}/annotations`, with a CFI computed like the web reader's) and delete only the MCP's own, marker-colored annotations. Every write needs a password login or a write-access API key, sends explicit book IDs only (never a `query` selection), and is never retried. `BOOKORBIT_READ_ONLY` registers none of them; a write key's upstream authority is still the account's, whatever tools are exposed. The historical read-only API audit still describes the other tools.
