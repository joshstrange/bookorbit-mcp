import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { BookOrbitClient, UpstreamNetworkError } from "../src/bookorbit-client.js";
import { errorText } from "../src/tool-utils.js";
import { json, recordingClient, reset, stderrLines, tools } from "./helpers.js";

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
