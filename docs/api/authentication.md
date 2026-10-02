# Authentication for native clients

All MCP requests act as the configured BookOrbit account. HTTP library routes require a bearer access token from an **active BookOrbit session**.

## Password login and refresh

The MCP sends `POST /api/v1/auth/login` with username, password, `clientKind: "native"`, and device label `bookorbit-mcp`. Native login returns access and refresh tokens in JSON with their expiry information. The MCP keeps those values in memory.

Refresh uses `POST /api/v1/auth/refresh` with JSON `refreshToken`. Refresh tokens rotate: replace the stored refresh token with the newly returned one rather than reusing an earlier value. The client refreshes expired access credentials and retries authentication as needed; concurrent callers share login/refresh work. Authenticated HTTP requests have a 30-second timeout.

Browser refresh cookies are a separate client flow. The native MCP flow uses the response body token rather than capturing or relying on a `refresh_token` cookie.

## Static bearer token

`BOOKORBIT_TOKEN` bypasses password login. It must be a JWT for an active session, including the session identifier `sid`. Expired, revoked, or sessionless tokens cannot authorize requests. Static-token mode does not automatically refresh or create a replacement session. Configure username and password for ongoing use; a static bearer token is not a long-lived API key.

Credentials and tokens must stay out of committed files, logs, fixtures, and generated documentation.

Verified against [authentication controller](https://raw.githubusercontent.com/bookorbit/bookorbit/v3.2.0/server/src/modules/auth/auth.controller.ts) and [authentication service](https://raw.githubusercontent.com/bookorbit/bookorbit/v3.2.0/server/src/modules/auth/auth.service.ts).
