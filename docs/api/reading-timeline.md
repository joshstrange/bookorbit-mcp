# Reading timeline

Everything the signed-in user read or listened to, day by day in the account's time zone. Feature flag `reading-timeline` (BookOrbit v3.14+). The controller has no permission or App Attest guard, so sessions and API keys (including read keys) can call it. Results are live and uncached.

Verified against the v3.14.0 [controller](https://github.com/bookorbit/bookorbit/blob/v3.14.0/server/src/modules/reading-timeline/reading-timeline.controller.ts), [query DTO](https://github.com/bookorbit/bookorbit/blob/v3.14.0/server/src/modules/reading-timeline/dto/reading-timeline-query.dto.ts), [service](https://github.com/bookorbit/bookorbit/blob/v3.14.0/server/src/modules/reading-timeline/reading-timeline.service.ts) and [shared types](https://github.com/bookorbit/bookorbit/blob/v3.14.0/packages/types/src/reading-timeline.ts). Source only; examples are synthetic.

MCP tool: `get_reading_timeline(day? | cursor?, limit?, order?, libraryId?, search?, bookId?, medium?, device?)`. `day` picks the one-day route and cannot be combined with `cursor` or `limit`.

## `GET /api/v1/reading-timeline/days`

| Query       | Type                                                                        | Notes                                                                                      |
| ----------- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `cursor`    | `YYYY-MM-DD`                                                                | A day, **not included**: older days follow with `newest`, later days with `oldest`.        |
| `limit`     | integer 1–31                                                                | Upstream default 14; the MCP always sends it, default 7.                                   |
| `order`     | `newest` \| `oldest`                                                        | Default `newest`. Also orders the sittings within a day.                                   |
| `libraryId` | integer ≥1                                                                  | One library, even one hidden from Stats. One the account cannot see gives an empty answer. |
| `search`    | string, ≤200                                                                | Title or author text.                                                                      |
| `bookId`    | integer ≥1                                                                  | One title, with its linked editions.                                                       |
| `medium`    | `reading` \| `listening`                                                    | With `medium` or `device`, days carry only sessions: no milestones, highlights or journal. |
| `device`    | `web`, `ios`, `watchos`, `android`, `koreader`, `manual`, `kobo`, `unknown` | Where the session was recorded.                                                            |

Returns `{ timezone, days, books, nextCursor }`. Days with nothing are left out, so a page can span months, and a page can hold fewer days than `limit` while `nextCursor` is set; only a null `nextCursor` is the end. `books` names each book once.

## `GET /api/v1/reading-timeline/days/{day}`

The same filters without `cursor` and `limit`. Returns `{ timezone, day, books }`, with every sitting of the day; `day` is null when nothing was recorded. The MCP returns it as `days` with one entry or none, and `nextCursor: null`.

## A day

- `seconds` is `readingSeconds` + `listeningSeconds` + `removedSeconds` (time on books since deleted; 0 with any filter except `libraryId`).
- `sittings`: sessions of one book and one medium less than ten minutes apart, at least a minute long. A session across midnight is split, and `crossesMidnight` marks it. `titleDay` totals a title with several sittings that day.
- `more`: on the paged route, a day with more than 12 sittings sends 10 and counts the rest here.
- `brief`: sittings under a minute.
- `milestones`: reads `started`, `completed`, `skimmed` or `abandoned`. One sits on the sitting it belongs to, or on the day when its book has none, as after an import. `earlierReads` above zero is a reread.
- `highlights` and `journal`: highlights sit on the nearest sitting; the day's own list is for books without one. BookOrbit cuts highlight text to 500 characters and notes to 300, and sends at most 20 per sitting or book, with `highlightCount` as the total.
- `achievements`: only without filters.

## MCP shaping

| List                                                                          | Paged | One day |
| ----------------------------------------------------------------------------- | ----- | ------- |
| Sittings, milestones, highlighted books, journal entries, achievements (each) | 12    | 100     |
| Highlights per sitting or book                                                | 3     | 20      |

- A cut list has its full size beside it: `milestoneCount`, `highlightedBookCount`, `journalCount`, `achievementCount`. Cut sittings are added to `moreSittings` (`{ sittings, seconds }`, from `more`).
- `sessions` becomes `sessionCount`; `get_reading_sessions` lists them.
- `brief` becomes `{ seconds, sittings, books, milestones }`.
- Percentages are rounded to one decimal, journal text is cut at 500 characters, and each entry carries its book's `title`.
- `books` keeps only the books the answer still names, without cover fields.

## Not used

`GET /reading-timeline/calendar` returns every day and month of all time in one unpaged answer; `get_reading_statistic` `reading-calendar` covers a year. `PATCH /books/{bookId}/sessions/{sessionId}` and `POST /books/{bookId}/sessions/move` and `/delete` are writes outside the MCP's scope.
