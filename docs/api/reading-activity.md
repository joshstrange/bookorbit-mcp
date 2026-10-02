# Reading activity

MCP tool: `get_reading_activity(kind, year?, day?, libraryIds?, format?, media?)`. The MCP response is `{ kind, data }`; `data` contains live server JSON with timezone, source/media buckets, nulls, and units preserved. These are separate from legacy `get_reading_statistic` charts.

All routes below are under `/api/v1/user-statistics`. `libraryIds` is a repeatable query parameter for every kind. The additional parameters are **kind-specific**:

| Kind               | HTTP GET path                        | Additional parameters                                                        |
| ------------------ | ------------------------------------ | ---------------------------------------------------------------------------- |
| `overview`         | `/activity-overview`                 | None.                                                                        |
| `calendar`         | `/activity-calendar/{year}`          | Required `year` in the path; MCP integer 1–9999.                             |
| `day`              | `/activity-days/{day}`               | Required `day` (`YYYY-MM-DD`) in the path.                                   |
| `session-patterns` | `/activity-details/session-patterns` | None.                                                                        |
| `completion-speed` | `/activity-details/completion-speed` | Optional `format` (up to 32 characters).                                     |
| `genre-time`       | `/activity-details/genre-time`       | None.                                                                        |
| `pace`             | `/activity-details/pace`             | Optional `format` (up to 32 characters), `media` (`reading` or `listening`). |

The v3.2.0 DTOs do **not** accept a `days` window. Each endpoint selects its own window; returned `windowDays` describes it. Calendar and day use their explicit path values. Do not apply legacy chart `days` options to these routes.

Selected response contracts:

- **Overview:** `generatedAt`, `timezone`, `libraryIds`, `achievementsEnabled`, snapshot, daily activity, calendar, goal, rhythm, completion, sources, and pace summaries.
- **Calendar:** `year`, `availableYears`, and day points with `day`, `sessionsCount`, source buckets, and total/reading/listening seconds.
- **Day:** `day`, `timezone`, totals, and sessions carrying book/file IDs, format, source/media bucket, start/end timestamps, `durationOnDaySeconds`, and nullable `progressDelta`.
- **Session patterns:** generation/timezone/window metadata, sample count, typical/median duration in seconds, sessions per active week, duration buckets, and week aggregates.
- **Completion speed:** selected/available formats, sample count, median/75th/90th percentile completion days, and completion-count buckets.
- **Genre time:** total seconds and genre → author → book time aggregates.
- **Pace:** selected format/media, available formats, sample count, and duration bands with median progress delta and sample count.

Duration fields ending in `Seconds` are seconds; completion-speed values ending in `Days` are days. Preserve progress-delta values as returned rather than rescaling them. Nullable medians reflect insufficient data. Use returned timezone when interpreting activity dates and session boundaries.

Verified against [activity response types](https://raw.githubusercontent.com/bookorbit/bookorbit/v3.2.0/packages/types/src/activity.ts), [controller](https://raw.githubusercontent.com/bookorbit/bookorbit/v3.2.0/server/src/modules/user-statistics/user-statistics.controller.ts), [shared filter DTO](https://raw.githubusercontent.com/bookorbit/bookorbit/v3.2.0/server/src/modules/user-statistics/dto/user-statistics-filter-query.dto.ts), [completion-speed DTO](https://raw.githubusercontent.com/bookorbit/bookorbit/v3.2.0/server/src/modules/user-statistics/dto/activity-completion-speed-query.dto.ts), and [pace DTO](https://raw.githubusercontent.com/bookorbit/bookorbit/v3.2.0/server/src/modules/user-statistics/dto/activity-pace-query.dto.ts).
