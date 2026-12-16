# Reading activity (unavailable)

The MCP no longer has a reading-activity tool. `get_reading_activity` was removed when the client moved past BookOrbit v3.2.0.

Since BookOrbit v3.7, all seven `GET /api/v1/user-statistics/activity-*` routes carry `@RequireAppAttest()`:

- `activity-overview`
- `activity-calendar/{year}`
- `activity-days/{day}`
- `activity-details/session-patterns`
- `activity-details/completion-speed`
- `activity-details/genre-time`
- `activity-details/pace`

These routes accept only requests signed by an attested iOS or Android app key. Anything else gets a 403: API keys get `API_KEY_ROUTE_FORBIDDEN`, and sessions without the attestation headers get `APP_ATTEST_REQUIRED`. There is no server setting to turn the guard off, and there is no unguarded equivalent.

The other `/user-statistics/*` routes (`summary` and those behind `get_reading_statistic`) are not guarded. Since v3.13, `get_reading_statistic` covers much of the same ground: `reading-year`, `reading-calendar`, `reading-day`, `session-length` and `genre-hours`.

For finished reads, per-read sessions and time, rereads, and yearly or quarterly totals, use the unguarded [reading history](reading-history.md) tools: `get_reading_history`, `get_reading_history_summary` and `get_reading_history_marks`. They do not cover the day-level calendar, session patterns or pace charts.

Verified against the v3.10.0 [controller](https://github.com/bookorbit/bookorbit/blob/v3.10.0/server/src/modules/user-statistics/user-statistics.controller.ts) and [App Attest guard](https://github.com/bookorbit/bookorbit/blob/v3.10.0/server/src/modules/app-attest/app-attest.guard.ts).
