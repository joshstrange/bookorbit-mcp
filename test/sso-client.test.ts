import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BookOrbitClient } from "../src/bookorbit-client.js";
import { SessionStore, type StoredSession } from "../src/session-store.js";
import { syntheticSession } from "./session-fixture.js";

const BASE = "https://bookorbit.invalid";
const PAST = "2020-01-01T00:00:00.000Z";

/** Counts writes, so a test can prove a rotation is persisted exactly once. */
class CountingStore extends SessionStore {
  saves = 0;
  override async save(session: StoredSession): Promise<void> {
    this.saves++;
    await super.save(session);
  }
}

/**
 * A synthetic BookOrbit that rotates native refresh tokens: refresh token
 * `synthetic-refresh-N` becomes `synthetic-refresh-(N+1)` with access token
 * `synthetic-access-(N+1)`. Only the newest access token is accepted.
 */
interface UpstreamState {
  valid: number;
  revoked?: boolean;
  failNetwork?: boolean;
  /** Answer /auth/refresh with this status, as a proxy in front of BookOrbit might. */
  refreshStatus?: number;
  /** Password login: refused with 401 when true. */
  loginRejected?: boolean;
  /** Set once a password login succeeds; that access token is then accepted. */
  passwordAccess?: string;
}

function upstream(state: UpstreamState) {
  const calls: Array<{ path: string; auth: string | null; body?: unknown }> = [];
  const fetchImpl = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const path = url.pathname.replace("/api/v1", "");
    const auth = new Headers(init.headers).get("authorization");
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ path, auth, body });
    const json = (value: unknown, status = 200) =>
      new Response(JSON.stringify(value), {
        status,
        headers: { "content-type": "application/json" },
      });
    if (path === "/auth/refresh") {
      // Let concurrent callers pile up on the one in-flight refresh.
      await new Promise((resolve) => setTimeout(resolve, 10));
      if (state.failNetwork) throw new TypeError("fetch failed");
      if (state.refreshStatus)
        return json({ message: "Forbidden by proxy" }, state.refreshStatus);
      const n = Number(/^synthetic-refresh-(\d+)$/.exec(body.refreshToken)?.[1]);
      if (state.revoked || n !== state.valid)
        return json({ message: "Unauthorized", statusCode: 401 }, 401);
      state.valid = n + 1;
      return json({
        accessToken: `synthetic-access-${n + 1}`,
        refreshToken: `synthetic-refresh-${n + 1}`,
        accessTokenExpiresAt: "2099-01-01T00:00:00.000Z",
        refreshTokenExpiresAt: "2099-03-01T00:00:00.000Z",
        sessionId: 34,
      });
    }
    if (path === "/auth/login") {
      if (state.loginRejected || body.password !== "synthetic-password")
        return json({ message: "Invalid credentials", statusCode: 401 }, 401);
      state.passwordAccess = "synthetic-password-access";
      return json({
        accessToken: state.passwordAccess,
        refreshToken: "synthetic-password-refresh",
        accessTokenExpiresAt: "2099-01-01T00:00:00.000Z",
        refreshTokenExpiresAt: "2099-03-01T00:00:00.000Z",
        sessionId: 56,
        user: { id: 99 },
      });
    }
    const viaPassword =
      state.passwordAccess !== undefined && auth === `Bearer ${state.passwordAccess}`;
    if (auth !== `Bearer synthetic-access-${state.valid}` && !viaPassword)
      return json({ message: "Unauthorized", statusCode: 401 }, 401);
    if (path === "/auth/me") return json({ id: viaPassword ? 99 : 12 });
    if (/^\/books\/\d+$/.test(path))
      return json({
        id: Number(path.split("/")[2]),
        title: "Synthetic",
        subtitle: null,
        authors: [],
        libraryId: 1,
        updatedAt: "2026-11-27T00:00:00.000Z",
        seriesName: null,
        seriesIndex: null,
        publishedYear: null,
        language: null,
        genres: [],
        tags: [],
        publisher: null,
        description: null,
        files: [],
      });
    throw new Error(`unexpected path ${path}`);
  }) as typeof fetch;
  return {
    calls,
    fetchImpl,
    refreshes: () => calls.filter((c) => c.path === "/auth/refresh"),
    logins: () => calls.filter((c) => c.path === "/auth/login"),
  };
}

async function setup(
  t: TestContext,
  session: StoredSession,
  state: UpstreamState,
  /** Also configure BOOKORBIT_USERNAME / BOOKORBIT_PASSWORD, as the fallback. */
  withPassword = false,
) {
  const dir = await mkdtemp(join(tmpdir(), "bookorbit-sso-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "sso-session.json");
  const store = new CountingStore(path);
  await store.save(session);
  store.saves = 0;
  const fake = upstream(state);
  const client = new BookOrbitClient({
    baseUrl: BASE,
    session,
    sessionStore: store,
    fetchImpl: fake.fetchImpl,
    retryDelayMs: 0,
    ...(withPassword
      ? { username: "synthetic-user", password: "synthetic-password" }
      : {}),
  });
  const onDisk = async () => JSON.parse(await readFile(path, "utf8")) as StoredSession;
  return { client, store, path, onDisk, ...fake };
}

test("a stored, unexpired access token is used as is", async (t) => {
  const { client, refreshes, calls } = await setup(t, syntheticSession(), { valid: 1 });
  assert.equal(client.authMode, "sso");
  assert.equal((await client.getBook(7)).id, 7);
  assert.equal(calls[0].auth, "Bearer synthetic-access-1");
  assert.equal(refreshes().length, 0);
});

test("an expired access token is refreshed once for concurrent calls, and the rotation is saved once", async (t) => {
  const { client, store, path, onDisk, refreshes } = await setup(
    t,
    syntheticSession({ accessTokenExpiresAt: PAST }),
    { valid: 1 },
  );
  const books = await Promise.all([
    client.getBook(1),
    client.getBook(2),
    client.getBook(3),
  ]);
  assert.deepEqual(
    books.map((b) => b.id),
    [1, 2, 3],
  );
  assert.equal(refreshes().length, 1);
  assert.deepEqual(refreshes()[0].body, { refreshToken: "synthetic-refresh-1" });
  assert.equal(store.saves, 1);
  const saved = await onDisk();
  assert.equal(saved.refreshToken, "synthetic-refresh-2");
  assert.equal(saved.accessToken, "synthetic-access-2");
  assert.equal(saved.refreshTokenExpiresAt, "2099-03-01T00:00:00.000Z");
  assert.equal(saved.username, "synthetic-user", "identity fields are kept");
  assert.ok(Date.parse(saved.savedAt) > Date.parse(syntheticSession().savedAt));
  if (process.platform !== "win32") assert.equal((await stat(path)).mode & 0o777, 0o600);
});

test("a 401 on a request refreshes, retries once and saves the rotation", async (t) => {
  // The stored access token looks unexpired, but BookOrbit no longer accepts it.
  const { client, store, refreshes, calls } = await setup(
    t,
    syntheticSession({ accessToken: "synthetic-access-0" }),
    { valid: 1 },
  );
  assert.equal((await client.getBook(1)).id, 1);
  assert.deepEqual(
    calls.map((call) => [call.path, call.auth]),
    [
      ["/books/1", "Bearer synthetic-access-0"],
      ["/auth/refresh", null],
      ["/books/1", "Bearer synthetic-access-2"],
    ],
  );
  assert.equal(refreshes().length, 1);
  assert.equal(store.saves, 1);
});

test("a revoked session fails with a 'run login again' error and is not refreshed again", async (t) => {
  const { client, refreshes, onDisk } = await setup(
    t,
    syntheticSession({ accessTokenExpiresAt: PAST }),
    { valid: 1, revoked: true },
  );
  for (let attempt = 0; attempt < 3; attempt++) {
    await assert.rejects(client.getBook(1), (error: Error) => {
      assert.match(error.message, /SSO session .*revoked or expired/);
      assert.match(error.message, /bookorbit-mcp login/);
      assert.doesNotMatch(error.message, /synthetic-(access|refresh)/);
      return true;
    });
  }
  assert.equal(
    refreshes().length,
    1,
    "a rejected refresh token is never presented again",
  );
  assert.equal(
    (await onDisk()).rejectedAt,
    undefined,
    "no password: the file is kept as is",
  );
});

test("a rejected SSO session falls back to the configured password, naming only the file path", async (t) => {
  const errors = t.mock.method(console, "error", () => undefined);
  const { client, path, onDisk, refreshes, logins, calls } = await setup(
    t,
    syntheticSession({ accessTokenExpiresAt: PAST }),
    { valid: 1, revoked: true },
    true,
  );
  assert.equal(client.authMode, "sso");
  const namespace = await client.getCacheNamespace();
  assert.equal(
    namespace,
    createHash("sha256")
      .update(JSON.stringify([BASE, 99]))
      .digest("hex"),
    "the cache namespace is the password login's user",
  );
  assert.equal((await client.getBook(1)).id, 1);
  assert.equal((await client.getBook(2)).id, 2);
  assert.equal(client.authMode, "password");
  assert.equal(refreshes().length, 1, "the rejected refresh token is not sent again");
  assert.equal(logins().length, 1);
  assert.equal(calls.at(-1)?.auth, "Bearer synthetic-password-access");

  assert.equal(errors.mock.callCount(), 1);
  const line = String(errors.mock.calls[0].arguments[0]);
  assert.ok(line.includes(path), line);
  assert.match(line, /^bookorbit-mcp: BookOrbit rejected the SSO session in /);
  assert.match(line, /BOOKORBIT_USERNAME and BOOKORBIT_PASSWORD/);
  assert.match(line, /run bookorbit-mcp login again or remove the file/);
  assert.doesNotMatch(line, /synthetic-(access|refresh|password)/);
  assert.ok(!line.includes("\n"));

  // The file is kept, marked as rejected, so a restart prefers the password.
  const saved = await onDisk();
  assert.equal(saved.refreshToken, "synthetic-refresh-1");
  assert.equal(saved.savedAt, syntheticSession().savedAt);
  assert.ok(saved.rejectedAt && Date.parse(saved.rejectedAt) > 0);
});

test("a refresh token that expires while the process runs falls back to the password", async (t) => {
  const errors = t.mock.method(console, "error", () => undefined);
  // Valid at startup, it expires a minute later, while the process runs.
  const session = syntheticSession({
    accessTokenExpiresAt: PAST,
    refreshTokenExpiresAt: new Date(Date.now() + 60_000).toISOString(),
  });
  const { client, path, onDisk, refreshes, logins, calls } = await setup(
    t,
    session,
    { valid: 1 },
    true,
  );
  assert.equal(client.authMode, "sso");
  const later = Date.parse(session.refreshTokenExpiresAt) + 1;
  t.mock.method(Date, "now", () => later);
  assert.equal((await client.getBook(1)).id, 1);
  assert.equal((await client.getBook(2)).id, 2);
  assert.equal(client.authMode, "password");
  assert.equal(refreshes().length, 0, "an expired refresh token is never sent");
  assert.equal(logins().length, 1);
  assert.equal(calls.at(-1)?.auth, "Bearer synthetic-password-access");

  assert.equal(errors.mock.callCount(), 1);
  const line = String(errors.mock.calls[0].arguments[0]);
  assert.ok(line.includes(path), line);
  assert.match(line, /^bookorbit-mcp: the SSO session in .* has expired; using /);
  assert.match(line, /BOOKORBIT_USERNAME and BOOKORBIT_PASSWORD/);
  assert.doesNotMatch(line, /synthetic-(access|refresh|password)/);
  // Startup already skips an expired file, so it is left untouched.
  assert.deepEqual(await onDisk(), session);
});

test("a refresh token that expires while the process runs, with no password, fails with 'run login again'", async (t) => {
  const { client, refreshes, logins } = await setup(
    t,
    syntheticSession({ accessTokenExpiresAt: PAST }),
    { valid: 1 },
  );
  t.mock.method(Date, "now", () => Date.parse("2099-02-01T00:00:01.000Z"));
  for (let attempt = 0; attempt < 2; attempt++)
    await assert.rejects(
      client.getBook(1),
      /SSO session was revoked or expired \(its refresh token has expired\)\. Run bookorbit-mcp login again/,
    );
  assert.equal(refreshes().length, 0);
  assert.equal(logins().length, 0);
  assert.equal(client.authMode, "sso");
});

test("a 403 on the SSO refresh is an error, not a rejection: no fallback and no mark", async (t) => {
  const errors = t.mock.method(console, "error", () => undefined);
  const state: UpstreamState = { valid: 1, refreshStatus: 403 };
  const { client, onDisk, refreshes, logins } = await setup(
    t,
    syntheticSession({ accessTokenExpiresAt: PAST }),
    state,
    true,
  );
  await assert.rejects(
    client.getBook(1),
    (error: Error & { status?: number }) =>
      error.status === 403 &&
      /Forbidden by proxy/.test(error.message) &&
      !/login again/.test(error.message),
  );
  assert.equal(client.authMode, "sso");
  assert.equal(logins().length, 0, "no password fallback on a 403");
  assert.equal(errors.mock.callCount(), 0);
  assert.equal((await onDisk()).rejectedAt, undefined, "the file is not marked");
  // The session is still usable once the proxy lets the refresh through.
  delete state.refreshStatus;
  assert.equal((await client.getBook(1)).id, 1);
  assert.equal(refreshes().length, 2);
  assert.equal((await onDisk()).refreshToken, "synthetic-refresh-2");
});

test("a 401 on the SSO refresh marks the file rejected and falls back to the password", async (t) => {
  t.mock.method(console, "error", () => undefined);
  const { client, onDisk, logins } = await setup(
    t,
    syntheticSession({ accessTokenExpiresAt: PAST }),
    { valid: 1, refreshStatus: 401 },
    true,
  );
  assert.equal((await client.getBook(1)).id, 1);
  assert.equal(client.authMode, "password");
  assert.equal(logins().length, 1);
  assert.ok((await onDisk()).rejectedAt);
});

test("the password fallback keeps the login cooldown", async (t) => {
  t.mock.method(console, "error", () => undefined);
  const { client, refreshes, logins } = await setup(
    t,
    syntheticSession({ accessTokenExpiresAt: PAST }),
    { valid: 1, revoked: true, loginRejected: true },
    true,
  );
  await assert.rejects(client.getBook(1), /Invalid credentials/);
  await assert.rejects(client.getBook(1), /Not retrying the login for \d+ s/);
  assert.equal(refreshes().length, 1);
  assert.equal(logins().length, 1, "the cooldown stops a second login");
});

test("a session file replaced by a new login is not marked rejected", async (t) => {
  t.mock.method(console, "error", () => undefined);
  const { client, store, onDisk } = await setup(
    t,
    syntheticSession({ accessTokenExpiresAt: PAST }),
    { valid: 1, revoked: true },
    true,
  );
  // A login lands between the rejected refresh and the mark.
  const original = store.read.bind(store);
  let reads = 0;
  t.mock.method(store, "read", async () => {
    if (++reads === 2)
      await store.save(
        syntheticSession({
          refreshToken: "synthetic-refresh-new",
          savedAt: new Date().toISOString(),
        }),
      );
    return original();
  });
  assert.equal((await client.getBook(1)).id, 1);
  const saved = await onDisk();
  assert.equal(saved.refreshToken, "synthetic-refresh-new");
  assert.equal(saved.rejectedAt, undefined);
});

test("a new session written by login is adopted without a restart", async (t) => {
  const { client, store, refreshes } = await setup(
    t,
    syntheticSession({
      accessTokenExpiresAt: PAST,
      refreshToken: "synthetic-refresh-old",
    }),
    { valid: 1, revoked: true },
  );
  await assert.rejects(client.getBook(1), /bookorbit-mcp login/);
  // `bookorbit-mcp login` (perhaps via docker exec) writes a fresh session.
  await store.save(
    syntheticSession({
      sessionId: 99,
      accessToken: "synthetic-access-1",
      refreshToken: "synthetic-refresh-1",
      savedAt: new Date().toISOString(),
    }),
  );
  assert.equal((await client.getBook(5)).id, 5);
  assert.equal(refreshes().length, 1, "the new session's access token is used directly");
});

test("a rotation saved by another process is adopted instead of reusing a stale refresh token", async (t) => {
  // BookOrbit revokes the whole session when a rotated refresh token is reused
  // outside its grace window, so presenting our stale token would be fatal.
  const { client, store, refreshes } = await setup(
    t,
    syntheticSession({ accessTokenExpiresAt: PAST }),
    { valid: 3 },
  );
  await store.save(
    syntheticSession({
      accessToken: "synthetic-access-2",
      accessTokenExpiresAt: PAST,
      refreshToken: "synthetic-refresh-3",
      savedAt: new Date().toISOString(),
    }),
  );
  assert.equal((await client.getBook(1)).id, 1);
  assert.deepEqual(
    refreshes().map((call) => call.body),
    [{ refreshToken: "synthetic-refresh-3" }],
  );
});

test("an older copy on disk is not adopted", async (t) => {
  const session = syntheticSession({
    accessTokenExpiresAt: PAST,
    savedAt: "2026-11-27T12:00:00.000Z",
  });
  const { client, store, refreshes } = await setup(t, session, { valid: 1 });
  await store.save({
    ...session,
    refreshToken: "synthetic-refresh-0",
    savedAt: "2026-11-27T11:00:00.000Z",
  });
  await client.getBook(1);
  assert.deepEqual(
    refreshes().map((call) => call.body),
    [{ refreshToken: "synthetic-refresh-1" }],
  );
});

test("a network failure during refresh is retried on the next call, once per call", async (t) => {
  t.mock.method(console, "error", () => undefined);
  const state = { valid: 1, failNetwork: true };
  const { client, refreshes } = await setup(
    t,
    syntheticSession({ accessTokenExpiresAt: PAST }),
    state,
  );
  await assert.rejects(client.getBook(1), /fetch failed/);
  assert.equal(refreshes().length, 1);
  state.failNetwork = false;
  assert.equal((await client.getBook(1)).id, 1);
  assert.equal(refreshes().length, 2);
});

test("an adopted session for another user changes the cache namespace", async (t) => {
  const state = { valid: 1 };
  const { client, store } = await setup(t, syntheticSession(), state);
  const first = await client.getCacheNamespace();
  // Another login, for another account, replaced the session on disk.
  state.valid = 2;
  await store.save(
    syntheticSession({
      userId: 13,
      sessionId: 77,
      accessToken: "synthetic-access-2",
      refreshToken: "synthetic-refresh-2",
      savedAt: new Date().toISOString(),
    }),
  );
  assert.equal((await client.getBook(1)).id, 1);
  assert.notEqual(await client.getCacheNamespace(), first);
});
