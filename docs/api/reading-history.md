# Reading history

The signed-in user's finished reads: completed, skimmed or abandoned reading attempts across the library. Feature flag `reading-history` (BookOrbit v3.6+). The controller has no permission or App Attest guard, so sessions and API keys (including read keys) can call every route below. Whole-history views leave out libraries hidden from Stats; a request for one `bookId` uses every visible library. Results are live and uncached.

These tools replace the removed `get_reading_activity` where possible: see [reading activity](reading-activity.md) for the App-Attest-guarded routes that have no replacement.

Verified against the v3.14.0 [controller](https://github.com/bookorbit/bookorbit/blob/v3.14.0/server/src/modules/reading-history/reading-history.controller.ts), [query DTO](https://github.com/bookorbit/bookorbit/blob/v3.14.0/server/src/modules/reading-history/dto/reading-history-query.dto.ts) and [shared types](https://github.com/bookorbit/bookorbit/blob/v3.14.0/packages/types/src/reading-history.ts).

**Per-work counting (v3.10).** Linked editions count as one work: `readNumber` and `completedReads` are counted per work, so finishing the audiobook after the ebook is a reread; the summary's `books` counts distinct works and `mostReread` groups by work. The rating owner stays per book.

## `GET /api/v1/reading-history`

MCP tool: `get_reading_history(page?, pageSize?, year?, quarter?, libraryId?, outcomes?, search?, bookId?, sort?)`.

| Query       | Type                                    | Notes                                                                                                     |
| ----------- | --------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `year`      | integer 1000–9999                       | Optional.                                                                                                 |
| `quarter`   | integer 1–4                             | Needs `year`, otherwise 400 `A quarter needs a year`; the MCP refuses it before sending.                  |
| `libraryId` | integer ≥1                              | One library (v3.14+), even one hidden from Stats. One you cannot see gives an empty answer, not an error. |
| `outcomes`  | `completed` \| `skimmed` \| `abandoned` | Comma-separated. **Default: completed only.**                                                             |
| `search`    | string, ≤200                            | Title or author fragment (case-insensitive).                                                              |
| `bookId`    | integer ≥1                              | One book's reads.                                                                                         |
| `sort`      | `newest` \| `oldest`                    | By finish date; default `newest`.                                                                         |
| `offset`    | integer ≥0                              | Default 0.                                                                                                |
| `limit`     | integer 1–200                           | Default 100.                                                                                              |

**Paging is offset/limit.** The MCP keeps its 1-based `page` and `pageSize` (default 25, maximum 100) and sends `offset = (page - 1) * pageSize`, `limit = pageSize`. The response `{ items, offset, limit, total, months }` is translated back to `page = offset / limit + 1` and `pageSize = limit`; the MCP adds `hasMore`.

`months` (`{ month: "YYYY-MM" | "undated", reads, completed, rereads, pages, seconds }[]`) is sent **only with the first page** (`offset` 0) and is `null` otherwise. It counts every read that matches the filters, not only the current page.

Each item (`ReadingHistoryItem`) is returned with `id` renamed to **`attemptId`** and `coverVersion` dropped:

| Field                                           | Notes                                                                                                        |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `attemptId`                                     | The reading attempt; use it with `get_reading_history_marks`.                                                |
| `bookId`                                        | Null once the book was deleted; `title`/`authors` keep the snapshot.                                         |
| `title`, `authors`, `seriesName`, `seriesIndex` | `seriesIndex` is a string label.                                                                             |
| `format`, `pageCount`                           | Nullable.                                                                                                    |
| `startedOn`, `endedOn`                          | `YYYY-MM-DD` or null.                                                                                        |
| `outcome`                                       | `completed`, `skimmed` or `abandoned`; validated as an open string.                                          |
| `readNumber`, `completedReads`                  | Which finish of the work this was (null unless completed), and how many.                                     |
| `progressPercent`                               | 0–100, for skimmed and abandoned reads.                                                                      |
| `sessions`, `seconds`, `sources`                | Session count, reading seconds, and apps/devices (`web`, `koreader`, …).                                     |
| `rating`                                        | 0.5–5 in half stars, from `ratingExact` when set; the latest completed read falls back to the book's rating. |
| `highlightCount`, `journalCount`, `removedAt`   | Marks made during the read; when the book was removed.                                                       |

```json
{
  "total": 60,
  "page": 1,
  "pageSize": 25,
  "hasMore": true,
  "months": [
    {
      "month": "2026-03",
      "reads": 1,
      "completed": 1,
      "rereads": 0,
      "pages": 300,
      "seconds": 36000
    }
  ],
  "reads": [
    {
      "attemptId": 9001,
      "bookId": 101,
      "title": "Example Title",
      "authors": ["Example Author"],
      "seriesName": null,
      "seriesIndex": null,
      "format": "epub",
      "pageCount": 300,
      "startedOn": "2026-03-01",
      "endedOn": "2026-03-20",
      "outcome": "completed",
      "readNumber": 1,
      "completedReads": 1,
      "progressPercent": null,
      "sessions": 12,
      "seconds": 36000,
      "sources": ["web", "koreader"],
      "rating": 4,
      "highlightCount": 3,
      "journalCount": 0,
      "removedAt": null
    }
  ]
}
```

## `GET /api/v1/reading-history/summary`

MCP tool: `get_reading_history_summary(year?, quarter?, libraryId?)`. Without `year` and `quarter` it covers all time; `quarter` needs `year`. BookOrbit caches the answer for 60 seconds per user. The MCP validates `year`, `quarter`, `reads`, `books`, `rereads` and `outcomes` and passes the rest through:

`years` (`{ year, reads }[]`, newest first), `undatedReads`, `reads`, `books` (distinct works), `rereads`, `pages`, `seconds` (every session in the period, finished or not), `daysRead`, `averageRating`, `ratedReads`, `notCounted` (skimmed plus abandoned; never in the totals), `outcomes` (`{ completed, skimmed, abandoned }`), `months` (`{ month: 1-12, reads, rereads, seconds }[]` for the whole year, `[]` for all time), `records` (`longestBook`, `mostReread`, `longestRead`, `fastest`, each `{ item: { id, bookId, title, coverVersion, removedAt }, value } | null`), `formats`, `sources` and `goal` (`{ target, reached, metOn } | null`; always null with `libraryId`, because the goal counts every library).

## `GET /api/v1/reading-history/{attemptId}/marks`

MCP tool: `get_reading_history_marks(attemptId)`. A bounded preview: at most 3 highlights (`{ id, text, note, color, chapterTitle, createdAt }`) and 2 journal entries (`{ id, body, chapterTitle, createdAt }`) made between the read's start and finish; `highlightCount` and `journalCount` are the totals. A read whose book was deleted, or that has no `endedOn`, returns zeros and empty arrays. Another user's attempt is 404 `Read not found`; the MCP hint points to `get_reading_history`.

`PATCH /reading-history/{attemptId}/rating` is a write and is not used.
