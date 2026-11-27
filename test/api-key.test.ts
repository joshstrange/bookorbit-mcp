import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { BookOrbitClient, BookOrbitError } from "../src/bookorbit-client.js";

// Synthetic and obviously fake: "bok_" plus 49 base62 characters, as the format requires.
const FAKE_KEY = `bok_${"SyntheticFakeKeyForTests".padEnd(49, "0")}`;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

function keyClient(handler: (url: URL, headers: Headers) => Response) {
  const requests: Array<{ path: string; headers: Headers }> = [];
  const client = new BookOrbitClient({
    baseUrl: "https://bookorbit.invalid",
    apiKey: FAKE_KEY,
    fetchImpl: (async (input, init = {}) => {
      const url = new URL(String(input));
      const headers = new Headers(init.headers);
      requests.push({ path: url.pathname.replace("/api/v1", ""), headers });
      return handler(url, headers);
    }) as typeof fetch,
  });
  return { client, requests };
}

test("key mode sends only Authorization: Bearer <key> and never logs in", async () => {
  const { client, requests } = keyClient(() => json([]));
  assert.equal(client.authMode, "api_key");
  await client.searchBooks("synthetic");
  assert.equal(requests.length, 1);
  assert.equal(requests[0].path, "/books/search");
  assert.equal(requests[0].headers.get("authorization"), `Bearer ${FAKE_KEY}`);
  assert.equal(requests[0].headers.get("x-api-key"), null);
});

test("a 401 in key mode is not re-authenticated and names the key as the problem", async () => {
  const { client, requests } = keyClient(() =>
    json({ statusCode: 401, message: "Invalid API key" }, 401),
  );
  await assert.rejects(
    client.searchBooks("synthetic"),
    (error: unknown) =>
      error instanceof BookOrbitError &&
      error.status === 401 &&
      /invalid, expired or revoked/.test(error.message) &&
      /BOOKORBIT_API_KEY/.test(error.message) &&
      !error.message.includes(FAKE_KEY),
  );
  assert.deepEqual(
    requests.map((request) => request.path),
    ["/books/search"],
  );
});

test("a key refused because API keys are disabled says so", async () => {
  const { client } = keyClient(() =>
    json(
      {
        statusCode: 401,
        message: "API keys are turned off on this server",
        errorCode: "API_KEYS_DISABLED",
      },
      401,
    ),
  );
  await assert.rejects(
    client.searchBooks("synthetic"),
    (error: unknown) =>
      error instanceof BookOrbitError &&
      error.errorCode === "API_KEYS_DISABLED" &&
      /turned off/.test(error.message) &&
      !/invalid, expired or revoked/.test(error.message),
  );
});

test("key-mode cache namespaces come from the key owner's /auth/me id", async () => {
  const { client, requests } = keyClient((url) => {
    assert.equal(url.pathname, "/api/v1/auth/me");
    return json({ id: 7, username: "synthetic", authenticationMethod: "api_key" });
  });
  const expected = createHash("sha256")
    .update(JSON.stringify(["https://bookorbit.invalid", 7]))
    .digest("hex");
  assert.equal(await client.getCacheNamespace(), expected);
  assert.equal(requests.length, 1);
});

test("the client reports token and password modes", () => {
  const base = { baseUrl: "https://bookorbit.invalid" };
  assert.equal(new BookOrbitClient({ ...base, token: "synthetic" }).authMode, "token");
  assert.equal(
    new BookOrbitClient({ ...base, username: "u", password: "p" }).authMode,
    "password",
  );
});
