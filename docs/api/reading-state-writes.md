# Reading-state writes

Verified against BookOrbit v3.10.0 source: the [book controller](https://github.com/bookorbit/bookorbit/blob/v3.10.0/server/src/modules/book/book.controller.ts), the [bulk selection DTO](https://github.com/bookorbit/bookorbit/blob/v3.10.0/server/src/common/dto/bulk-selection.dto.ts), the [bulk status DTO](https://github.com/bookorbit/bookorbit/blob/v3.10.0/server/src/modules/book/dto/bulk-set-status.dto.ts), the [user book status service](https://github.com/bookorbit/bookorbit/blob/v3.10.0/server/src/modules/user-book-status/user-book-status.service.ts) and the [reading attempt service](https://github.com/bookorbit/bookorbit/blob/v3.10.0/server/src/modules/user-book-status/reading-attempt.service.ts). No live server was used. All examples are synthetic.

These are personal writes: they change the signed-in user's own read status and rating. They need a password login or an API key with **write** access; a read key gets 403 `API_KEY_READ_ONLY`, and the tool error carries a hint to create a write key. None of them is ever retried by the MCP (see the retry allowlist in [README](README.md)).

## Book selection

The bulk routes accept either `bookIds` or a `query` selection (`{ libraryId?, filter?, q?, sort?, collapseLinked? }`) that selects every matching book. Sending both, or neither, is a 400. The MCP sends **only `bookIds`**, so a write acts on exactly the IDs given; it never sends `query`, and so does not expose `collapseLinked` (new in v3.10, it applies only to a `query` selection).

Upstream has no maximum. The MCP accepts 1–50 IDs per call and drops duplicates before sending, because duplicate IDs make BookOrbit race (status) or fail with a 500 (rating). Before writing, BookOrbit checks every ID: an unknown ID is 404 `One or more books were not found`, and a book in a library the user cannot see is 403 `No access to this library`. Both refuse the whole request. Content filters are not applied to explicit IDs.

## `POST /api/v1/books/bulk-set-status`

`set_read_status(bookIds, status, startedAt?, finishedAt?)`.

- **Permission:** none. A demo-restricted account gets 403 `Demo-restricted account cannot perform bulk edits`.
- **Body:** `{ bookIds, status, startedAt?, finishedAt? }`. `status` is one of `unread`, `want_to_read`, `reading`, `on_hold`, `rereading`, `read`, `skimmed` or `abandoned`. A date is `null` (clear) or a string matching `YYYY-MM-DD` or `YYYY-MM-DDT…`; other strings are parsed with `new Date()` and converted in the user's `settings.timezone` (default UTC). The MCP accepts only valid `YYYY-MM-DD` calendar dates or `null`, and omits a date that was not given.
- **Response:** `204 No Content`. It does not say which books changed or what status each ended with. The MCP returns `{ httpStatus, status, bookIds, startedAt, finishedAt, note }`, where `bookIds` are the de-duplicated IDs sent; read the result back with `get_book` (`readStatus`) or `get_reading_attempts`.

### Side effects

Each book goes through the reading-attempt service in its own transaction; "today" is today in the user's timezone.

| Requested status                 | No active attempt                                                                                                                                                                                                            | Active attempt                                                |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| `reading` / `on_hold`            | creates an active attempt (`startedOn = startedAt ?? today`)                                                                                                                                                                 | kept; `startedOn` changes only if `startedAt` was sent        |
| `rereading`                      | if there is no completed read, first creates a synthetic completed one (no dates); then an active attempt                                                                                                                    | kept                                                          |
| `read` / `skimmed` / `abandoned` | if the latest outcome differs, creates a closed attempt with that outcome (`endedOn = finishedAt ?? today`); if it already matches and dates were sent, **rewrites the latest attempt's dates** (no second read is recorded) | **closed** with that outcome, `endedOn = finishedAt ?? today` |
| `unread` / `want_to_read`        | no attempt change                                                                                                                                                                                                            | **closed as `abandoned`**, `endedOn = today`                  |

Completed attempts are never deleted, so `unread` does not erase reading history. No reading **sessions** are created or closed. The stored status can differ from the requested one: `reading` on a book already read becomes `rereading`. Kobo two-way sync runs afterwards; its failure is logged upstream and does not fail the request.

### Date rules

The MCP refuses these before sending, because BookOrbit would refuse every book the same way:

- `startedAt` after `finishedAt`;
- `finishedAt` with `reading`, `rereading` or `on_hold` (`READING_DATES_STATUS_CONFLICT`);
- any date with `unread` or `want_to_read` (`READING_DATES_STATUS_CONFLICT`).

A date after today in the user's timezone is a 400 `READING_DATE_STARTED_IN_FUTURE` / `READING_DATE_FINISHED_IN_FUTURE`, checked upstream before any write (the MCP does not know the user's timezone). `READING_DATES_INVALID_ORDER` can still occur when a sent `finishedAt` falls before an existing attempt's `startedOn`.

### Not atomic

Books are processed in sequential batches of 50, each batch with `Promise.allSettled` and one transaction per book. The first failure is thrown after the rest of its batch, and every earlier batch, has committed. So an error from this route does **not** mean nothing changed. The MCP adds a line to the tool error:

- after 401, 403, 404, 429, `READING_DATE_*_IN_FUTURE` or `READING_DATES_STATUS_CONFLICT`: BookOrbit refused before writing, so no book should have changed;
- after any other error, a 5xx, a timeout or a lost connection: some books may already have changed; check them with `get_book` or `get_reading_attempts` instead of retrying blindly. A lost connection names its cause code (such as `ECONNRESET`).

A network failure while signing in, before the write is sent, or a write whose connection never opened (refused, a host name that did not resolve, a refused TLS certificate), says instead that it was not sent, so nothing changed (this applies to `set_rating` too). A sign-in that may have reached BookOrbit before failing (a reset or a timeout) says the write was not sent and that signing in may have renewed the session.

Replaying the same body converges (a second `read` finds the read already completed), so the tool is annotated idempotent; a replay across midnight can still stamp a different implied "today". It is never retried automatically.

```json
// request
{ "bookIds": [101, 102], "status": "read", "finishedAt": "2026-11-20" }
// 204, empty body
// error
{
  "statusCode": 400,
  "message": "endedOn must be on or after startedOn",
  "path": "/api/v1/books/bulk-set-status",
  "errorCode": "READING_DATES_INVALID_ORDER"
}
```

A single-book `PATCH /api/v1/books/{id}/status` also exists and returns the resulting status. The MCP uses the bulk route for one code path and the same refusals.

## `POST /api/v1/books/bulk-set-rating`

`set_rating(bookIds, rating)`. Sources: the [bulk rating DTO](https://github.com/bookorbit/bookorbit/blob/v3.10.0/server/src/modules/book/dto/bulk-set-rating.dto.ts) and `bulkSetRating` in the [book service](https://github.com/bookorbit/bookorbit/blob/v3.10.0/server/src/modules/book/book.service.ts).

- **Permission:** `library_edit_metadata`, although the rating is personal. Without it: 403 `Missing permission: library_edit_metadata`, and the tool error's hint says so. An API key must be a write key **granted** that permission. A demo-restricted account gets 403 `Demo-restricted account cannot perform bulk edits`.
- **Body:** `{ bookIds, rating }`. `rating` is an integer 1–5 (whole stars; `3.5` is a 400) or `null` to clear. The controller passes `dto.rating ?? null`, so **omitting `rating` also clears it**; the MCP makes `rating` required and always sends it, `null` included.
- **What is stored:** one transaction upserts the user's row in `user_book_ratings` and sets `rating` on the user's latest completed reading attempt of each book. No shared book metadata and no other user's rating changes.
- **Locked ratings:** books whose book-level metadata lock on `rating` is set (by an editor) are skipped silently. The response does not report them, so the MCP cannot either; read the books back with `get_book`.
- **Response:** `204 No Content`. The MCP returns `{ httpStatus, rating, bookIds, note }`.
- **Duplicates:** the access check de-duplicates IDs but the insert does not, so a repeated ID makes Postgres refuse the upsert with a 500. The MCP de-duplicates before sending.

### Errors

| Status | errorCode           | When                                                                |
| ------ | ------------------- | ------------------------------------------------------------------- |
| 400    | none                | validation: `rating` outside 1–5 or not an integer                  |
| 403    | none                | missing `library_edit_metadata`, demo-restricted, or library access |
| 403    | `API_KEY_READ_ONLY` | read-only API key                                                   |
| 404    | none                | unknown book ID (`One or more books were not found`)                |
| 500    | none                | duplicate IDs (prevented by the MCP)                                |

The write is atomic, so after a refusal no rating changed; the tool error says so. After a 5xx, timeout or lost connection the outcome is unconfirmed: either every unlocked book changed or none did, so check with `get_book` before trying again. Replay is harmless (the only repeated side effect is an achievement event), so the tool is annotated idempotent, but it is never retried automatically.

```json
// request
{ "bookIds": [101, 102], "rating": 4 }
// clear
{ "bookIds": [101], "rating": null }
// 204, empty body
```
