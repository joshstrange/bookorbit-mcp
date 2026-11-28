import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import {
  BookOrbitClient,
  BookOrbitError,
  RETRY_DELAY_MS,
  UpstreamNetworkError,
  isRetryableRequest,
} from "../src/bookorbit-client.js";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
const page = { items: [], total: 0, page: 0, size: 25 };
const timeout = () =>
  new DOMException("The operation was aborted due to timeout", "TimeoutError");

type Reply = Response | Error;

/** A client whose upstream answers each call from `replies` in order (then 200 `fallback`). */
function scripted(
  replies: Reply[],
  fallback: unknown = [],
  auth: { token?: string; username?: string; password?: string } = { token: "synthetic" },
) {
  const calls: string[] = [];
  const client = new BookOrbitClient({
    baseUrl: "https://bookorbit.invalid",
    ...auth,
    retryDelayMs: 0,
    fetchImpl: (async (input: string | URL | Request, init: RequestInit = {}) => {
      const url = new URL(String(input));
      calls.push(`${init.method ?? "GET"} ${url.pathname.replace("/api/v1", "")}`);
      const reply = replies.shift();
      if (reply instanceof Error) throw reply;
      return reply ?? json(fallback);
    }) as typeof fetch,
  });
  return { client, calls };
}

// Every network failure logs one stderr line; these tests check the retries.
beforeEach((t) => {
  t.mock.method(console, "error", () => undefined);
});

test("the retry delay is short", () => {
  assert.ok(RETRY_DELAY_MS >= 250 && RETRY_DELAY_MS <= 500);
});

test("a GET is retried once after 502, 503 or 504", async () => {
  for (const status of [502, 503, 504]) {
    const { client, calls } = scripted([json({ message: "gateway" }, status)]);
    assert.deepEqual(await client.searchBooks("synthetic"), []);
    assert.deepEqual(calls, ["GET /books/search", "GET /books/search"], String(status));
  }
});

test("a GET is retried after a network error or a timeout", async () => {
  for (const error of [new TypeError("fetch failed"), timeout()]) {
    const { client, calls } = scripted([error]);
    assert.deepEqual(await client.searchBooks("synthetic"), []);
    assert.equal(calls.length, 2, error.name);
  }
});

test("a GET is retried only once and other statuses are not retried", async () => {
  const twice = scripted([json({}, 503), json({ message: "still down" }, 503)]);
  await assert.rejects(
    twice.client.searchBooks("synthetic"),
    (error: unknown) => error instanceof BookOrbitError && error.status === 503,
  );
  assert.equal(twice.calls.length, 2);
  for (const status of [500, 404, 429]) {
    const once = scripted([json({ message: "no" }, status)]);
    await assert.rejects(once.client.searchBooks("synthetic"));
    assert.equal(once.calls.length, 1, String(status));
  }
});

test("read-only query POSTs are retried after a 5xx gateway error or network error", async () => {
  const query = scripted([json({}, 504)], page);
  assert.equal((await query.client.queryBooks({})).total, 0);
  assert.deepEqual(query.calls, ["POST /books/query", "POST /books/query"]);

  const scope = scripted([new TypeError("fetch failed")], page);
  await scope.client.getSmartScopeBooks(5);
  assert.deepEqual(scope.calls, [
    "POST /smart-scopes/5/books/query",
    "POST /smart-scopes/5/books/query",
  ]);

  const batch = scripted([json({}, 502)], {
    items: [{ type: "reading-goal", failed: false, data: { goalBooks: 1 } }],
  });
  assert.deepEqual(await batch.client.getDashboardWidget("reading-goal"), {
    goalBooks: 1,
  });
  assert.deepEqual(batch.calls, [
    "POST /dashboard/widgets/batch",
    "POST /dashboard/widgets/batch",
  ]);
});

test("a timed-out POST is never retried, even a read-only query", async () => {
  const { client, calls } = scripted([timeout()], page);
  await assert.rejects(
    client.queryBooks({}),
    (error: unknown) => error instanceof UpstreamNetworkError && error.timedOut,
  );
  assert.deepEqual(calls, ["POST /books/query"]);
});

test("auth routes are never retried", async () => {
  const me = scripted([json({}, 503)], { id: 1 });
  await assert.rejects(me.client.getCacheNamespace());
  assert.deepEqual(me.calls, ["GET /auth/me"]);

  const login = scripted([json({}, 503)], [], { username: "u", password: "p" });
  await assert.rejects(login.client.searchBooks("synthetic"));
  assert.deepEqual(login.calls, ["POST /auth/login"]);
});

test("the retry allowlist is explicit: GETs outside /auth and the listed query POSTs", () => {
  const allowed: Array<[string, string]> = [
    ["GET", "/books/3"],
    ["GET", "/epub/3/info?fileId=9"],
    ["GET", "/metadata-fetch/lookup?provider=x&id=y"],
    ["POST", "/books/query"],
    ["POST", "/smart-scopes/5/books/query"],
    ["POST", "/genres/4/books/query"],
    ["POST", "/tags/4/books/query"],
    ["POST", "/tags/4/books/query?libraryId=2"],
    ["POST", "/dashboard/widgets/batch"],
    ["POST", "/libraries/3/books/facets"],
  ];
  const refused: Array<[string, string]> = [
    ["GET", "/auth/me"],
    ["POST", "/auth/login"],
    ["POST", "/auth/refresh"],
    ["POST", "/book-requests"],
    ["POST", "/book-requests/availability"],
    ["POST", "/books/bulk-set-status"],
    ["POST", "/books/bulk-set-rating"],
    ["POST", "/collections"],
    ["POST", "/collections/3/books"],
    ["PATCH", "/collections/3"],
    ["DELETE", "/collections/3"],
    ["DELETE", "/collections/3/books"],
    ["POST", "/books/query/extra"],
    ["POST", "/smart-scopes/x/books/query"],
    ["POST", "/libraries/3/books"],
    ["POST", "/libraries/3/books/jump-buckets"],
  ];
  for (const [method, path] of allowed)
    assert.equal(isRetryableRequest(method, path), true, `${method} ${path}`);
  for (const [method, path] of refused)
    assert.equal(isRetryableRequest(method, path), false, `${method} ${path}`);
});
