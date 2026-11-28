import { test } from "node:test";
import assert from "node:assert/strict";
import { BookOrbitClient, isRetryableRequest } from "../src/bookorbit-client.js";
import { json, recordingClient, tools } from "./helpers.js";

const noContent = () => new Response(null, { status: 204 });
const PATH = "/books/bulk-set-status";

test("set_read_status posts de-duplicated bookIds, the status and dates, and no selection query", async () => {
  const { client, requests } = recordingClient(noContent);
  const { call } = tools(client);
  const { data } = await call("set_read_status", {
    bookIds: [101, 102, 101],
    status: "read",
    startedAt: "2026-11-01",
    finishedAt: "2026-11-20",
  });
  assert.deepEqual(requests, [
    {
      method: "POST",
      path: PATH,
      body: {
        bookIds: [101, 102],
        status: "read",
        startedAt: "2026-11-01",
        finishedAt: "2026-11-20",
      },
    },
  ]);
  assert.equal(data.httpStatus, 204);
  assert.deepEqual(data.bookIds, [101, 102]);
  assert.equal(data.status, "read");
  assert.match(data.note, /no per-book result/i);
  assert.match(data.note, /get_book/);

  await call("set_read_status", { bookIds: [7], status: "unread" });
  assert.deepEqual(requests[1].body, { bookIds: [7], status: "unread" });
  await call("set_read_status", { bookIds: [7], status: "read", startedAt: null });
  assert.deepEqual(requests[2].body, { bookIds: [7], status: "read", startedAt: null });
});

test("set_read_status validates ids, status and dates before sending anything", async () => {
  const { client, requests } = recordingClient(noContent);
  const { call } = tools(client);
  const ids = Array.from({ length: 51 }, (_, index) => index + 1);
  for (const args of [
    { bookIds: ids, status: "read" },
    { bookIds: [], status: "read" },
    { bookIds: [0], status: "read" },
    { bookIds: [1], status: "finished" },
    { bookIds: [1], status: "read", finishedAt: "2026-02-30" },
    { bookIds: [1], status: "read", finishedAt: "2026-11-20T10:00:00Z" },
    { bookIds: [1], status: "read", finishedAt: "20 Nov 2026" },
  ])
    await assert.rejects(call("set_read_status", args), JSON.stringify(args));

  for (const [args, message] of [
    [
      { bookIds: [1], status: "read", startedAt: "2026-11-20", finishedAt: "2026-11-01" },
      /startedAt.*after.*finishedAt/,
    ],
    [{ bookIds: [1], status: "reading", finishedAt: "2026-11-01" }, /finishedAt/],
    [{ bookIds: [1], status: "on_hold", finishedAt: "2026-11-01" }, /finishedAt/],
    [{ bookIds: [1], status: "unread", startedAt: "2026-11-01" }, /no dates/],
    [{ bookIds: [1], status: "want_to_read", finishedAt: "2026-11-01" }, /no dates/],
  ] as const) {
    const out = await call("set_read_status", args);
    assert.equal(out.result.isError, true);
    assert.match(out.text, message);
    assert.doesNotMatch(out.text, /may already have changed/);
  }
  assert.equal(requests.length, 0);
});

test("set_read_status errors say the write is not atomic and are never retried", async () => {
  const { client, requests } = recordingClient(() =>
    json(
      {
        statusCode: 400,
        message: "endedOn must be on or after startedOn",
        errorCode: "READING_DATES_INVALID_ORDER",
      },
      400,
    ),
  );
  const { call } = tools(client);
  const out = await call("set_read_status", { bookIds: [1, 2], status: "abandoned" });
  assert.equal(out.result.isError, true);
  assert.match(out.text, /BookOrbit error \(400\) on \/books\/bulk-set-status/);
  assert.match(out.text, /READING_DATES_INVALID_ORDER/);
  assert.match(out.text, /Hint: .*startedAt/);
  assert.match(out.text, /not atomic.*may already have changed/);
  assert.match(out.text, /get_book or get_reading_attempts/);
  assert.match(out.text, /instead of retrying/);
  assert.equal(requests.length, 1);
});

test("refusals BookOrbit makes before writing say no book changed", async () => {
  for (const [status, body] of [
    [404, { message: "One or more books were not found" }],
    [403, { message: "No access to this library" }],
    [
      400,
      {
        message: "finishedAt cannot be in the future",
        errorCode: "READING_DATE_FINISHED_IN_FUTURE",
      },
    ],
    [403, { message: "Demo-restricted account cannot perform bulk edits" }],
  ] as const) {
    const { client, requests } = recordingClient(() => json(body, status));
    const { call } = tools(client);
    const out = await call("set_read_status", { bookIds: [1], status: "read" });
    assert.equal(out.result.isError, true);
    assert.match(out.text, /Hint: /, body.message);
    assert.match(out.text, /no book should have changed/, body.message);
    assert.doesNotMatch(out.text, /may already have changed/, body.message);
    assert.equal(requests.length, 1);
  }
});

test("a gateway error or lost response on set_read_status is reported as unconfirmed, once", async (t) => {
  t.mock.method(console, "error", () => undefined);
  assert.equal(isRetryableRequest("POST", PATH), false);
  for (const reply of [502, 503, 504, "network"] as const) {
    const { client, requests } = recordingClient(() => {
      if (reply === "network") throw new TypeError("connection lost");
      return json({ message: "gateway" }, reply);
    });
    const { call } = tools(client);
    const out = await call("set_read_status", { bookIds: [1], status: "read" });
    assert.equal(out.result.isError, true, String(reply));
    assert.match(out.text, /Could not confirm/, String(reply));
    assert.match(out.text, /may already have changed/, String(reply));
    assert.equal(requests.length, 1, String(reply));
  }
});

test("a read-only API key gets the write-access hint on set_read_status", async () => {
  const { client } = recordingClient(() =>
    json({ message: "API key is read-only", errorCode: "API_KEY_READ_ONLY" }, 403),
  );
  const { call } = tools(client);
  const out = await call("set_read_status", { bookIds: [1], status: "read" });
  assert.match(out.text, /Hint: .*read-only.*write access/);
});

test("set_read_status is annotated as a destructive, idempotent, closed-world write", () => {
  const { configs } = tools(recordingClient(noContent).client);
  const config = configs.get("set_read_status")!;
  assert.deepEqual(config.annotations, {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: false,
  });
  const description = config.description ?? "";
  assert.match(description, /^WRITE:/);
  assert.match(description, /abandoned/);
  assert.match(description, /rewrites/);
  assert.match(description, /reread/);
  assert.match(description, /sessions/);
  assert.match(description, /not atomic/);
  assert.match(description, /50/);
});

test("a login failure before set_read_status is sent does not claim books may have changed", async () => {
  const paths: string[] = [];
  const client = new BookOrbitClient({
    baseUrl: "https://bookorbit.invalid",
    username: "synthetic-user",
    password: "synthetic-password",
    retryDelayMs: 0,
    fetchImpl: (async (input: string | URL | Request) => {
      paths.push(new URL(String(input)).pathname.replace("/api/v1", ""));
      return json({ statusCode: 503, message: "Service Unavailable" }, 503);
    }) as typeof fetch,
  });
  const { call } = tools(client);
  const out = await call("set_read_status", { bookIds: [1], status: "read" });
  assert.equal(out.result.isError, true);
  assert.match(out.text, /\/auth\/login/);
  assert.doesNotMatch(out.text, /may already have changed/);
  assert.ok(!paths.includes(PATH), "the write must not be sent");
});

const loginCredentials = {
  accessToken: "synthetic-access",
  refreshToken: "synthetic-refresh",
  accessTokenExpiresAt: "2099-01-01T00:00:00.000Z",
  refreshTokenExpiresAt: "2099-02-01T00:00:00.000Z",
  sessionId: 1,
  user: { id: 12 },
};

test("a write refused with 401 whose re-login fails is reported as not applied", async () => {
  const paths: string[] = [];
  const client = new BookOrbitClient({
    baseUrl: "https://bookorbit.invalid",
    username: "synthetic-user",
    password: "synthetic-password",
    retryDelayMs: 0,
    fetchImpl: (async (input: string | URL | Request) => {
      const path = new URL(String(input)).pathname.replace("/api/v1", "");
      paths.push(path);
      if (path === "/auth/login") return json(loginCredentials);
      if (path === "/auth/refresh") return json({ message: "down" }, 503);
      return json({ statusCode: 401, message: "Unauthorized" }, 401);
    }) as typeof fetch,
  });
  const { call } = tools(client);
  const out = await call("set_read_status", { bookIds: [1], status: "read" });
  assert.equal(out.result.isError, true);
  assert.match(out.text, /not applied/i);
  assert.doesNotMatch(out.text, /may or may not|may already have changed/);
  assert.equal(paths.filter((path) => path === PATH).length, 1);
});

test("a DTO validation 400 without an errorCode says no book changed", async () => {
  const { client } = recordingClient(() =>
    json({ statusCode: 400, message: "bookIds must be an array" }, 400),
  );
  const { call } = tools(client);
  const out = await call("set_read_status", { bookIds: [1], status: "read" });
  assert.equal(out.result.isError, true);
  assert.match(out.text, /no book should have changed/);
  assert.doesNotMatch(out.text, /may already have changed/);
});
