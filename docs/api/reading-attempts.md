# Reading attempts

### `GET /api/v1/books/{bookId}/reading-attempts`

MCP tool: `get_reading_attempts(bookId, page?, pageSize?)`. The server checks book access and returns the configured user's history. Pagination is server-side and one-based: MCP default page 1, page size 25, maximum 100. The HTTP response is `{ items, total, page, pageSize }`; the MCP returns `{ bookId, attempts, total, page, pageSize }`.

| Item field                       | Meaning                                                                     |
| -------------------------------- | --------------------------------------------------------------------------- |
| `id`, `bookId`                   | Attempt and book IDs.                                                       |
| `startedOn`, `endedOn`           | Nullable date strings; keep them as dates rather than inventing times.      |
| `outcome`                        | `completed`, `skimmed`, `abandoned`, or null for an unfinished attempt.     |
| `origin`                         | `manual`, `bookorbit`, `kobo`, `koreader`, `hardcover`, or `migration`.     |
| `externalProvider`, `externalId` | Nullable source references.                                                 |
| `rating`                         | This read's own 0.5–5 stars, or null. A half star comes from `ratingExact`. |
| `totalSessions`, `totalSeconds`  | Session count and duration in seconds.                                      |
| `createdAt`, `updatedAt`         | Stored timestamps.                                                          |

This tool reads attempts only. It does not start a reread, reset progress, or edit historical outcomes. Results remain live and uncached.

Verified against [shared book types](https://raw.githubusercontent.com/bookorbit/bookorbit/v3.10.0/packages/types/src/book.ts), [request DTO](https://raw.githubusercontent.com/bookorbit/bookorbit/v3.10.0/server/src/modules/user-book-status/dto/reading-attempt.dto.ts), and [controller](https://raw.githubusercontent.com/bookorbit/bookorbit/v3.10.0/server/src/modules/book/reading-attempt.controller.ts).
