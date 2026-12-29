# Structured book queries

### `POST /api/v1/books/query`

This POST performs a **read-only query** over visible books. MCP tool: `query_books(q?, filter?, sort?, page?, size?, randomSeed?, collapseSeries?, collapseLinked?)`.

MCP defaults are page **1**, size **25** (maximum **100**), and sort `[{ "field": "addedAt", "dir": "desc" }]`. The client sends page minus one inside `pagination`, not top-level `page` or `size`:

```json
{
  "q": "Book Title",
  "filter": {
    "type": "group",
    "join": "AND",
    "rules": [
      { "type": "rule", "field": "genre", "operator": "includesAny", "value": ["Genre"] },
      {
        "type": "group",
        "join": "OR",
        "rules": [
          { "type": "rule", "field": "rating", "operator": "gte", "value": 4 },
          { "type": "rule", "field": "custom:123", "operator": "isTrue" }
        ]
      }
    ]
  },
  "sort": [{ "field": "addedAt", "dir": "desc" }],
  "pagination": { "page": 0, "size": 25 },
  "collapseSeries": false
}
```

`filter` is a group with `type: "group"`, `join: "AND" | "OR"`, and nested `rules`. Each leaf has `type: "rule"`, `field`, `operator`, and optional `value` / `valueTo`. Values use strings, numbers, or arrays; no-value predicates such as `isTrue` omit `value`. Operators are field-specific. Community rating rules also accept a `provider`: `any`, a built-in provider key (case-sensitive, such as `openLibrary`), or an external provider's lowercase key; see [provider keys](book-requests.md#provider-keys). Custom fields use `custom:<positive field ID>`; discover IDs and types with `list_custom_metadata_fields`.

`sort` is an ordered array of `{ field, dir: "asc" | "desc" }`, with up to five tiers. Root queries reject `collectionOrder`, which requires a collection scope. `q` has maximum length 200. Since v3.14, `title` and `series` follow the account's title order (Library Order by default, so "The Hobbit" sorts under H) and compare digits as numbers, and `fileSize` sorts by the total of all of a book's files while the `fileSize` rule still reads the primary file. `randomSeed` is an integer from 0 through 2,147,483,647; reuse it across pages when sorting by `random`. `collapseSeries` controls grouping at the server. `collapseLinked: true` folds each linked-edition group into one card: the edition the user read last, else the group's lead. `total` then counts cards and `bookTotal` counts books.

The MCP returns `{ total, page, size, books }`, shapes book cards with `bookId` and selected metadata, and converts its page number back to one-based. It does not return the HTTP `items` key. Preserve the server's field semantics: a `format` rule matches any of the book's files, not only the primary; file size is bytes. Rule/sort string names and casing follow upstream exactly. Series index labels remain strings in results even where numeric comparison operators are available.

## Fields added since v3.2.0

Checked against the v3.12.0 shared query types and rule validator. The MCP validates these client-side because the server's query pipe returns a generic `Bad Request Exception` without details.

| Field                   | Operators                                                                   | Values                                                                                                                                                                                             |
| ----------------------- | --------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `authorGender`          | `includesAny`, `excludesAll`, `isEmpty`, `isNotEmpty`                       | For the list operators, a non-empty array of `female`, `male`, `non_binary`. `isEmpty` means no author on the book has a gender; `isNotEmpty` means at least one does.                             |
| `storyGuide`            | `isMissing`, `isPresent`                                                    | No value. Whether any of the book's files has a built Story Guide.                                                                                                                                 |
| `narrator`              | `includesAny`, `includesAll`, `excludesAll`, `isEmpty`, `isNotEmpty`        | Since v3.11. For the list operators, a non-empty array of names; a partial name matches, ignoring case and accents, as for `author`.                                                               |
| `storyArc`              | `includesAny`, `includesAll`, `excludesAll`, `isEmpty`, `isNotEmpty`        | Since v3.11. Comics. For the list operators, a non-empty array of **exact** arc names; resolve them with `suggest_metadata(kind: "story-arcs")`.                                                   |
| `seriesStatus`          | `isUpNext`, `hasGaps`                                                       | No value. `hasGaps` (since v3.11) matches books in a series with missing numbers, judged over every book you can see, not only those the rest of the filter keeps.                                 |
| `rating`                | `eq`, `gt`, `gte`, `lt`, `lte`, `isEmpty`, `isNotEmpty`                     | Whole numbers. BookOrbit compares and sorts by the **whole-star** value, with a half star rounded up, so `eq 5` also matches 4.5. Its column is an integer, so the MCP refuses a fractional value. |
| `originalPublishedYear` | `eq`, `notEq`, `gt`, `gte`, `lt`, `lte`, `between`, `isEmpty`, `isNotEmpty` | Numbers; the work's first publication year. Also a sort field.                                                                                                                                     |

**`moreThanAgo`** is the mirror of `withinLast`. It is available on `publishedDate`, `addedAt`, `startedAt`, `finishedAt` and custom date fields. The value is a non-negative number of **days**, as a number or numeric string; `valueTo` is unused. On `addedAt` it compares against a rolling timestamp. The other date fields compare calendar dates in the user's timezone, so `moreThanAgo: 1` means "before today".

**`format` values** are the file formats `epub`, `kepub`, `pdf`, `cbz`, `cbr`, `cb7`, `mobi`, `azw3`, `azw`, `fb2`, `djvu`, `m4b`, `mp3`, `m4a`, `opus`, `ogg` and `flac`, plus two EPUB edition keys: `epub:readalong` (an EPUB with media overlays) and `epub:plain` (an EPUB without). The server ignores unknown values, so an unknown or miscased value silently matches nothing. The MCP rejects such values instead.

The MCP accepts filters at most five groups deep (BookOrbit's limit), with at most 50 entries per group and 200 rules and groups in total; BookOrbit itself does not cap rule counts. The server also limits filter depth and deep offset windows. Consult [the request pipe](https://raw.githubusercontent.com/bookorbit/bookorbit/v3.10.0/server/src/modules/book/pipes/book-query.pipe.ts) and [rule validator](https://raw.githubusercontent.com/bookorbit/bookorbit/v3.12.0/server/src/modules/book/utils/group-rule.validator.ts) for bounds. [Shared query types](https://raw.githubusercontent.com/bookorbit/bookorbit/v3.10.0/packages/types/src/query.ts) define field/operator compatibility; [query builder](https://raw.githubusercontent.com/bookorbit/bookorbit/v3.10.0/server/src/modules/book/book-query-builder.service.ts) establishes their execution semantics.

### `POST /api/v1/smart-scopes/{id}/books/query`

MCP tool: `get_smart_scope_books(scopeId, q?, filter?, sort?, page?, size?, collapseLinked?)`. The old `GET /api/v1/smart-scopes/{id}/books` requires App Attest since BookOrbit v3.7, so the MCP uses this read-only POST. It takes the same `BookQuery` body and returns the same zero-based page envelope as `/books/query`; the MCP maps pages the same way. HTTP status is 201.

Differences from `/books/query`:

- **Filter:** BookOrbit ANDs the scope's saved filter with the body `filter`, so the body can only narrow the scope.
- **Sort:** an empty or absent `sort` falls back to the scope's saved default sort. The MCP therefore sends `sort: []` unless a sort is given, instead of the `addedAt` default that `query_books` uses.
- **Access:** 404 `SmartScope not found`; 403 unless the scope is the user's own, public, or the user is a superuser. A scope with no filter returns an empty page.

Verified against the v3.10.0 [smart scope controller](https://github.com/bookorbit/bookorbit/blob/v3.10.0/server/src/modules/smart-scope/smart-scope.controller.ts) and [service](https://github.com/bookorbit/bookorbit/blob/v3.10.0/server/src/modules/smart-scope/smart-scope.service.ts).
