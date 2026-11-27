# Global library search

### `GET /api/v1/search`

Search visible books, authors, and series together. MCP tool: `search_library(query, limit?, libraryId?)`; it sends `query` as HTTP `q`.

| Parameter   | Contract                                    |
| ----------- | ------------------------------------------- |
| `q`         | Required trimmed string, 2–200 characters.  |
| `limit`     | Results per group, default 5, integer 1–10. |
| `libraryId` | Optional positive library ID.               |

The response is `{ query, books, authors, series }`. Each group is `{ items, total }`; each hit is `{ item, matchedField, matchedText }`. `matchedText` is nullable; fields identify title, author, series, narrator, or name matches. `total` is the matching group count, not the number of returned hits. The nested item contains the appropriate book card, author summary, or series summary, preserving navigation IDs.

```json
{
  "query": "Book Title",
  "books": {
    "items": [
      {
        "item": { "id": 123, "title": "Book Title" },
        "matchedField": "title",
        "matchedText": "Book Title"
      }
    ],
    "total": 1
  },
  "authors": { "items": [], "total": 0 },
  "series": { "items": [], "total": 0 }
}
```

The example shows the HTTP response and trims nested items for readability. MCP `search_library` keeps the group/hit envelope but shapes book items with `bookId`, author items with `authorId`, and series items with `seriesId` instead of HTTP `id`. Author/series items include name and book count; book items include title, author names, series label, year, genres, and EPUB availability. `search_books` remains the separate book-only `/books/search` tool, with a maximum limit of 20.

Verified against [search types](https://raw.githubusercontent.com/bookorbit/bookorbit/v3.10.0/packages/types/src/search.ts), [request DTO](https://raw.githubusercontent.com/bookorbit/bookorbit/v3.10.0/server/src/modules/search/dto/global-search.dto.ts), and [search service](https://raw.githubusercontent.com/bookorbit/bookorbit/v3.10.0/server/src/modules/search/search.service.ts).
