# Genres and tags

BookOrbit v3.9 added browse pages for genres and tags. There is **no `kind` parameter upstream**: one controller base serves two route families, `/api/v1/genres` and `/api/v1/tags`, with identical routes and shapes. The MCP tools take `kind: "genre" | "tag"` and pick the family. Genre and tag ids are separate sequences.

No permission or App Attest guard applies; sessions and API keys can call every route (the book query POST is `@KeyReadSafe()`, so read keys may use it). Visibility is the user's accessible libraries, optionally narrowed by `libraryId`, plus content filters for non-superusers. Results are live and uncached.

Verified against the v3.10.0 [controller](https://github.com/bookorbit/bookorbit/blob/v3.10.0/server/src/modules/taxonomy/taxonomy.controller.ts), [list DTO](https://github.com/bookorbit/bookorbit/blob/v3.10.0/server/src/modules/taxonomy/dto/list-taxonomy.dto.ts) and [shared types](https://github.com/bookorbit/bookorbit/blob/v3.10.0/packages/types/src/taxonomy.ts).

## `GET /genres` | `GET /tags`

MCP tool: `list_genres(kind, q?, sort?, order?, page?, size?, libraryId?)`.

| Query       | Type                                                                       | Notes                                                                                            |
| ----------- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `q`         | string, ≤200                                                               | Trimmed; accent-insensitive contains match.                                                      |
| `page`      | integer ≥0                                                                 | **Zero-based**, default 0. The MCP sends `page - 1`.                                             |
| `size`      | integer 1–200                                                              | Default 50 upstream; MCP default 25, maximum 100.                                                |
| `sort`      | `name` \| `bookCount` \| `readProgress` \| `libraryCount` \| `lastAddedAt` | Default `name`. `readProgress` is `readCount / bookCount`, then `readCount`; ties break on name. |
| `order`     | `asc` \| `desc`                                                            | Default `asc`.                                                                                   |
| `libraryId` | integer ≥1                                                                 | A library the user cannot see gives an empty page.                                               |

`page * size` (zero-based) must be at most 50,000, otherwise 400.

Response `TaxonomyPage`: `{ items, total, page, size, totals: { genre, tag } }`. `totals` ignores `q`. Each item is `{ id, name, bookCount, readCount, readingCount, libraryCount, lastAddedAt, coverBookIds }`; `readCount` counts books with status `read`, `readingCount` `reading` or `rereading`. The MCP returns `{ kind, total, page (1-based), size, totals, entries }` and drops `coverBookIds`.

## `GET /genres/{id}` and `GET /genres/{id}/similar` (and the `/tags` pair)

MCP tool: `get_genre(kind, id)` calls both in parallel.

- Detail `TaxonomyDetail`: `{ id, kind, name, bookCount, libraries: { id, name, bookCount }[] }`, libraries with the most books first.
- Similar `{ items: { id, name, bookCount }[] }`: other names of the same kind whose unaccented `strict_word_similarity` is at least 0.5 in either direction, excluding the entry itself, at most 40, by book count then name. Only names with visible books are included.

Both answer 404 `Genre not found` / `Tag not found` when the entry is missing or has no visible books; the MCP hint points to `list_genres` and `get_book`'s refs.

## `POST /genres/{id}/books/query` | `POST /tags/{id}/books/query`

MCP tool: `get_genre_books(kind, id, libraryId?, q?, filter?, sort?, page?, size?, randomSeed?, collapseSeries?, collapseLinked?)`.

Optional query parameter `libraryId`. The body is a `BookQuery`, the same as [`/books/query`](query.md): the MCP validates it with the `query_books` schema (default sort `addedAt desc`, `collectionOrder` refused) and sends zero-based `pagination`. BookOrbit ANDs the filter with membership in this genre or tag. The response is a `BooksPage` (zero-based `page`, returned 1-based by the MCP) of book cards, shaped like `query_books`.

**The id is not checked here.** An unknown id, or a `libraryId` the user cannot see, returns an empty page rather than a 404. The route is read-only and on the [retry allowlist](README.md#base-url-authentication-and-paging).

## Refs on book detail

`GET /books/{id}` returns `genres: string[]`, `tags: string[]` and, since v3.9, `genreRefs` and `tagRefs` (`{ id, name }[]` in the same order). `get_book` returns the refs (empty when absent). Book cards carry names only, so resolve a card's genre with `list_genres(kind, q)`.

`POST /genres/{id}/books/jump-buckets` exists for the web UI's alphabet jump bar and is not used.
