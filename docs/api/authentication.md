# Authentication for native clients

All MCP requests act as the configured BookOrbit account. HTTP library routes require a bearer credential: a BookOrbit **API key** (v3.8+), or an access token from an **active BookOrbit session**.

## Choosing a method

The MCP uses exactly one method. If more than one is configured, the first of these wins and the others are ignored (the server prints the ignored variable names, never their values, to stderr at startup):

1. `BOOKORBIT_API_KEY`
2. `BOOKORBIT_TOKEN`
3. The SSO session file (`BOOKORBIT_SESSION_FILE`, default `CACHE_DIR/sso-session.json`), when it exists, is valid for this `BOOKORBIT_URL` and is not marked rejected
4. `BOOKORBIT_USERNAME` + `BOOKORBIT_PASSWORD`

With an SSO session, a configured `BOOKORBIT_USERNAME` and `BOOKORBIT_PASSWORD` are not ignored but kept as the fallback (startup notice: `bookorbit-mcp: authenticating with the SSO session file; BOOKORBIT_USERNAME and BOOKORBIT_PASSWORD are used only if BookOrbit rejects the session or it expires.`). When BookOrbit rejects the session's refresh with 401, or its refresh token expires while the process runs, the server logs in with the password, with the usual [login cooldown](#password-login-and-refresh), for the rest of the process, and writes one stderr line naming the file's path (never its contents): `bookorbit-mcp: BookOrbit rejected the SSO session in <path>; using BOOKORBIT_USERNAME and BOOKORBIT_PASSWORD instead, now and after restarts. To use SSO again, run bookorbit-mcp login again or remove the file.` (for an expired session the line starts `bookorbit-mcp: the SSO session in <path> has expired; using …`). The file is not deleted. A rejected one is marked with `rejectedAt` (only if it still holds the rejected session), so a restart skips it as below and keeps using the password instead of trying a known-rejected session first; an expired one is left as it is, because a restart skips an expired file anyway. A new `login` writes a file without the mark. Only a 401 counts as a rejection: any other refusal of the refresh, such as a 403 from a proxy in front of BookOrbit, is returned as the tool error, with no fallback and no mark, and the next call tries the refresh again. With only one of the two password variables set, it is ignored and there is no fallback.

A session file that cannot be used (another `BOOKORBIT_URL`, an expired refresh token, marked rejected, unreadable, malformed, or readable by other users) is skipped with one stderr line, `bookorbit-mcp: ignoring the SSO session file (<path>): <reason>; run bookorbit-mcp login again.`, and the password is used; with no password, startup fails with that reason.

An empty or whitespace-only `BOOKORBIT_API_KEY` counts as not set: the server writes `bookorbit-mcp: BOOKORBIT_API_KEY is set but empty; ignoring it.` to stderr and uses the next method.

## API key

`BOOKORBIT_API_KEY` holds a key created in BookOrbit (Settings → API keys, v3.8+). It is checked at startup against `^bok_[0-9A-Za-z]{49}$` (`bok_`, a 43-character base62 secret and a 6-character checksum); a malformed key stops startup with an error that does not repeat the key. A `bok_` value in `BOOKORBIT_TOKEN` is rejected with a hint to use `BOOKORBIT_API_KEY`. Both `BOOKORBIT_API_KEY` and `BOOKORBIT_TOKEN`, when set (a token that loses to a key included), must be visible ASCII (`0x21`–`0x7E`) after trimming: a value with an inner line break, tab, space, NUL or other control character or a non-ASCII character stops startup with an error naming the variable, never the value. Node's `Headers` refuses such a value with a `TypeError` that quotes it, `Bearer` token included. The access token in an SSO session file or a login/refresh response is held to the same rule (the file is skipped as malformed; a response is an `Invalid BookOrbit response` error that names only the field), and the client refuses to send any other credential that breaks it. Tool errors and stderr lines built from a fetch error never carry a quoted header value, a `Bearer`/`Basic` credential, a `bok_` key or a JWT, and a raw fetch message without a cause code also loses its query string and long token-like values.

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

## SSO (OIDC) login

For accounts that sign in through an identity provider, `bookorbit-mcp login` (or `node dist/login.js`) enrolls a **native** BookOrbit session, like the mobile apps, and saves it to disk. Persisting it is what lets the rotating refresh token survive restarts. Routes, all verified against v3.10.0 ([`app-settings.controller.ts`](https://raw.githubusercontent.com/bookorbit/bookorbit/v3.10.0/server/src/modules/app-settings/app-settings.controller.ts), [`auth.controller.ts`](https://raw.githubusercontent.com/bookorbit/bookorbit/v3.10.0/server/src/modules/auth/auth.controller.ts), [`oidc.service.ts`](https://raw.githubusercontent.com/bookorbit/bookorbit/v3.10.0/server/src/modules/auth/oidc/oidc.service.ts), [`redirect-uri.ts`](https://raw.githubusercontent.com/bookorbit/bookorbit/v3.10.0/server/src/modules/auth/oidc/redirect-uri.ts), [`oidc-callback.dto.ts`](https://raw.githubusercontent.com/bookorbit/bookorbit/v3.10.0/server/src/modules/auth/dto/oidc-callback.dto.ts)):

1. `GET /api/v1/app-settings/oidc/providers/public` (public): `[{ slug, displayName, enabled, iconUrl, clientId, scopes }]`. Disabled providers are skipped; with several, `--provider <slug>` picks one.
2. `POST /api/v1/auth/oidc/{slug}/state` (public, 10 a minute): `{ state, authorizationEndpoint }`. The state is single-use and expires after five minutes (`oidcRuntime.stateTtlMs`).
3. The command prints the IdP authorization URL with `response_type=code`, the provider's `client_id` and `scope`, `redirect_uri`, `state`, a random `nonce` and a PKCE `code_challenge` (S256 of a random 32-byte verifier). The endpoint must be HTTPS.
4. You sign in, and the IdP redirects the browser to `redirect_uri?code=…&state=…`. With the default redirect, BookOrbit's web callback page shows "No PKCE data found for this state" and does not use the code; copy the address and paste it (or only the code) into the command. A pasted URL is refused if it carries an IdP `error`, a different or repeated `state`, or not exactly one `code`.
5. `POST /api/v1/auth/oidc/callback` (public, 5 a minute) with `{ code, codeVerifier, redirectUri, nonce, state, clientKind: "native", deviceLabel: "bookorbit-mcp" }`. BookOrbit consumes the state, exchanges the code with the IdP, validates the ID token's nonce and returns `{ mode: "login", accessToken, refreshToken, accessTokenExpiresAt, refreshTokenExpiresAt, sessionId, user }`.

**Redirect URI.** BookOrbit accepts only its `APP_URL` + `/oauth2-callback` (compared on origin and path, so any query is allowed) or the exact native URI (`NATIVE_REDIRECT_URI`, default `bookorbit://oauth2-callback`), and the IdP must allow it too. The default is `BOOKORBIT_URL/oauth2-callback`, the web client's own callback, which the IdP already allows when `BOOKORBIT_URL` is the public `APP_URL`; otherwise pass `--redirect-uri`. With `bookorbit://oauth2-callback` the browser cannot open the final address, so copy it from the address bar or the IdP's error page. The MCP has no callback listener of its own.

**Session file.** `{ version, baseUrl, userId, username, sessionId, accessToken, accessTokenExpiresAt, refreshToken, refreshTokenExpiresAt, savedAt, rejectedAt? }`, written atomically and durably (a `0600` temporary file in the same directory, flushed, renamed, then the directory flushed so the rename survives a power loss, where the platform allows a directory fsync; a new directory is `0700`). If that directory flush fails after the rename, the file is saved but its durability is not confirmed: the server writes `bookorbit-mcp: saved the SSO session to <path>, but could not flush its directory (<code>), so the save may not survive a power loss.` to stderr and carries on. It holds credentials: it is never logged, and a file readable by other users is refused. Login replaces an existing file (the old session stays valid upstream until it expires or is revoked).

**Refresh.** The server uses the stored access token while it is valid. When it expires (or a request gets 401), one shared operation first re-reads the file and adopts it if it is newer (by `savedAt`): a rotation saved by another process, or a new login. Otherwise it calls `POST /auth/refresh` with the stored refresh token, as for password login, and saves the rotated tokens before any caller uses them. This matters because BookOrbit revokes the **whole session** when a rotated refresh token is reused more than 30 seconds (`AUTH_REFRESH_ROTATION_GRACE_MS`) after rotation. Concurrent calls (including every HTTP-mode request, which share one client) share one refresh and one write. If the write fails, the server warns on stderr and keeps the tokens in memory.

**Revoked or expired.** A refresh answered with 401 (BookOrbit answers 401 for a revoked, signed-out, deactivated or OIDC-disabled session), or a refresh token past `refreshTokenExpiresAt` (seven days after the last refresh by default, `JWT_REFRESH_EXPIRES_IN`), fails every call with "The SSO session was revoked or expired (…). Run bookorbit-mcp login again". That refresh token is never sent again, so failures do not loop; a network error, a 5xx or any other status (a 403 from a proxy, say) is not remembered, and the next call tries once more. Running `login` again fixes it without a restart: the next call adopts the new file. When `BOOKORBIT_USERNAME` and `BOOKORBIT_PASSWORD` are also set, a rejected or expired session instead falls back to the password (see [Choosing a method](#choosing-a-method)); that process then stays on the password, and a restart after a new `login` returns to SSO.

## Static bearer token

`BOOKORBIT_TOKEN` bypasses password login. It must be a JWT for an active session, including the session identifier `sid`. Expired, revoked, or sessionless tokens cannot authorize requests. Static-token mode does not automatically refresh or create a replacement session. Configure an API key or username and password for ongoing use; a static bearer token is not a long-lived API key.

Credentials and tokens must stay out of committed files, logs, fixtures, and generated documentation.

The API key behaviour was verified against the v3.10.0 source (`server/src/common/guards/jwt-auth.guard.ts`, `api-key-policy.guard.ts`, `modules/api-key/api-key.authenticator.ts`, `modules/api-key/api-key-token.ts`, `modules/app-attest/app-attest.guard.ts`). SSO login was verified against the sources linked in its section, plus `auth-session.service.ts` and `auth-session.repository.ts` (refresh-token chains, the rotation grace window and reuse revocation). Password login and refresh were verified against [authentication controller](https://raw.githubusercontent.com/bookorbit/bookorbit/v3.10.0/server/src/modules/auth/auth.controller.ts) and [authentication service](https://raw.githubusercontent.com/bookorbit/bookorbit/v3.10.0/server/src/modules/auth/auth.service.ts).
