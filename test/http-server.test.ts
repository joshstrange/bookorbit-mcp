import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createServer, request } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { BookOrbitClient } from "../src/bookorbit-client.js";
import { BookService } from "../src/book-service.js";
import { BookCache } from "../src/cache.js";
import { registerTools } from "../src/tools.js";
import { buildServer } from "../src/build-server.js";
import { createMcpHttpHandler } from "../src/http-server.js";
import { SessionStore, type StoredSession } from "../src/session-store.js";

const searchResult = {
  id: 1,
  title: "Synthetic Book",
  seriesName: null,
  authors: ["Synthetic Author"],
  libraryId: 1,
  libraryName: "Synthetic",
  updatedAt: null,
  formats: ["epub"],
};

const credentials = {
  accessToken: "synthetic-access",
  refreshToken: "synthetic-refresh",
  accessTokenExpiresAt: "2099-01-01T00:00:00.000Z",
  refreshTokenExpiresAt: "2099-02-01T00:00:00.000Z",
  sessionId: 1,
  user: { id: 12 },
};

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    headers: { "content-type": "application/json" },
  });
}

/** A fake BookOrbit upstream that counts password logins. */
function fakeUpstream() {
  const stats = { logins: 0, searches: 0 };
  const fetchImpl = (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    if (url.pathname === "/api/v1/auth/login") {
      stats.logins++;
      // Resolve late so concurrent callers overlap on the in-flight login.
      await new Promise((resolve) => setTimeout(resolve, 20));
      return json(credentials);
    }
    if (url.pathname === "/api/v1/books/search") {
      stats.searches++;
      return json([searchResult]);
    }
    throw new Error(`Unexpected upstream request: ${url.pathname}`);
  }) as typeof fetch;
  return { stats, fetchImpl };
}

async function startHttp(
  t: TestContext,
  allowedHosts?: string[],
  options?: { readOnly?: boolean },
) {
  const dir = await mkdtemp(join(tmpdir(), "bookorbit-http-"));
  const upstream = fakeUpstream();
  const client = new BookOrbitClient({
    baseUrl: "https://synthetic.invalid",
    username: "synthetic-user",
    password: "synthetic-password",
    fetchImpl: upstream.fetchImpl,
  });
  const service = new BookService(client, new BookCache(dir));
  const server = createServer(
    createMcpHttpHandler(() => buildServer(client, service, options), { allowedHosts }),
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const base = `http://127.0.0.1:${port}`;
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  });
  return { base, upstream, client, service };
}

async function connectClient(t: TestContext, base: string): Promise<Client> {
  const mcp = new Client({ name: "http-test-client", version: "1" });
  await mcp.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`)));
  t.after(() => mcp.close());
  return mcp;
}

async function stdioToolNames(client: BookOrbitClient, service: BookService) {
  const server = new McpServer({ name: "reference", version: "0" });
  registerTools(server, client, service);
  const mcp = new Client({ name: "reference-client", version: "1" });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  await mcp.connect(clientSide);
  const { tools } = await mcp.listTools();
  await mcp.close();
  await server.close();
  return tools.map((tool) => tool.name);
}

test("initialize then tools/list over HTTP lists the same tools as stdio", async (t) => {
  const { base, client, service } = await startHttp(t);
  const mcp = await connectClient(t, base);
  assert.equal(mcp.getServerVersion()?.name, "bookorbit-mcp");
  const { tools } = await mcp.listTools();
  const expected = await stdioToolNames(client, service);
  assert.ok(expected.length > 0);
  assert.deepEqual(
    tools.map((tool) => tool.name),
    expected,
  );
});

test("read-only HTTP mode lists no write tool", async (t) => {
  const { base, client, service } = await startHttp(t, undefined, { readOnly: true });
  const mcp = await connectClient(t, base);
  const { tools } = await mcp.listTools();
  const all = await stdioToolNames(client, service);
  assert.ok(tools.length > 0 && tools.length < all.length);
  for (const tool of tools) {
    assert.equal(tool.annotations?.readOnlyHint, true, tool.name);
    assert.doesNotMatch(tool.description ?? "", /^WRITE:/, tool.name);
  }
  assert.ok(!tools.some((tool) => tool.name === "request_book"));
  assert.doesNotMatch(mcp.getInstructions() ?? "", /WRITE|request_book/);
});

test("two concurrent tool calls share one BookOrbit login", async (t) => {
  const { base, upstream } = await startHttp(t);
  const mcp = await connectClient(t, base);
  const results = await Promise.all([
    mcp.callTool({ name: "search_books", arguments: { query: "one" } }),
    mcp.callTool({ name: "search_books", arguments: { query: "two" } }),
  ]);
  for (const result of results) assert.notEqual(result.isError, true);
  assert.equal(upstream.stats.searches, 2);
  assert.equal(upstream.stats.logins, 1);
});

test("GET /mcp is 405", async (t) => {
  const { base } = await startHttp(t);
  const res = await fetch(`${base}/mcp`, {
    headers: { accept: "text/event-stream" },
  });
  assert.equal(res.status, 405);
  const body = await res.json();
  assert.equal(body.jsonrpc, "2.0");
  assert.equal(typeof body.error.code, "number");
  const del = await fetch(`${base}/mcp`, { method: "DELETE" });
  assert.equal(del.status, 405);
  assert.equal((await del.json()).jsonrpc, "2.0");
});

test('GET /health is 200 {"ok":true}', async (t) => {
  const { base } = await startHttp(t);
  const res = await fetch(`${base}/health`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type") ?? "", /application\/json/);
  assert.deepEqual(await res.json(), { ok: true });
});

test("unknown path is 404", async (t) => {
  const { base } = await startHttp(t);
  const res = await fetch(`${base}/nope`);
  assert.equal(res.status, 404);
  await res.arrayBuffer();
});

test("a 5 MiB body is 413", async (t) => {
  const { base } = await startHttp(t);
  const res = await fetch(`${base}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "x" }).padEnd(
      5 * 1024 * 1024,
      " ",
    ),
  });
  assert.equal(res.status, 413);
  const body = await res.json();
  assert.equal(body.jsonrpc, "2.0");
});

test("a throw while building the per-request server is a 500, and the process keeps serving", async (t) => {
  let builds = 0;
  const server = createServer(
    createMcpHttpHandler(() => {
      builds++;
      throw new Error("synthetic build failure");
    }),
  );
  const errors = t.mock.method(console, "error", () => undefined);
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => unhandled.push(reason);
  process.on("unhandledRejection", onUnhandled);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    process.off("unhandledRejection", onUnhandled);
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  const { port } = server.address() as AddressInfo;
  const res = await fetch(`http://127.0.0.1:${port}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    signal: AbortSignal.timeout(2000),
  });
  assert.equal(res.status, 500);
  assert.equal((await res.json()).error.code, -32603);
  assert.equal(builds, 1);
  assert.deepEqual(
    errors.mock.calls.map((call) => call.arguments),
    [["MCP HTTP request failed: synthetic build failure"]],
  );
  const health = await fetch(`http://127.0.0.1:${port}/health`);
  assert.equal(health.status, 200);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(unhandled, []);
});

test("a chunked body over 4 MiB is 413 and the connection is closed", async (t) => {
  const { base } = await startHttp(t);
  const chunk = new Uint8Array(1024 * 1024).fill(32);
  let sent = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent++ < 5) controller.enqueue(chunk);
      else controller.close();
    },
  });
  const res = await fetch(`${base}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body,
    duplex: "half",
  } as RequestInit);
  assert.equal(res.status, 413);
  assert.equal(res.headers.get("connection"), "close");
  assert.equal((await res.json()).jsonrpc, "2.0");
});

/** A raw request, so Origin and Host can be set exactly as a browser or gateway would. */
function rawRequest(
  base: string,
  path: string,
  method: string,
  headers: Record<string, string>,
  body?: string,
): Promise<{ status: number; body: string }> {
  const url = new URL(path, base);
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: url.hostname,
        port: url.port,
        path: url.pathname,
        method,
        headers: {
          ...(body ? { "content-type": "application/json" } : {}),
          accept: "application/json, text/event-stream",
          ...headers,
        },
      },
      (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => (text += chunk));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: text }));
      },
    );
    req.on("error", reject);
    req.end(body);
  });
}

const listRequest = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" });

test("any /mcp request with an Origin header is 403 with a JSON-RPC error", async (t) => {
  const { base, upstream } = await startHttp(t);
  for (const method of ["POST", "GET", "DELETE"]) {
    const res = await rawRequest(
      base,
      "/mcp",
      method,
      { origin: "https://attacker.example" },
      method === "POST" ? listRequest : undefined,
    );
    assert.equal(res.status, 403, method);
    const body = JSON.parse(res.body);
    assert.equal(body.jsonrpc, "2.0");
    assert.equal(body.id, null);
    assert.equal(typeof body.error.code, "number");
    assert.match(body.error.message, /Origin/);
  }
  // Even the opaque "null" origin a sandboxed page sends is refused.
  const opaque = await rawRequest(base, "/mcp", "POST", { origin: "null" }, listRequest);
  assert.equal(opaque.status, 403);
  assert.equal(upstream.stats.logins, 0);
});

test("without MCP_ALLOWED_HOSTS any Host is accepted", async (t) => {
  const { base } = await startHttp(t);
  const res = await rawRequest(
    base,
    "/mcp",
    "POST",
    { host: "anything.example:1234" },
    listRequest,
  );
  assert.equal(res.status, 200);
  assert.ok(JSON.parse(res.body).result.tools.length > 0);
});

test("with allowed hosts, a /mcp request whose Host is not listed is 403", async (t) => {
  const { base } = await startHttp(t, ["bookorbit-mcp:8000", "LocalHost"]);
  const allowed = await rawRequest(
    base,
    "/mcp",
    "POST",
    { host: "bookorbit-mcp:8000" },
    listRequest,
  );
  assert.equal(allowed.status, 200);
  // A listed name without a port matches any port; matching ignores case.
  const anyPort = await rawRequest(
    base,
    "/mcp",
    "POST",
    { host: "localhost:9999" },
    listRequest,
  );
  assert.equal(anyPort.status, 200);
  for (const host of ["bookorbit-mcp:8001", "bookorbit-mcp", "evil.example:8000"]) {
    const res = await rawRequest(base, "/mcp", "POST", { host }, listRequest);
    assert.equal(res.status, 403, host);
    const body = JSON.parse(res.body);
    assert.equal(body.jsonrpc, "2.0");
    assert.match(body.error.message, /Host/);
  }
  const get = await rawRequest(base, "/mcp", "GET", { host: "evil.example" });
  assert.equal(get.status, 403);
});

test("/health is exempt from the Origin and Host checks", async (t) => {
  const { base } = await startHttp(t, ["bookorbit-mcp:8000"]);
  const res = await rawRequest(base, "/health", "GET", {
    host: "127.0.0.1:8000",
    origin: "https://attacker.example",
  });
  assert.equal(res.status, 200);
  assert.deepEqual(JSON.parse(res.body), { ok: true });
});

test("in HTTP mode, concurrent calls with an expired SSO session refresh once and save once", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "bookorbit-http-sso-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const stats = { refreshes: 0, saves: 0 };
  class CountingStore extends SessionStore {
    override async save(session: StoredSession) {
      stats.saves++;
      await super.save(session);
    }
  }
  const session: StoredSession = {
    version: 1,
    baseUrl: "https://synthetic.invalid",
    userId: 12,
    username: "synthetic-user",
    sessionId: 1,
    accessToken: "synthetic-stale",
    accessTokenExpiresAt: "2020-01-01T00:00:00.000Z",
    refreshToken: "synthetic-sso-refresh",
    refreshTokenExpiresAt: "2099-02-01T00:00:00.000Z",
    savedAt: "2026-11-27T00:00:00.000Z",
  };
  const store = new CountingStore(join(dir, "sso-session.json"));
  await store.save(session);
  stats.saves = 0;
  const fetchImpl = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input));
    if (url.pathname === "/api/v1/auth/refresh") {
      stats.refreshes++;
      await new Promise((resolve) => setTimeout(resolve, 20));
      return json({ ...credentials, user: undefined });
    }
    assert.equal(
      new Headers(init.headers).get("authorization"),
      "Bearer synthetic-access",
    );
    if (url.pathname === "/api/v1/books/search") return json([searchResult]);
    throw new Error(`Unexpected upstream request: ${url.pathname}`);
  }) as typeof fetch;
  const client = new BookOrbitClient({
    baseUrl: "https://synthetic.invalid",
    session,
    sessionStore: store,
    fetchImpl,
  });
  const service = new BookService(client, new BookCache(dir));
  const server = createServer(createMcpHttpHandler(() => buildServer(client, service)));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  const { port } = server.address() as AddressInfo;
  const mcp = await connectClient(t, `http://127.0.0.1:${port}`);
  const results = await Promise.all(
    ["one", "two", "three"].map((query) =>
      mcp.callTool({ name: "search_books", arguments: { query } }),
    ),
  );
  for (const result of results) assert.notEqual(result.isError, true);
  assert.deepEqual(stats, { refreshes: 1, saves: 1 });
  assert.equal((await store.read()).status, "ok");
});
