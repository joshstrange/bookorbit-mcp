# Structured book queries

### `POST /api/v1/books/query`

This POST performs a **read-only query** over visible books. MCP tool: `query_books(q?, filter?, sort?, page?, size?, randomSeed?, collapseSeries?)`.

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

`sort` is an ordered array of `{ field, dir: "asc" | "desc" }`, with up to five tiers. Root queries reject `collectionOrder`, which requires a collection scope. `q` has maximum length 200. `randomSeed` is an integer from 0 through 2,147,483,647; reuse it across pages when sorting by `random`. `collapseSeries` controls grouping at the server.

The MCP returns `{ total, page, size, books }`, shapes book cards with `bookId` and selected metadata, and converts its page number back to one-based. It does not return the HTTP `items` key. Preserve the server's field semantics: `format` and `fileSize` filters use the primary file; file size is bytes. Rule/sort string names and casing follow upstream exactly. Series index labels remain strings in results even where numeric comparison operators are available.

The server also limits filter depth and deep offset windows. Consult [the request pipe](https://raw.githubusercontent.com/bookorbit/bookorbit/v3.2.0/server/src/modules/book/pipes/book-query.pipe.ts) and [rule validator](https://raw.githubusercontent.com/bookorbit/bookorbit/v3.2.0/server/src/modules/book/utils/group-rule.validator.ts) for bounds. [Shared query types](https://raw.githubusercontent.com/bookorbit/bookorbit/v3.2.0/packages/types/src/query.ts) define field/operator compatibility; [query builder](https://raw.githubusercontent.com/bookorbit/bookorbit/v3.2.0/server/src/modules/book/book-query-builder.service.ts) establishes their execution semantics.

### `POST /api/v1/smart-scopes/{id}/books/query`

MCP tool: `get_smart_scope_books(scopeId, q?, filter?, sort?, page?, size?)`. The old `GET /api/v1/smart-scopes/{id}/books` requires App Attest since BookOrbit v3.7, so the MCP uses this read-only POST. It takes the same `BookQuery` body and returns the same zero-based page envelope as `/books/query`; the MCP maps pages the same way. HTTP status is 201.

Differences from `/books/query`:

- **Filter:** BookOrbit ANDs the scope's saved filter with the body `filter`, so the body can only narrow the scope.
- **Sort:** an empty or absent `sort` falls back to the scope's saved default sort. The MCP therefore sends `sort: []` unless a sort is given, instead of the `addedAt` default that `query_books` uses.
- **Access:** 404 `SmartScope not found`; 403 unless the scope is the user's own, public, or the user is a superuser. A scope with no filter returns an empty page.

Verified against the v3.10.0 [smart scope controller](https://github.com/bookorbit/bookorbit/blob/v3.10.0/server/src/modules/smart-scope/smart-scope.controller.ts) and [service](https://github.com/bookorbit/bookorbit/blob/v3.10.0/server/src/modules/smart-scope/smart-scope.service.ts).
