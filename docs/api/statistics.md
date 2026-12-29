# Library statistics

Numbers about the **whole library** (every book the caller can see), not the signed-in user's
reading; for that, see [user-statistics.md](user-statistics.md). BookOrbit v3.13 replaced the old
charts with one route per card of its Library Stats page. The routes of v3.12 and earlier
(`summary`, `format-distribution`, `top-authors` and the rest) are gone, apart from
`genre-distribution` and `metadata-score-distribution`.

Every route is a read-only `GET` under `/api/v1/statistics`, with no permission or App Attest guard.

**Freshness:** `library-*` answers are fresh for 5 minutes, or until a book changes. After that
BookOrbit still serves the old answer once, up to 24 hours old, while it loads a new one; ask again a
few seconds later for fresh numbers. The two older routes are cached for 5 minutes.

## Shared rules

- **Filter:** `libraryIds`, repeated (`?libraryIds=1&libraryIds=2`). Without it, every library except
  those the user hides from Statistics; an explicit id still counts a hidden one. Any other parameter
  is a 400.
- **Scope:** every card answers with `libraryIds`, the libraries it counted.
- **Counting:** every linked edition counts. Blank text counts as missing. Page counts and listening
  times count only above zero. Months and years are in the user's time zone.

## `GET /api/v1/statistics/library-overview`

MCP tool: `get_library_stats()`. Returns `books`, `addedThisYear`, `storageBytes`, `authors`,
`series`, `publishers`, `medianScore` (0–100, or null) and `lowScoreCount` (books scoring under 50).
The old `summary` also counted genres and languages and gave the range of publication years; use
`library-genres`, `library-languages` and `library-published`.

## Cards

MCP tool: `get_library_statistic(kind, libraryIds?, granularity?)`, which returns `{ kind, data }`.
`kind` is the route segment.

| `kind`               | `data`                                                                                                                                                                                                                                                                       |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `library-health`     | `totalBooks`, `medianScore`, `unscoredCount`, five `grades`, `freshness` (`never`, `recent` within 6 months, `stale`), `missing` per detail (cover, authors, description, genres, publisher, year, language, isbn, pages), the same per library (at most 50), `filesMissing` |
| `library-formats`    | `formats` (`format`, `books`, `bytes`), `libraries` (at most 50) and `links` (books per library and format). A book in two formats counts in both.                                                                                                                           |
| `library-storage`    | `totalBytes`, `formats` (each with its 7 biggest books and `restBytes`), `otherBytes`, and the 50 `biggest` books                                                                                                                                                            |
| `library-genres`     | Top 12 `genres`, `genreTotal`, `noGenreCount`, and `links`: books shared by two of the top 10                                                                                                                                                                                |
| `library-series`     | `total`, `withGaps`, and the top 50 `series` with `books` and `missingCount`                                                                                                                                                                                                 |
| `library-published`  | `years` (`year`, `books`) with books only, and `unknownCount`                                                                                                                                                                                                                |
| `library-length`     | `pages` and `listening` (seconds) curves: `count`, `step`, `bins`, `median`, `p25`, `p75`; the last bin is open-ended. Also `pagesUnknown`.                                                                                                                                  |
| `library-languages`  | Top 20 `languages` by folded key (`en-US` and `English` are both `en`; an unknown spelling is `raw:<spelling>`), `languageTotal`, `noLanguageCount`, `spellingCount`                                                                                                         |
| `library-narrators`  | `audiobookCount`, `totalSeconds`, `longest`, the top 10 `narrators` by time, `narratorTotal`, `noNarratorCount`                                                                                                                                                              |
| `library-read`       | The **signed-in user's** `counts` (`finished`, `reading`, `paused`, `notStarted`, `total`), and the same per library (at most 50)                                                                                                                                            |
| `library-authors`    | Top 25 `authors`, `authorTotal`, `singleBookAuthors`                                                                                                                                                                                                                         |
| `library-publishers` | Top 10 `publishers`, `publisherTotal`, `noPublisherCount`                                                                                                                                                                                                                    |
| `library-growth`     | `formats` (the top 3 primary formats), `before` (books added before the listed months), and books added per month                                                                                                                                                            |

The MCP changes three things to keep answers small:

- **`library-series`:** BookOrbit sends the first 24 positions of each series as a `ladder`. The MCP
  returns only its `missing` numbers; `missingTruncated` is true when the series goes on past them.
  `missingCount` is the full count. When numbering restarts (comic volumes), BookOrbit counts no gaps
  and its ladder does not name the volume, so the MCP returns `missingUnknown: true` instead of
  `missing` and `missingCount`; `list_series` gives `chapterGapPositions`.
- **`library-growth`:** BookOrbit sends every month, up to 1,200. The MCP leaves out months with no
  books. `granularity: "yearly"` sums them into `years` instead of `months`; this is the MCP's own
  option and is not sent. `byFormat` follows the order of `formats`, then every other format.
- **Covers:** `hasCover` and `coverVersion` are dropped.
- **Decimal volumes (v3.14):** a book numbered between two whole numbers, such as 3.1, sits in place in the
  upstream ladder with `index: null` and a `seriesIndex` string. Only missing numbers are listed, and those are
  always whole, so the output does not change.

### `GET /api/v1/statistics/genre-distribution`

**Purpose:** Count of books per genre — a bar chart. Capped at the top 25 genres.
**Auth:** Bearer JWT required.
**Query params:** `libraryIds`.
**Returns:** `application/json` — `StatisticsResult<GenreDistributionItem>`.

| Field           | Type   | Description                   |
| --------------- | ------ | ----------------------------- |
| `items[].genre` | string | Genre name.                   |
| `items[].count` | number | Books tagged with that genre. |
| `unknownCount`  | number | Books with no genre.          |

**Example:**

```json
{
  "items": [
    { "genre": "Genre", "count": 300 },
    { "genre": "Genre", "count": 250 }
  ],
  "unknownCount": 40
}
```

Since v3.13 this is the top 25 genres.

### `GET /api/v1/statistics/metadata-score-distribution`

**Purpose:** Histogram of per-book metadata-quality scores (0–100) across ten bins, plus
percentile markers.
**Auth:** Bearer JWT required.
**Query params:** `libraryIds`.
**Returns:** `application/json` — a `MetadataScoreDistribution` object (no `items` envelope). Ten
bins are always returned, covering `0–9`, `10–19`, … `90–100`.

| Field             | Type           | Description                           |
| ----------------- | -------------- | ------------------------------------- |
| `bins[].minScore` | number         | Bin lower bound (`0`, `10`, … `90`).  |
| `bins[].maxScore` | number         | Bin upper bound (`9`, `19`, … `100`). |
| `bins[].count`    | number         | Books whose score falls in the bin.   |
| `unknownCount`    | number         | Books with no computed score.         |
| `totalCount`      | number         | Books with a score.                   |
| `percentile25`    | number \| null | 25th-percentile score.                |
| `percentile50`    | number \| null | Median score.                         |
| `percentile75`    | number \| null | 75th-percentile score.                |
| `percentile90`    | number \| null | 90th-percentile score.                |

**Example:**

```json
{
  "bins": [
    { "minScore": 0, "maxScore": 9, "count": 5 },
    { "minScore": 90, "maxScore": 100, "count": 400 }
  ],
  "unknownCount": 20,
  "totalCount": 1180,
  "percentile25": 55,
  "percentile50": 72,
  "percentile75": 88,
  "percentile90": 95
}
```

## Books behind a number

`POST /api/v1/statistics/books/query?lens=<lens>` lists the books behind one number, such as
`missing:isbn` or `year:1999`, in the usual `BookQuery` page. The MCP does not use it.

Verified against the v3.14.0 [controller](https://github.com/bookorbit/bookorbit/blob/v3.14.0/server/src/modules/statistics/statistics.controller.ts),
[card types](https://github.com/bookorbit/bookorbit/blob/v3.14.0/packages/types/src/library-statistics.ts) and
[filter DTO](https://github.com/bookorbit/bookorbit/blob/v3.14.0/server/src/modules/statistics/dto/statistics-filter-query.dto.ts).
