# Authentication for native clients

All MCP requests act as the configured BookOrbit account. HTTP library routes require a bearer credential: a BookOrbit **API key** (v3.8+), or an access token from an **active BookOrbit session**.

## Choosing a method

The MCP uses exactly one method. If more than one is configured, the first of these wins and the others are ignored (the server prints the ignored variable names, never their values, to stderr at startup):

1. `BOOKORBIT_API_KEY`
2. `BOOKORBIT_TOKEN`
3. `BOOKORBIT_USERNAME` + `BOOKORBIT_PASSWORD`

An empty or whitespace-only `BOOKORBIT_API_KEY` counts as not set: the server writes `bookorbit-mcp: BOOKORBIT_API_KEY is set but empty; ignoring it.` to stderr and uses the next method.

## API key

`BOOKORBIT_API_KEY` holds a key created in BookOrbit (Settings → API keys, v3.8+). It is checked at startup against `^bok_[0-9A-Za-z]{49}$` (`bok_`, a 43-character base62 secret and a 6-character checksum); a malformed key stops startup with an error that does not repeat the key. A `bok_` value in `BOOKORBIT_TOKEN` is rejected with a hint to use `BOOKORBIT_API_KEY`.

In key mode the MCP:

- sends only `Authorization: Bearer <key>`, never `X-Api-Key` (BookOrbit answers 401 `Conflicting credentials` when both are present and disagree);
- never calls `/auth/login` or `/auth/refresh`, and never re-authenticates after a 401;
- reads the key owner's user ID from `GET /auth/me` (which allows keys) to namespace the text cache, so a key shares its owner's cache; each text call still checks book access first.

BookOrbit checks the key on every request. An invalid, expired or revoked key, or one whose owner lost the `api_keys` permission, gets 401 `Invalid API key` with no `errorCode`; these cases cannot be told apart, so the MCP reports "invalid, expired or revoked: replace BOOKORBIT_API_KEY". 401 `API_KEYS_DISABLED` means an admin turned keys off. 30 refusals in a minute from one address get 429 for the rest of that minute. Keys default to a 90-day lifetime.

**Access level.** A key is `read` (the default) or `write`:

- A **read** key may call only `GET` routes and POST routes BookOrbit marks read-safe (`POST /books/query` and `POST /smart-scopes/{id}/books/query` are). Other POSTs return 403 `API_KEY_READ_ONLY`. With a read key these tools fail:
  - `list_currently_reading`, and the `get_dashboard_widget` kinds that use the widget batch (`reading-streak`, `reading-goal`, `monthly-challenge`, `reading-rhythm`, `year-projection`, `highlight-of-the-day`): `POST /dashboard/widgets/batch` is not read-safe.
  - `search_requestable_books`: `POST /book-requests/availability` is not read-safe.
  - `request_book` and any future write tool.
- A **write** key can use every tool, subject to its permissions.

**Permissions.** A key holds only the permissions granted to it that its owner also holds; an omitted grant means none. A key with no permissions can still read the owner's libraries and personal data. Grant:

- `book_request_access` for `search_requestable_books` and `request_book`;
- `library_edit_metadata` for the planned rating write.

A key can also be limited to some libraries; other libraries then answer 403 `No access to this library`.

**App Attest routes refuse every key** with 403 `API_KEY_ROUTE_FORBIDDEN`, whatever its access level. The MCP already avoids those routes (see [dashboard](dashboard.md) and [reading activity](reading-activity.md)); session credentials cannot call them either.

| MCP route                                                                                                                      | read key                                             | write key                     |
| ------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------- | ----------------------------- |
| `GET /auth/me`, `GET /app-info`                                                                                                | OK                                                   | OK                            |
| `POST /books/query`, `POST /smart-scopes/{id}/books/query`                                                                     | OK                                                   | OK                            |
| Other `GET` routes the tools use, including EPUB info/files                                                                    | OK                                                   | OK                            |
| `POST /dashboard/widgets/batch`                                                                                                | 403 `API_KEY_READ_ONLY`                              | OK                            |
| `GET /book-requests/default-destinations`, `GET /metadata-fetch/*`                                                             | OK (default destinations need `book_request_access`) | OK                            |
| `POST /book-requests/availability`, `POST /book-requests`                                                                      | 403 `API_KEY_READ_ONLY`                              | OK with `book_request_access` |
| App Attest routes (`GET /dashboard/widgets/{guarded kind}`, `GET /smart-scopes/{id}/books`, `GET /user-statistics/activity-*`) | 403 `API_KEY_ROUTE_FORBIDDEN`                        | 403 `API_KEY_ROUTE_FORBIDDEN` |
| `/auth/login`, `/auth/refresh`                                                                                                 | not used                                             | not used                      |

For full coverage, create a `write` key with `book_request_access` and `library_edit_metadata`.

## Password login and refresh

The MCP sends `POST /api/v1/auth/login` with username, password, `clientKind: "native"`, and device label `bookorbit-mcp`. Native login returns access and refresh tokens in JSON with their expiry information. The MCP keeps those values in memory.

Refresh uses `POST /api/v1/auth/refresh` with JSON `refreshToken`. Refresh tokens rotate: replace the stored refresh token with the newly returned one rather than reusing an earlier value. The client refreshes expired access credentials and retries authentication as needed; concurrent callers share login/refresh work. Authenticated HTTP requests have a 30-second timeout.

Browser refresh cookies are a separate client flow. The native MCP flow uses the response body token rather than capturing or relying on a `refresh_token` cookie.

## Static bearer token

`BOOKORBIT_TOKEN` bypasses password login. It must be a JWT for an active session, including the session identifier `sid`. Expired, revoked, or sessionless tokens cannot authorize requests. Static-token mode does not automatically refresh or create a replacement session. Configure an API key or username and password for ongoing use; a static bearer token is not a long-lived API key.

Credentials and tokens must stay out of committed files, logs, fixtures, and generated documentation.

The API key behaviour was verified against the v3.10.0 source (`server/src/common/guards/jwt-auth.guard.ts`, `api-key-policy.guard.ts`, `modules/api-key/api-key.authenticator.ts`, `modules/api-key/api-key-token.ts`, `modules/app-attest/app-attest.guard.ts`). Password login and refresh were verified against [authentication controller](https://raw.githubusercontent.com/bookorbit/bookorbit/v3.10.0/server/src/modules/auth/auth.controller.ts) and [authentication service](https://raw.githubusercontent.com/bookorbit/bookorbit/v3.10.0/server/src/modules/auth/auth.service.ts).
