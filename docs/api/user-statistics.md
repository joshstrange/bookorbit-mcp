# Reading statistics

Numbers about the **signed-in user's** own reading, as opposed to the library-wide ones in
[statistics.md](statistics.md). BookOrbit v3.13 replaced the old charts with one route per card of its
My Reading page. Of the v3.12 routes that the MCP used, only `summary` and `session-timeline` remain.

Every route is a read-only `GET` under `/api/v1/user-statistics`. The `activity-*` routes need App
Attest, so the MCP never calls them ([reading activity](reading-activity.md)). Answers are cached
server-side for about 5 minutes.

## Shared parameters

| Param        | Type                       | Notes                                                                                                                       |
| ------------ | -------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `libraryIds` | integer[], repeated        | Every route. Without it, every library except those the user hides from Statistics.                                         |
| `period`     | `YYYY` or `last-12-months` | Most cards. Default the current year. The answer's `period` gives its days, the period before it, and the user's time zone. |

A year is compared with the **whole** year before, also while it is still running; `last-12-months` is
compared with the 365 days before it. `session-timeline` works in UTC; everything else uses the
user's time zone.

A parameter that a route does not declare is a 400. The MCP refuses it first and names the inputs
that `kind` takes.

MCP tool: `get_reading_statistic(kind, libraryIds?, period?, day?, stage?, medium?, year?, week?)`,
which returns `{ kind, data }`. Times are in seconds.

| `kind`             | Route                  | Extra inputs                           | `data`                                                                                                                                                           |
| ------------------ | ---------------------- | -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `reading-year`     | `reading-year`         | `period`                               | `totalSeconds`, `previousTotalSeconds`, `finishedCount`, `goalBooks`, `goalReachedOn`, streaks (always up to today), `daysRead`, `daysElapsed`, `availableYears` |
| `reading-calendar` | `reading-calendar`     | `period`                               | `days` with reading: `readingSeconds`, `listeningSeconds`, `sessionsCount`; and the totals below                                                                 |
| `reading-day`      | `reading-day/{day}`    | `day` (required, `YYYY-MM-DD`)         | The day's totals and its `sessions`, oldest first                                                                                                                |
| `reading-rhythm`   | `reading-rhythm`       | `period`                               | `cells` by `dayOfWeek` (0 is Sunday) and `hour`, with reading only                                                                                               |
| `nightstand`       | `nightstand`           | none                                   | `total`, and the 25 most recently read `books` in progress: `percentage`, `lastReadAt`, `timeLeftSeconds`, `stalled` (unread for over 14 days)                   |
| `finished-books`   | `finished-books`       | `period`                               | `goalBooks`, the period's `books`, newest first, and `months`: finished books per month, all time                                                                |
| `genre-hours`      | `genre-hours`          | `period`                               | Top 6 `genres`, each with its top 5 `authors` and their top 8 `books`. A book counts under one genre.                                                            |
| `where-you-stop`   | `where-you-stop`       | `period`                               | `current` and `previous` funnels (`started`, `reached25`, `reached50`, `reached75`, `finished`) for all, reading and listening                                   |
| `stopped-books`    | `where-you-stop/books` | `stage` (required), `period`, `medium` | `total` and at most 50 `books` that stopped `before-25`, `25-to-50`, `50-to-75` or `after-75`. `medium` is `all` (default), `reading` or `listening`.            |
| `session-length`   | `session-length`       | `period`                               | `typicalSeconds` (half of the reading time was in sessions this long or shorter), `buckets` and `weeks`                                                          |
| `session-timeline` | `session-timeline`     | `year`, `week`                         | One ISO week's sessions; see below                                                                                                                               |

The MCP changes three things to keep answers small:

- **`reading-calendar`:** BookOrbit also sends `parts`, one entry per day, device, medium and format.
  The MCP totals them into `secondsByDevice`, `secondsByMedium` and `secondsByFormat`.
- **`finished-books`:** BookOrbit sends up to 1,000 books. The MCP returns the latest 100 and sets
  `truncated`; `get_reading_history` pages through all of them.
- **Covers:** `hasCover` and `coverVersion` are dropped.

### `GET /api/v1/user-statistics/summary`

**Purpose:** Top-line counts of the user's tracked/started/in-progress/completed books plus mean
progress — the headline numbers for a reading-stats page.
**Auth:** Bearer JWT required.
**Query params:** `libraryIds` only.
**Returns:** `application/json` — a single `UserStatisticsSummary` object.

| Field                 | Type   | Description                                                          |
| --------------------- | ------ | -------------------------------------------------------------------- |
| `trackedBooks`        | number | Books the user has any reading state for                             |
| `startedBooks`        | number | Books with at least one recorded reading session                     |
| `inProgressBooks`     | number | Started but not completed                                            |
| `completedBooks`      | number | Books marked/detected as finished                                    |
| `meanProgressPercent` | number | Mean progress across tracked books, `0`–`100`, rounded to 2 decimals |

**Example:**

```json
{
  "trackedBooks": 120,
  "startedBooks": 85,
  "inProgressBooks": 30,
  "completedBooks": 55,
  "meanProgressPercent": 62.5
}
```

### `GET /api/v1/user-statistics/session-timeline`

**Purpose:** Every individual reading session for one ISO week, as a timeline (start/end/duration
per session) — the data behind a week-view calendar of reading sessions.
**Auth:** Bearer JWT required.
**Query params:** `libraryIds`, plus:

| Param  | Type                   | Description                                                                                   |
| ------ | ---------------------- | --------------------------------------------------------------------------------------------- |
| `year` | integer, `1970`–`2100` | ISO week-year. Default: the current ISO week-year.                                            |
| `week` | integer, `1`–`53`      | ISO week number. Default: the current ISO week; clamped to the number of ISO weeks in `year`. |

**Returns:** `application/json` — a single `UserReadingSessionTimeline` object wrapping the week's
sessions (capped at 3000).

| Field                     | Type           | Description                                       |
| ------------------------- | -------------- | ------------------------------------------------- |
| `year`                    | number         | Resolved ISO week-year                            |
| `week`                    | number         | Resolved ISO week number                          |
| `weekStart`               | string         | Monday of the week, `YYYY-MM-DD` (UTC)            |
| `weekEnd`                 | string         | Sunday of the week, `YYYY-MM-DD` (UTC)            |
| `items`                   | array          | Sessions in the week (see below)                  |
| `items[].sessionId`       | number         | Reading-session id                                |
| `items[].bookId`          | number         | Book id                                           |
| `items[].bookTitle`       | string \| null | Book title                                        |
| `items[].bookFormat`      | string \| null | File format, e.g. `"epub"`                        |
| `items[].bookSource`      | string         | Source bucket: `bookorbit`, `koreader`, or `kobo` |
| `items[].startedAt`       | string         | Session start, ISO 8601                           |
| `items[].endedAt`         | string         | Session end, ISO 8601                             |
| `items[].durationSeconds` | number         | Session length in seconds                         |

**Example:**

```json
{
  "year": 2024,
  "week": 1,
  "weekStart": "2024-01-01",
  "weekEnd": "2024-01-07",
  "items": [
    {
      "sessionId": 456,
      "bookId": 123,
      "bookTitle": "Book Title",
      "bookFormat": "epub",
      "bookSource": "bookorbit",
      "startedAt": "2024-01-01T21:00:00Z",
      "endedAt": "2024-01-01T21:45:00Z",
      "durationSeconds": 2700
    }
  ]
}
```

> The controller also exposes `PATCH /api/v1/user-statistics/session-timeline/:sessionId` to
> drag a session to a new time. It is a write operation and therefore out of scope for this
> read-only reference.

Verified against the v3.13.0 [controller](https://github.com/bookorbit/bookorbit/blob/v3.13.0/server/src/modules/user-statistics/user-statistics.controller.ts),
[card types](https://github.com/bookorbit/bookorbit/blob/v3.13.0/packages/types/src/my-reading-statistics.ts) and
[period DTO](https://github.com/bookorbit/bookorbit/blob/v3.13.0/server/src/modules/user-statistics/dto/reading-stats-query.dto.ts).
