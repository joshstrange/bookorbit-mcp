import { test } from "node:test";
import assert from "node:assert/strict";
import { BookOrbitClient, BookOrbitError } from "../src/bookorbit-client.js";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

const credentials = {
  accessToken: "synthetic-access",
  refreshToken: "synthetic-refresh",
  accessTokenExpiresAt: "2099-01-01T00:00:00.000Z",
  refreshTokenExpiresAt: "2099-02-01T00:00:00.000Z",
  sessionId: 1,
  user: { id: 12 },
};

function client(login: () => Response, loginCooldownMs?: number) {
  const calls: string[] = [];
  const api = new BookOrbitClient({
    baseUrl: "https://bookorbit.invalid",
    username: "synthetic-user",
    password: "synthetic-wrong-password",
    retryDelayMs: 0,
    ...(loginCooldownMs === undefined ? {} : { loginCooldownMs }),
    fetchImpl: (async (input: string | URL | Request) => {
      const path = new URL(String(input)).pathname.replace("/api/v1", "");
      calls.push(path);
      if (path === "/auth/login") return login();
      if (path === "/books/search") return json([]);
      throw new Error(`unexpected ${path}`);
    }) as typeof fetch,
  });
  return { api, logins: () => calls.filter((path) => path === "/auth/login").length };
}

test("a rejected password login is not retried during the cooldown", async () => {
  const { api, logins } = client(() =>
    json({ statusCode: 401, message: "Invalid credentials" }, 401),
  );
  await assert.rejects(api.searchBooks("a"), BookOrbitError);
  for (let i = 0; i < 3; i++)
    await assert.rejects(api.searchBooks("a"), (error: unknown) => {
      assert.ok(error instanceof BookOrbitError);
      assert.equal(error.status, 401);
      assert.match(error.message, /Invalid credentials/);
      assert.match(error.message, /not retrying the login for \d+ s/i);
      assert.match(error.message, /lock/i);
      return true;
    });
  assert.equal(logins(), 1);
});

test("the default login cooldown is about a minute and a 429 honours Retry-After", async () => {
  const { api } = client(() =>
    json({ statusCode: 401, message: "Invalid credentials" }, 401),
  );
  await assert.rejects(api.searchBooks("a"));
  await assert.rejects(api.searchBooks("a"), /not retrying the login for (59|60) s/i);

  const limited = client(
    () =>
      new Response(JSON.stringify({ statusCode: 429, message: "Too many attempts" }), {
        status: 429,
        headers: { "content-type": "application/json", "retry-after": "120" },
      }),
  );
  await assert.rejects(limited.api.searchBooks("a"));
  await assert.rejects(
    limited.api.searchBooks("a"),
    /not retrying the login for 1(19|20) s/i,
  );
  assert.equal(limited.logins(), 1);
});

test("after the cooldown the login is tried again, and a success clears it", async () => {
  let ok = false;
  const { api, logins } = client(
    () =>
      ok
        ? json(credentials)
        : json({ statusCode: 401, message: "Invalid credentials" }, 401),
    30,
  );
  await assert.rejects(api.searchBooks("a"));
  await new Promise((resolve) => setTimeout(resolve, 40));
  ok = true;
  assert.deepEqual(await api.searchBooks("a"), []);
  assert.equal(logins(), 2);
});

test("a gateway error on login gets no cooldown", async () => {
  let fail = true;
  const { api, logins } = client(() =>
    fail ? json({ statusCode: 502, message: "Bad gateway" }, 502) : json(credentials),
  );
  await assert.rejects(api.searchBooks("a"));
  fail = false;
  assert.deepEqual(await api.searchBooks("a"), []);
  assert.equal(logins(), 2);
});
