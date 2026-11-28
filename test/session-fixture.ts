import type { StoredSession } from "../src/session-store.js";

/** A synthetic SSO session; every value is fake. */
export const syntheticSession = (
  overrides: Partial<StoredSession> = {},
): StoredSession => ({
  version: 1,
  baseUrl: "https://bookorbit.invalid",
  userId: 12,
  username: "synthetic-user",
  sessionId: 34,
  accessToken: "synthetic-access-1",
  accessTokenExpiresAt: "2099-01-01T00:00:00.000Z",
  refreshToken: "synthetic-refresh-1",
  refreshTokenExpiresAt: "2099-02-01T00:00:00.000Z",
  savedAt: "2026-11-27T00:00:00.000Z",
  ...overrides,
});
