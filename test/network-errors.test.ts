import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BookOrbitClient, UpstreamNetworkError } from "../src/bookorbit-client.js";
import { SessionStore } from "../src/session-store.js";
import { errorText } from "../src/tool-utils.js";
import { json, recordingClient, reset, stderrLines, tools } from "./helpers.js";
import { syntheticSession } from "./session-fixture.js";

const page = { items: [], total: 0, page: 0, size: 25 };

test("a read's network failure names the request and the cause code, with a hint", async (t) => {
  const lines = stderrLines(t);
  const { client, requests } = recordingClient(() => {
    throw reset();
  });
  const out = await tools(client).call("get_book", { bookId: 105 });
  assert.equal(out.result.isError, true);
  assert.match(out.text, /^Error: No response from BookOrbit for GET \/books\/105: /);
  assert.match(out.text, /ECONNRESET/);
  assert.match(out.text, /\nHint: The connection to BookOrbit was closed/);
  assert.equal(requests.length, 2, "a GET is still retried once");
  assert.equal(lines().length, 2, "one stderr line per failed request");
});

test("the cause code is found on a plain cause object, an AggregateError, or a nested cause", async () => {
  const shapes: Array<[unknown, string]> = [
    [{ code: "ECONNRESET" }, "ECONNRESET"],
    [{ cause: { code: "UND_ERR_SOCKET" } }, "UND_ERR_SOCKET"],
    [
      new AggregateError([Object.assign(new Error("x"), { code: "ECONNREFUSED" })]),
      "ECONNREFUSED",
    ],
    [new Error("bad port"), "bad port"],
  ];
  for (const [cause, expected] of shapes) {
    const error = new UpstreamNetworkError(
      "GET",
      "/books/1",
      new TypeError("fetch failed", { cause }),
    );
    assert.equal(error.detail, expected);
    assert.match(error.message, new RegExp(`\\(${expected}\\)`));
  }
});

test("a 30-second timeout is a network failure too, named as one", async (t) => {
  const lines = stderrLines(t);
  const { client } = recordingClient(() => {
    throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
  });
  const out = await tools(client).call("get_book", { bookId: 1 });
  assert.match(
    out.text,
    /No response from BookOrbit for GET \/books\/1 within 30 s \(timed out\)/,
  );
  assert.match(out.text, /\nHint: BookOrbit did not answer within 30 s/);
  assert.match(lines()[0], /GET \/books\/1 .*timed out/);
});

test("each failed request logs one line: method, path without the query, cause; never headers or bodies", async (t) => {
  const lines = stderrLines(t);
  const client = new BookOrbitClient({
    baseUrl: "https://bookorbit.invalid",
    token: "synthetic-secret-token",
    retryDelayMs: 0,
    fetchImpl: (async () => {
      throw reset("UND_ERR_SOCKET");
    }) as typeof fetch,
  });
  await assert.rejects(client.searchBooks("private search words"));
  await assert.rejects(client.queryBooks({}));
  await assert.rejects(client.createCollection({ name: "private name" }));
  assert.deepEqual(lines(), [
    "bookorbit-mcp: GET /books/search got no response from BookOrbit (UND_ERR_SOCKET).",
    "bookorbit-mcp: GET /books/search got no response from BookOrbit (UND_ERR_SOCKET).",
    "bookorbit-mcp: POST /books/query got no response from BookOrbit (UND_ERR_SOCKET).",
    "bookorbit-mcp: POST /books/query got no response from BookOrbit (UND_ERR_SOCKET).",
    "bookorbit-mcp: POST /collections got no response from BookOrbit (UND_ERR_SOCKET).",
  ]);
  assert.doesNotMatch(lines().join("\n"), /private|secret|Bearer/);
});

test("an HTTP error status is not logged as a network failure", async (t) => {
  const lines = stderrLines(t);
  const { client } = recordingClient(() => json({ message: "gone" }, 404));
  await assert.rejects(client.getBook(1));
  assert.deepEqual(lines(), []);
});

/** Every sendWrite tool, its arguments and the read its unconfirmed note must name. */
const WRITES: Array<[string, Record<string, unknown>, RegExp]> = [
  ["set_read_status", { bookIds: [1], status: "read" }, /get_book|get_reading_attempts/],
  ["set_rating", { bookIds: [1], rating: 4 }, /get_book/],
  ["create_collection", { name: "Synthetic" }, /list_collections/],
  ["update_collection", { collectionId: 3, name: "Renamed" }, /get_collection/],
  ["delete_collection", { collectionId: 3 }, /list_collections/],
  ["add_books_to_collection", { collectionId: 3, bookIds: [1] }, /get_collection_books/],
  [
    "remove_books_from_collection",
    { collectionId: 3, bookIds: [1] },
    /get_collection_books/,
  ],
];

test("a network failure while sending a write: not confirmed, the cause code, a hint and the read to check", async (t) => {
  stderrLines(t);
  for (const [name, args, check] of WRITES) {
    const { client, requests } = recordingClient(() => {
      throw reset();
    });
    const out = await tools(client).call(name, args);
    assert.equal(out.result.isError, true, name);
    assert.match(
      out.text,
      /Could not confirm .*; BookOrbit may or may not have applied it/,
      name,
    );
    assert.match(out.text, /ECONNRESET/, name);
    assert.match(out.text, /\nHint: The connection to BookOrbit was closed/, name);
    assert.match(out.text, check, name);
    assert.doesNotMatch(out.text, /was not sent/, name);
    assert.equal(requests.length, 1, `${name} is never retried`);
  }
});

/** Failures before any byte of the request is written: no connection, no DNS answer, a refused certificate. */
const NOT_SENT_CODES = [
  "ECONNREFUSED",
  "ENOTFOUND",
  "EAI_AGAIN",
  "UND_ERR_CONNECT_TIMEOUT",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "CERT_HAS_EXPIRED",
  "ERR_TLS_CERT_ALTNAME_INVALID",
];
/** Failures that can come after the request, or part of it, was written. */
const UNCONFIRMED: Array<[string, () => unknown]> = [
  ...["ECONNRESET", "EPIPE", "UND_ERR_SOCKET", "UND_ERR_CLOSED", "ETIMEDOUT"].map(
    (code): [string, () => unknown] => [code, () => reset(code)],
  ),
  ["EHOSTUNREACH", () => reset("EHOSTUNREACH")],
  [
    "other side closed",
    () =>
      new TypeError("fetch failed", {
        cause: Object.assign(new Error("other side closed"), { code: "UND_ERR_SOCKET" }),
      }),
  ],
  ["no code", () => new TypeError("fetch failed", { cause: new Error("bad port") })],
  [
    "timeout",
    () => new DOMException("The operation was aborted due to timeout", "TimeoutError"),
  ],
];

test("a write that could not connect at all (refused, DNS, certificate): not sent, nothing changed", async (t) => {
  stderrLines(t);
  for (const code of NOT_SENT_CODES)
    for (const [name, args] of WRITES) {
      const { client, requests } = recordingClient(() => {
        throw reset(code);
      });
      const out = await tools(client).call(name, args);
      assert.equal(out.result.isError, true, `${name} ${code}`);
      assert.match(
        out.text,
        new RegExp(
          `^Error: The .* was not sent, so nothing changed: BookOrbit could not be reached \\(No response from BookOrbit for [A-Z]+ \\S+: fetch failed \\(${code}\\)\\)\\. Trying again is safe\\.`,
        ),
        `${name} ${code}`,
      );
      assert.doesNotMatch(
        out.text,
        /Could not confirm|may or may not/,
        `${name} ${code}`,
      );
      assert.equal(requests.length, 1, `${name} is never retried`);
    }
  // Node 24's dual-stack connect: an AggregateError that carries the code itself.
  const { client } = recordingClient(() => {
    throw new TypeError("fetch failed", {
      cause: Object.assign(new AggregateError([new Error("a"), new Error("b")]), {
        code: "ECONNREFUSED",
      }),
    });
  });
  const out = await tools(client).call("set_rating", { bookIds: [1], rating: 4 });
  assert.match(
    out.text,
    /was not sent, so nothing changed: BookOrbit could not be reached/,
  );
});

test("a write that may have been written (reset, closed, timed out, unknown): never 'not sent'", async (t) => {
  stderrLines(t);
  for (const [label, failure] of UNCONFIRMED)
    for (const [name, args] of WRITES) {
      const { client } = recordingClient(() => {
        throw failure();
      });
      const out = await tools(client).call(name, args);
      assert.match(
        out.text,
        /Could not confirm .*; BookOrbit may or may not have applied it/,
        `${name} ${label}`,
      );
      assert.doesNotMatch(out.text, /was not sent|nothing changed/, `${name} ${label}`);
    }
});

test("a write to a closed port, with real fetch: not sent, nothing changed", async (t) => {
  stderrLines(t);
  const server = http.createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  const client = new BookOrbitClient({
    baseUrl: `http://127.0.0.1:${port}`,
    token: "synthetic-session",
    retryDelayMs: 0,
  });
  const out = await tools(client).call("set_rating", { bookIds: [1], rating: 4 });
  assert.match(
    out.text,
    /^Error: The rating change was not sent, so nothing changed: BookOrbit could not be reached \(No response from BookOrbit for POST \/books\/bulk-set-rating: fetch failed \(ECONNREFUSED\)\)\. Trying again is safe\./,
  );
  assert.match(out.text, /\nHint: Nothing accepted the connection/);
});

test("a network failure while authenticating before a write: not sent, nothing changed, the cause code", async (t) => {
  stderrLines(t);
  for (const [name, args] of WRITES) {
    const requests: string[] = [];
    const client = new BookOrbitClient({
      baseUrl: "https://bookorbit.invalid",
      username: "synthetic-user",
      password: "synthetic-password",
      retryDelayMs: 0,
      fetchImpl: (async (input: string | URL | Request, init: RequestInit = {}) => {
        requests.push(`${init.method ?? "GET"} ${new URL(String(input)).pathname}`);
        throw reset("ECONNREFUSED");
      }) as typeof fetch,
    });
    const out = await tools(client).call(name, args);
    assert.equal(out.result.isError, true, name);
    assert.match(
      out.text,
      /^Error: The .* was not sent, so nothing changed: signing in to BookOrbit failed first/,
      name,
    );
    assert.match(out.text, /POST \/auth\/login/, name);
    assert.match(out.text, /ECONNREFUSED/, name);
    assert.match(out.text, /\nHint: Nothing accepted the connection/, name);
    assert.doesNotMatch(out.text, /Could not confirm/, name);
    assert.deepEqual(requests, ["POST /api/v1/auth/login"], name);
  }
});

test("reads that fail before any write still retry once and then succeed", async (t) => {
  const lines = stderrLines(t);
  let first = true;
  const { client, requests } = recordingClient(() => {
    if (first) {
      first = false;
      throw reset();
    }
    return json(page);
  });
  assert.equal((await client.queryBooks({})).total, 0);
  assert.equal(requests.length, 2);
  assert.equal(lines().length, 1);
});

test("a BookOrbit that is down or restarting: real fetch, ECONNREFUSED, the delete not sent", async (t) => {
  const lines = stderrLines(t);
  // A port that was just listening and is now closed, as during a restart.
  const server = http.createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  const client = new BookOrbitClient({
    baseUrl: `http://127.0.0.1:${port}`,
    token: "synthetic-session",
    retryDelayMs: 0,
  });
  const out = await tools(client).call("delete_annotation", {
    bookId: 105,
    annotationId: 109,
  });
  assert.equal(out.result.isError, true);
  assert.match(
    out.text,
    /^Error: The annotation delete was not sent, so nothing changed: checking its marker failed first \(No response from BookOrbit for GET \/books\/105\/annotations: fetch failed \(ECONNREFUSED\)\)\. Trying again is safe\./,
  );
  assert.match(
    out.text,
    /\nHint: Nothing accepted the connection at BOOKORBIT_URL: .*restarting/,
  );
  assert.deepEqual(lines(), [
    "bookorbit-mcp: GET /books/105/annotations got no response from BookOrbit (ECONNREFUSED).",
    "bookorbit-mcp: GET /books/105/annotations got no response from BookOrbit (ECONNREFUSED).",
  ]);
});

test("a body cut off mid-read still names its socket error", () => {
  const cut = new TypeError("terminated", { cause: { code: "UND_ERR_SOCKET" } });
  assert.equal(errorText(cut), "Error: terminated (UND_ERR_SOCKET)");
});

test("an invalid-header error from fetch never carries the token into tool text or stderr", async (t) => {
  const lines = stderrLines(t);
  const { client } = recordingClient(() => {
    // undici's wording when a header value holds a CR, LF or NUL.
    throw new TypeError(
      'Headers.append: "Bearer synthetic-SECRET-token\nSECRET-tail" is an invalid header value.',
    );
  });
  const out = await tools(client).call("get_book", { bookId: 1 });
  assert.equal(out.result.isError, true);
  assert.match(out.text, /header value was invalid/);
  assert.doesNotMatch(out.text, /SECRET/);
  assert.ok(lines().length > 0);
  assert.doesNotMatch(lines().join("\n"), /SECRET/);
});

test("a raw fetch message is logged and shown without its query string or a token-like value", async (t) => {
  const lines = stderrLines(t);
  const messages = [
    "Failed to parse URL from https://bookorbit.invalid/api/v1/books/search?q=SECRETQUERY",
    "fetch failed with Bearer synthetic-SECRET-token",
    "fetch failed: eyJhbGciOiJIUzI1NiJ9.eyJTECRETsub.SECRETsig",
    `fetch failed: bok_${"SECRET".padEnd(49, "0")}`,
    "fetch failed: 0a1b2c3d4e5f6a7b8c9d0e1f2a3bSECRET4c5d6e7f",
  ];
  for (const message of messages) {
    const { client } = recordingClient(() => {
      throw new TypeError(message);
    });
    const out = await tools(client).call("get_book", { bookId: 1 });
    assert.doesNotMatch(out.text, /SECRET/, message);
    // The same text inside a cause with no code, as networkCause reports it.
    const nested = new UpstreamNetworkError(
      "GET",
      "/books/1",
      new TypeError("fetch failed", { cause: new Error(message) }),
    );
    assert.doesNotMatch(nested.detail, /SECRET/, message);
    assert.doesNotMatch(errorText(nested), /SECRET/, message);
  }
  assert.doesNotMatch(lines().join("\n"), /SECRET/);
});

test("a client token with a line break is never sent, and the refusal does not repeat it", async (t) => {
  const lines = stderrLines(t);
  let fetched = 0;
  const client = new BookOrbitClient({
    baseUrl: "https://bookorbit.invalid",
    token: "synthetic.jwt\nSECRETPART",
    retryDelayMs: 0,
    fetchImpl: (async () => {
      fetched++;
      return json({});
    }) as typeof fetch,
  });
  const out = await tools(client).call("get_book", { bookId: 1 });
  assert.equal(out.result.isError, true);
  assert.match(out.text, /cannot be sent in an HTTP header/);
  assert.doesNotMatch(out.text, /SECRETPART|synthetic\.jwt/);
  assert.doesNotMatch(lines().join("\n"), /SECRETPART/);
  assert.equal(fetched, 0);
});

test("errorText removes a quoted header value and a bearer credential from any error", () => {
  const leaked = new TypeError(
    'Headers.set: "Bearer synthetic.jwt\nSECRETPART" is an invalid header value.',
  );
  assert.equal(
    errorText(leaked),
    "Error: A request header value was invalid, so the request was not sent (the value is not shown).",
  );
});

test("an access token from BookOrbit that no header allows is refused, never sent or shown", async (t) => {
  stderrLines(t);
  const requests: string[] = [];
  const client = new BookOrbitClient({
    baseUrl: "https://bookorbit.invalid",
    username: "synthetic-user",
    password: "synthetic-password",
    retryDelayMs: 0,
    fetchImpl: (async (input: string | URL | Request) => {
      const path = new URL(String(input)).pathname;
      requests.push(path);
      return json({
        accessToken: "synthetic-access\r\nSECRETPART",
        refreshToken: "synthetic-refresh",
        accessTokenExpiresAt: "2099-01-01T00:00:00.000Z",
        refreshTokenExpiresAt: "2099-02-01T00:00:00.000Z",
        sessionId: 7,
        user: { id: 12, username: "synthetic-user" },
      });
    }) as typeof fetch,
  });
  const out = await tools(client).call("get_book", { bookId: 1 });
  assert.equal(out.result.isError, true);
  assert.match(out.text, /Invalid BookOrbit response from \/auth\/login: accessToken/);
  assert.doesNotMatch(out.text, /SECRETPART|synthetic-access/);
  assert.deepEqual(requests, ["/api/v1/auth/login"]);
});

test("real sockets: a write BookOrbit fully received before the connection dropped is not confirmed, never 'not sent'", async (t) => {
  const lines = stderrLines(t);
  const received: string[] = [];
  // Reads the whole request (as if it applied it), then drops the connection unanswered.
  const server = http.createServer((req) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      received.push(`${req.method} ${req.url} ${Buffer.concat(chunks).toString()}`);
      req.socket.destroy();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const { port } = server.address() as AddressInfo;
  const client = new BookOrbitClient({
    baseUrl: `http://127.0.0.1:${port}`,
    token: "synthetic-session",
    retryDelayMs: 0,
  });
  const writes: Array<[string, Record<string, unknown>, string, RegExp]> = [
    [
      "set_rating",
      { bookIds: [1], rating: 4 },
      'POST /api/v1/books/bulk-set-rating {"bookIds":[1],"rating":4}',
      /get_book/,
    ],
    [
      "update_collection",
      { collectionId: 3, name: "Renamed" },
      'PATCH /api/v1/collections/3 {"name":"Renamed"}',
      /get_collection/,
    ],
    [
      "delete_collection",
      { collectionId: 3 },
      "DELETE /api/v1/collections/3 ",
      /list_collections/,
    ],
  ];
  for (const [name, args, request, check] of writes) {
    received.length = 0;
    const out = await tools(client).call(name, args);
    assert.deepEqual(received, [request], `${name} reached the server once, in full`);
    assert.equal(out.result.isError, true, name);
    assert.match(
      out.text,
      /^Error: Could not confirm .*; BookOrbit may or may not have applied it \(No response from BookOrbit for [A-Z]+ \S+: fetch failed \((UND_ERR_SOCKET|ECONNRESET)\)\)/,
      name,
    );
    assert.match(out.text, /\nHint: The connection to BookOrbit was closed/, name);
    assert.match(out.text, check, name);
    assert.doesNotMatch(
      out.text,
      /was not sent|nothing changed|Trying again is safe/,
      name,
    );
  }
  assert.equal(lines().length, writes.length, "one stderr line each, never retried");
});

test("a sign-in that may have reached BookOrbit before a write: the write was not sent, the session may be renewed", async (t) => {
  stderrLines(t);
  for (const [name, args] of WRITES) {
    const client = new BookOrbitClient({
      baseUrl: "https://bookorbit.invalid",
      username: "synthetic-user",
      password: "synthetic-password",
      retryDelayMs: 0,
      fetchImpl: (async () => {
        throw reset("ECONNRESET");
      }) as typeof fetch,
    });
    const out = await tools(client).call(name, args);
    assert.match(
      out.text,
      /^Error: The .* was not sent: signing in to BookOrbit failed first \(No response from BookOrbit for POST \/auth\/login: fetch failed \(ECONNRESET\)\)\. Signing in may have renewed the session, but the write itself was never sent, so trying again is safe\./,
      name,
    );
    assert.doesNotMatch(out.text, /nothing changed|Could not confirm/, name);
  }
});

test("an SSO refresh whose answer was lost before a write: not sent, the file kept, and the next refresh is saved as usual", async (t) => {
  stderrLines(t);
  const dir = await mkdtemp(join(tmpdir(), "bookorbit-neterr-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = new SessionStore(join(dir, "sso-session.json"));
  const expired = syntheticSession({ accessTokenExpiresAt: "2020-01-01T00:00:00.000Z" });
  await store.save(expired);
  const sent: string[] = [];
  let refreshes = 0;
  const client = new BookOrbitClient({
    baseUrl: "https://bookorbit.invalid",
    session: expired,
    sessionStore: store,
    retryDelayMs: 0,
    fetchImpl: (async (input: string | URL | Request, init: RequestInit = {}) => {
      const path = new URL(String(input)).pathname.replace("/api/v1", "");
      sent.push(`${init.method ?? "GET"} ${path}`);
      if (path === "/auth/refresh") {
        // The first refresh is processed, but its answer is lost.
        if (++refreshes === 1) throw reset("ECONNRESET");
        assert.equal(JSON.parse(String(init.body)).refreshToken, "synthetic-refresh-1");
        return json({
          accessToken: "synthetic-access-2",
          refreshToken: "synthetic-refresh-2",
          accessTokenExpiresAt: "2099-01-01T00:00:00.000Z",
          refreshTokenExpiresAt: "2099-03-01T00:00:00.000Z",
          sessionId: 34,
        });
      }
      return new Response(null, { status: 204 });
    }) as typeof fetch,
  });
  const first = await tools(client).call("set_rating", { bookIds: [1], rating: 4 });
  assert.match(
    first.text,
    /^Error: The rating change was not sent: signing in to BookOrbit failed first \(No response from BookOrbit for POST \/auth\/refresh: fetch failed \(ECONNRESET\)\)\. Signing in may have renewed the session/,
  );
  assert.deepEqual(sent, ["POST /auth/refresh"]);
  const kept = await store.read();
  assert.equal(kept.status, "ok");
  assert.deepEqual(
    kept.status === "ok" && kept.session,
    expired,
    "kept as it was, not marked rejected",
  );

  const second = await tools(client).call("set_rating", { bookIds: [1], rating: 4 });
  assert.equal(second.result.isError, undefined, second.text);
  assert.deepEqual(sent, [
    "POST /auth/refresh",
    "POST /auth/refresh",
    "POST /books/bulk-set-rating",
  ]);
  const saved = await store.read();
  assert.equal(
    saved.status === "ok" && saved.session.refreshToken,
    "synthetic-refresh-2",
  );
  assert.equal(saved.status === "ok" && saved.session.rejectedAt, undefined);
});

test("a marker check whose sign-in may have reached BookOrbit says the session may be renewed", async (t) => {
  stderrLines(t);
  const client = new BookOrbitClient({
    baseUrl: "https://bookorbit.invalid",
    username: "synthetic-user",
    password: "synthetic-password",
    retryDelayMs: 0,
    fetchImpl: (async () => {
      throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
    }) as typeof fetch,
  });
  const out = await tools(client).call("delete_annotation", {
    bookId: 105,
    annotationId: 109,
  });
  assert.match(
    out.text,
    /^Error: The annotation delete was not sent: checking its marker failed first \(No response from BookOrbit for POST \/auth\/login within 30 s \(timed out\)\)\. Signing in may have renewed the session, but the write itself was never sent, so trying again is safe\./,
  );
});
