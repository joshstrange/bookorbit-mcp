# Server info

`get_server_info` combines three BookOrbit routes into one connection check. Each part is fetched independently; a failure becomes an `{ "error": "..." }` value for that part, so the tool tells "server down" (health unreachable or down) from "bad credentials" (401 on the user and app info). The MCP also reports its own name/version, the configured auth mode (`api_key`, `token`, `sso` or `password`), never the credential, and `writes`: `"disabled"` when `BOOKORBIT_READ_ONLY` is set (no write tool is registered), otherwise `"enabled"`. `writes` describes the MCP's tool surface, not the credential: a write key still permits writes upstream.

Verified against the v3.10.0 source.

## `GET /api/v1/health`

Public (`@Public()` on `modules/health/health.controller.ts`); the MCP sends it **without** credentials. 200 returns `{ "status": "ok", "info": { "database": { "status": "up" } }, ... }`. A failed database check is 503 with the standard error envelope. There is no version field. The MCP reports `{ "status": "up" }`, or `{ "status": "down", "httpStatus": 503 }`.

## `GET /api/v1/app-info`

Authenticated (any session or API key, including read keys; no permission or App Attest). Response type `AppInfoResponse` (`packages/types/src/app-info.ts`):

| Field                                                                                                           | Type     | MCP                                                                                                                                   |
| --------------------------------------------------------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `version`                                                                                                       | string   | returned. `APP_VERSION`: release images send `v3.10.0`; dev builds send values such as `Local build`, so it is not guaranteed semver. |
| `features`                                                                                                      | string[] | returned (`[]` when absent). Append-only capability flags such as `reading-history`, `book-links`.                                    |
| `instanceId`, `updateAvailable`, `latestVersion`, `maxUploadSizeMb`, `storyGuides`, `visionScan`, `readingHelp` | various  | dropped                                                                                                                               |

When update checks are enabled, a call can wait up to 10 seconds on a GitHub check, at most once every 10 minutes.

## `GET /api/v1/auth/me`

Allowed for sessions and API keys (`@AllowApiKey()`). With a key, `id` is the key owner's user ID and `permissions` are the key's effective permissions (`["*"]` only for an admin key of a superuser). The response does **not** include the key's access level (`read` or `write`).

| Field                                                                                | MCP      |
| ------------------------------------------------------------------------------------ | -------- |
| `id`, `username`, `authenticationMethod` (`password`, `api_key`, ...), `permissions` | returned |
| `name`, `email`, `settings`, `avatarUrl`, `isSuperuser`, and the rest                | dropped  |

Synthetic example of the tool output:

```json
{
  "mcp": { "name": "bookorbit-mcp", "version": "0.11.1" },
  "authMode": "api_key",
  "writes": "enabled",
  "health": { "status": "up" },
  "bookorbit": { "version": "v3.10.0", "features": ["reading-history", "book-links"] },
  "user": {
    "id": 7,
    "username": "synthetic-reader",
    "authenticationMethod": "api_key",
    "permissions": ["book_request_access"]
  }
}
```
