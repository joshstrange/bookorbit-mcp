# Collections

Collections are user-owned, manually curated shelves of books (name + icon + an ordered set of
books) — distinct from series, which are metadata-driven. Each collection belongs to a single user.
`GET /collections` returns the signed-in user's own collections; a collection marked `isPublic` can
also be read by other users, and a superuser may read any.

All endpoints require a Bearer JWT or an API key (see [authentication](authentication.md)). The
[write routes](#writes) below need a password login or a **write** API key.

### `GET /api/v1/collections`

**Purpose:** List the user's collections, ordered by `displayOrder` then name.
**Auth:** Bearer JWT required.
**Query params:**

| Param     | Type   | Required | Description                                                                                                                                                         |
| --------- | ------ | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bookIds` | string | no       | Comma-separated book ids. When present, each returned collection also gets a `memberCount` — how many of those ids are already in it (for "add to collection" UIs). |

**Returns:** `application/json` — a bare array of `Collection` (not a page envelope).

| Field          | Type           | Description                                                                     |
| -------------- | -------------- | ------------------------------------------------------------------------------- |
| `id`           | number         | Collection id.                                                                  |
| `name`         | string         | Collection name.                                                                |
| `icon`         | string \| null | Icon identifier.                                                                |
| `description`  | string \| null | Optional description.                                                           |
| `syncToKobo`   | boolean        | Whether the collection syncs to Kobo devices.                                   |
| `displayOrder` | number         | Sort order among the user's collections.                                        |
| `bookCount`    | number         | Number of books in the collection.                                              |
| `memberCount`  | number         | Only when `bookIds` is supplied — how many of those ids are in this collection. |
| `createdAt`    | string         | ISO creation timestamp.                                                         |
| `updatedAt`    | string         | ISO last-updated timestamp.                                                     |

**Example:**

```json
[
  {
    "id": 123,
    "name": "Collection Name",
    "icon": "star",
    "description": "Collection description.",
    "syncToKobo": false,
    "displayOrder": 0,
    "bookCount": 8,
    "createdAt": "2024-01-01T00:00:00Z",
    "updatedAt": "2024-01-01T00:00:00Z"
  }
]
```

### `GET /api/v1/collections/{id}`

**Purpose:** Detail for one collection.
**Auth:** Bearer JWT required.
**Path params:** `id` (integer) — the collection id.
**Returns:** `application/json` — a single `Collection` (same fields as a list item above, without
`memberCount`). Responds `404` if the collection does not exist and `403` if it belongs to another
user (and the caller is not a superuser).

**Example:**

```json
{
  "id": 123,
  "name": "Collection Name",
  "icon": "star",
  "description": "Collection description.",
  "syncToKobo": false,
  "displayOrder": 0,
  "bookCount": 8,
  "createdAt": "2024-01-01T00:00:00Z",
  "updatedAt": "2024-01-01T00:00:00Z"
}
```

### `GET /api/v1/collections/{id}/books`

**Purpose:** Paginated list of the books in one collection.
**Auth:** Bearer JWT required.
**Path params:** `id` (integer) — the collection id.
**Query params:**

| Param            | Type    | Default | Description                                                                        |
| ---------------- | ------- | ------- | ---------------------------------------------------------------------------------- |
| `page`           | integer | `0`     | Zero-based page index.                                                             |
| `size`           | integer | `50`    | Page size, `1`–`100`.                                                              |
| `collapseSeries` | boolean | —       | When `true`, collapse books of the same series into a single representative entry. |
| `q`              | string  | —       | Free-text search within the collection's books.                                    |

**Returns:** `application/json` — `{ items: BookCard[], total, page, size }`. Access is enforced as
for `GET /collections/{id}` (`404`/`403`). Each `BookCard` item is the shared "book card" shape
(see [authors.md → `/authors/{id}/books`](authors.md#get-apiv1authorsidbooks) for the field table;
a subset is typed as `BookListItem` in `src/types.ts`).

**Example:**

```json
{
  "items": [
    {
      "id": 456,
      "title": "Book Title",
      "authors": ["Author Name"],
      "seriesId": 789,
      "seriesName": "Series Name",
      "seriesIndex": "1",
      "files": [{ "id": 1, "format": "epub", "role": "primary", "sizeBytes": 123456 }],
      "publishedYear": 2024,
      "language": "en",
      "genres": ["Genre"],
      "hasCover": true,
      "readingProgress": 0.25,
      "addedAt": "2024-01-01T00:00:00Z"
    }
  ],
  "total": 8,
  "page": 0,
  "size": 50
}
```

## Writes

Verified against BookOrbit v3.10.0 source: the [collection controller](https://github.com/bookorbit/bookorbit/blob/v3.10.0/server/src/modules/collection/collection.controller.ts), [service](https://github.com/bookorbit/bookorbit/blob/v3.10.0/server/src/modules/collection/collection.service.ts), [create](https://github.com/bookorbit/bookorbit/blob/v3.10.0/server/src/modules/collection/dto/create-collection.dto.ts) and [update](https://github.com/bookorbit/bookorbit/blob/v3.10.0/server/src/modules/collection/dto/update-collection.dto.ts) DTOs and the [shared type](https://github.com/bookorbit/bookorbit/blob/v3.10.0/packages/types/src/collection.ts). No live server was used; examples are synthetic.

| MCP tool                                                                 | Route                                   | Status | Annotations                     |
| ------------------------------------------------------------------------ | --------------------------------------- | ------ | ------------------------------- |
| `create_collection(name, description?, icon?, isPublic?)`                | `POST /api/v1/collections`              | 201    | not destructive, not idempotent |
| `update_collection(collectionId, name?, description?, icon?, isPublic?)` | `PATCH /api/v1/collections/{id}`        | 200    | destructive, idempotent         |
| `delete_collection(collectionId)`                                        | `DELETE /api/v1/collections/{id}`       | 204    | destructive, idempotent         |
| `add_books_to_collection(collectionId, bookIds)`                         | `POST /api/v1/collections/{id}/books`   | 201    | not destructive, idempotent     |
| `remove_books_from_collection(collectionId, bookIds)`                    | `DELETE /api/v1/collections/{id}/books` | 200    | destructive, idempotent         |

All are `openWorldHint: false`, start their description with `WRITE:`, and are **never retried**. After a 5xx, a timeout or a lost connection the tool reports the outcome as unconfirmed, with the cause code (such as `ECONNRESET`), and names the read to check (`list_collections`, `get_collection` or `get_collection_books`). A network failure while signing in first, or a connection that never opened (refused, a host name that did not resolve, a refused TLS certificate), says the write was not sent, so nothing changed; a sign-in that may have reached BookOrbit before failing (a reset or a timeout) says the write was not sent and that signing in may have renewed the session.

**Permissions.** None of these routes needs a BookOrbit permission or is demo-restricted. An API key must be a **write** key (a read key gets 403 `API_KEY_READ_ONLY`).

**Ownership.** Only the owner, or a superuser, can change a collection. Anyone else gets 403 `Cannot modify this collection`, **including on another user's public collection**, which is read-only. A private collection of another user is 403 `No access to this collection` (its existence is not hidden); an unknown ID is 404 `Collection not found`. An API key acts as a superuser only if it is an admin key whose owner is a superuser. Each 403 and 404 gets a hint. There are no smart or system collections in this table; smart scopes are a separate resource.

**Response.** Every route except `DELETE /collections/{id}` returns the full collection, hydrated for the caller:

```ts
{
  id: number;
  userId: number;
  name: string;
  icon: string | null;
  description: string | null;
  isPublic: boolean;
  isOwner: boolean;
  coverAspectRatio: "2/3" | "1/1";
  syncToKobo: boolean;
  displayOrder: number;
  bookCount: number;
  createdAt: string;
  updatedAt: string;
}
```

The MCP returns it as `collection` (`collectionId`, `name`, `icon`, `description`, `isPublic`, `isOwner`, `bookCount`, `coverAspectRatio`, `syncToKobo`, `displayOrder`, `createdAt`, `updatedAt`; `userId` is dropped) with the `httpStatus`. `bookCount` counts only books the caller can currently see. If a 2xx body is not a collection, the tool error says BookOrbit accepted the write and to check `list_collections`.

### `POST /api/v1/collections`

| Field              | Rule                                                                                                                                                                                                                                                                                               |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`             | required, 1–255 characters. **Not trimmed upstream**; the MCP trims it. Unique per owner, exact and case-sensitive.                                                                                                                                                                                |
| `icon`             | **required upstream**, trimmed, at most 100 characters: a Lucide icon name as the web picker emits it (PascalCase, e.g. `BookOpen`, not validated against the set) or `custom:<slug>` matching `^custom:[a-z0-9]+(?:-[a-z0-9]+)*$`. The MCP makes it optional and sends `FolderOpen` when omitted. |
| `description`      | optional, at most 1000 characters                                                                                                                                                                                                                                                                  |
| `isPublic`         | optional boolean, default `false`                                                                                                                                                                                                                                                                  |
| `coverAspectRatio` | optional `"2/3"` or `"1/1"`; not exposed                                                                                                                                                                                                                                                           |
| `syncToKobo`       | optional boolean; not exposed                                                                                                                                                                                                                                                                      |

A duplicate name is 409 `A collection with this name already exists` (no `errorCode`); the hint points to `list_collections`. Create is not idempotent, but a replay with the same name cannot duplicate the collection: it returns 409, so after an unconfirmed create a 409 on a manual retry means the first create succeeded.

```json
// request
{
  "name": "Summer reading",
  "icon": "FolderOpen",
  "description": "Beach picks",
  "isPublic": false
}
// 201: the collection, bookCount 0
```

### `PATCH /api/v1/collections/{id}`

Every field is optional, with the create rules. `description: null` clears it. Upstream, `name: null` passes validation and fails on a NOT NULL column with a 500, and `icon`/`isPublic: null` are 400s; the MCP accepts none of these nulls. An empty body only bumps `updatedAt`, so the MCP requires at least one of `name`, `description`, `icon` or `isPublic` and sends only the given fields. Errors: 400, 403, 404, 409 duplicate name. Replay is harmless apart from `updatedAt`.

### `DELETE /api/v1/collections/{id}`

204 with no body. Book memberships are deleted with the collection; the books are untouched. A replay returns **404**, so `delete_collection` reports a 404 as "not found or already deleted" without hiding the error.

### `POST` and `DELETE /api/v1/collections/{id}/books`

Body `{ "bookIds": [...] }`; `DELETE` carries it as JSON with `Content-Type: application/json`, as the web client does. The routes also accept a `query` selection, which the MCP never sends. Upstream has no size limit; the MCP accepts 1–50 IDs and drops duplicates.

Order: the ownership check, then book resolution (an unknown ID is 404 `One or more books were not found`, a book in a library the caller cannot reach is 403 `No access to this library`; either changes nothing), then a de-duplication. Add is one `INSERT … ON CONFLICT DO NOTHING`: books already present keep their position. Remove is one `DELETE … WHERE book_id IN (…)`: books not in the collection are ignored. Both are atomic, and replay is harmless. The response does not say which IDs were new or removed; only `bookCount` changes. Content filters are not applied.

```json
// request
{ "bookIds": [101, 102, 103] }
// 201 (POST) / 200 (DELETE): the collection, bookCount updated
```
