import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import {
  BookOrbitClient,
  RESPONSE_LIMITS,
  ResponseTooLargeError,
  type ClientConfig,
} from "../src/bookorbit-client.js";

const LIMITS = { json: 1000, resource: 4000 };

/** A body served in 100-byte chunks on demand, counting how many were pulled. */
function chunked(totalBytes: number, headers: Record<string, string> = {}) {
  const state = { pulled: 0 };
  const chunk = new TextEncoder().encode(" ".repeat(100));
  const body = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        if (state.pulled * 100 >= totalBytes) return controller.close();
        state.pulled++;
        controller.enqueue(chunk);
      },
    },
    { highWaterMark: 0 },
  );
  return { response: new Response(body, { headers }), state };
}

function client(
  handler: (url: URL, init: RequestInit) => Response | Promise<Response>,
  extra: Partial<ClientConfig> = {},
) {
  const calls: Array<{ path: string; redirect: RequestRedirect | undefined }> = [];
  const api = new BookOrbitClient({
    baseUrl: "https://bookorbit.invalid",
    token: "synthetic-session",
    retryDelayMs: 0,
    responseLimits: LIMITS,
    fetchImpl: (async (input: string | URL | Request, init: RequestInit = {}) => {
      const url = new URL(String(input));
      calls.push({ path: url.pathname.replace("/api/v1", ""), redirect: init.redirect });
      return handler(url, init);
    }) as typeof fetch,
    ...extra,
  });
  return { api, calls };
}

test("response limits default to 16 MiB for JSON and 32 MiB for EPUB files and images", () => {
  assert.deepEqual(RESPONSE_LIMITS, {
    json: 16 * 1024 * 1024,
    resource: 32 * 1024 * 1024,
  });
});

test("a JSON response is cut off while streaming once it passes the limit", async () => {
  const body = chunked(100_000);
  const { api } = client(() => body.response);
  await assert.rejects(
    api.getBook(1),
    /BookOrbit response from \/books\/1 is larger than the 1000-byte limit/,
  );
  assert.ok(body.state.pulled < 20, `pulled ${body.state.pulled} chunks of 1000`);
});

test("a declared Content-Length over the limit is refused before reading", async () => {
  const body = chunked(100_000, { "content-length": "100000" });
  const { api } = client(() => body.response);
  await assert.rejects(api.getBook(1), /larger than the 1000-byte limit/);
  assert.equal(body.state.pulled, 0);
});

test("EPUB spine files and images use the larger resource limit", async () => {
  const { api } = client(() => chunked(3000).response);
  assert.equal((await api.getEpubFile(1, "OPS/a.xhtml")).length, 3000);
  assert.equal((await api.getBookCover(1, "full")).data.length, 3000);
  assert.equal((await api.getAuthorImage(1, "thumbnail")).data.length, 3000);
  const { api: over } = client(() => chunked(5000).response);
  await assert.rejects(
    over.getEpubFile(1, "OPS/a.xhtml"),
    /\/epub\/1\/file\/OPS\/a\.xhtml is larger than the 4000-byte limit/,
  );
  await assert.rejects(over.getBookCover(1, "full"), /4000-byte limit/);
});

test("a too-large response is not retried", async () => {
  const { api, calls } = client(() => chunked(5000).response);
  await assert.rejects(api.getBook(1), /limit/);
  assert.equal(calls.length, 1);
});

test("responses within the limit, including empty ones, still parse", async () => {
  const { api } = client(() => new Response("[]"));
  assert.deepEqual(await api.listLibraries(), []);
  const { api: writer } = client(() => new Response(null, { status: 204 }));
  assert.deepEqual(await writer.deleteCollection(3), { httpStatus: 204 });
});

const redirectError = () =>
  Object.assign(new TypeError("fetch failed"), {
    cause: new Error("unexpected redirect"),
  });
const REDIRECT_MESSAGE =
  /BookOrbit redirected \/books\/1; set BOOKORBIT_URL to the final https URL/;

test("every upstream request refuses redirects instead of following them", async () => {
  const { api, calls } = client(() => {
    throw redirectError();
  });
  await assert.rejects(api.getBook(1), REDIRECT_MESSAGE);
  assert.equal(calls.length, 1, "a redirect is not retried like a network error");
  assert.deepEqual(
    calls.map((call) => call.redirect),
    ["error"],
  );
});

test("a 3xx from a fetch that does not follow redirects is the same error", async () => {
  const { api } = client(
    () => new Response(null, { status: 302, headers: { location: "https://x.invalid" } }),
  );
  await assert.rejects(api.getBook(1), REDIRECT_MESSAGE);
});

test("login, health and refusal-to-redirect cover the unauthenticated requests too", async () => {
  const { api, calls } = client(
    () => {
      throw redirectError();
    },
    { token: undefined, username: "synthetic", password: "synthetic" },
  );
  await assert.rejects(api.getBook(1), /BookOrbit redirected \/auth\/login/);
  await assert.rejects(api.getHealth(), /BookOrbit redirected \/health/);
  assert.ok(calls.every((call) => call.redirect === "error"));
});

async function localServer(t: TestContext, handler: Parameters<typeof createServer>[1]) {
  const server = createServer(handler);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return `http://127.0.0.1:${address.port}`;
}

test("Node's fetch: a real redirect is refused with the BOOKORBIT_URL hint", async (t) => {
  let hits = 0;
  const baseUrl = await localServer(t, (_req, res) => {
    hits++;
    res.writeHead(301, { location: "https://bookorbit.invalid/api/v1/books/1" });
    res.end();
  });
  const api = new BookOrbitClient({ baseUrl, token: "synthetic-session" });
  await assert.rejects(api.getBook(1), REDIRECT_MESSAGE);
  assert.equal(hits, 1);
});

test("Node's fetch: a streamed SSE body passes through the size guard", async (t) => {
  const baseUrl = await localServer(t, (_req, res) => {
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(": comment\n\n");
    res.end();
  });
  const api = new BookOrbitClient({ baseUrl, token: "synthetic-session" });
  const res = await (
    api as unknown as { authFetch(path: string): Promise<Response> }
  ).authFetch("/metadata-fetch/stream");
  assert.equal(res.headers.get("content-type"), "text/event-stream");
  assert.equal(await res.text(), ": comment\n\n");
});

test("book file content comes from the reader serve route, capped by the caller's limit", async () => {
  const bytes = new Uint8Array([37, 80, 68, 70, 45, 1, 2, 3]);
  const { api, calls } = client(() => new Response(bytes));
  assert.deepEqual(await api.getBookFileContent(77, 100), bytes);
  assert.deepEqual(
    calls.map((call) => call.path),
    ["/books/files/77/serve"],
  );
  const big = chunked(100_000);
  const { api: capped } = client(() => big.response);
  await assert.rejects(capped.getBookFileContent(77, 50_000), ResponseTooLargeError);
  assert.ok(big.state.pulled < 1000, "the body stops being read at the cap");
  const declared = client(
    () => new Response("x", { headers: { "content-length": "999" } }),
  );
  await assert.rejects(declared.api.getBookFileContent(77, 998), ResponseTooLargeError);
});
