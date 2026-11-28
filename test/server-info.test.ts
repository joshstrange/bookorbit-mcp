import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { BookOrbitClient, type ClientConfig } from "../src/bookorbit-client.js";
import { BookService } from "../src/book-service.js";
import { BookCache } from "../src/cache.js";
import { buildServer, SERVER_NAME, SERVER_VERSION } from "../src/build-server.js";

// Synthetic and obviously fake: "bok_" plus 49 base62 characters, as the format requires.
const FAKE_KEY = `bok_${"SyntheticFakeKeyForTests".padEnd(49, "0")}`;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

const appInfo = {
  instanceId: "00000000-0000-4000-8000-000000000000",
  version: "v3.10.0",
  updateAvailable: false,
  latestVersion: "v3.10.0",
  maxUploadSizeMb: 500,
  features: ["reading-history", "book-links"],
  storyGuides: { building: false, served: false },
};
const me = {
  id: 7,
  username: "synthetic-reader",
  name: "Synthetic Reader",
  email: "reader@synthetic.invalid",
  active: true,
  isSuperuser: false,
  isDefaultPassword: false,
  settings: { timezone: "UTC" },
  avatarUrl: null,
  provisioningMethod: "local",
  authenticationMethod: "api_key",
  permissions: ["book_request_access"],
};

type Handler = (path: string, headers: Headers) => Response | Promise<Response>;

async function setup(
  t: TestContext,
  auth: Partial<ClientConfig>,
  handler: Handler,
  options?: { readOnly?: boolean },
) {
  const dir = await mkdtemp(join(tmpdir(), "bookorbit-server-info-"));
  const requests: Array<{ path: string; authorization: string | null }> = [];
  const api = new BookOrbitClient({
    baseUrl: "https://bookorbit.invalid",
    ...auth,
    fetchImpl: (async (input: string | URL | Request, init: RequestInit = {}) => {
      const path = new URL(String(input)).pathname.replace("/api/v1", "");
      const headers = new Headers(init.headers);
      requests.push({ path, authorization: headers.get("authorization") });
      return handler(path, headers);
    }) as typeof fetch,
  });
  const server = buildServer(api, new BookService(api, new BookCache(dir)), options);
  const client = new Client({ name: "test-client", version: "1" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  t.after(async () => {
    await client.close();
    await server.close();
    await rm(dir, { recursive: true, force: true });
  });
  const call = async () => {
    const result = await client.callTool({ name: "get_server_info", arguments: {} });
    assert.notEqual(result.isError, true, JSON.stringify(result.content));
    const text = (result.content as Array<{ text: string }>)[0].text;
    return { text, data: JSON.parse(text) };
  };
  return { client, call, requests };
}

test("get_server_info returns only whitelisted version, user and auth fields", async (t) => {
  const { call, requests } = await setup(t, { apiKey: FAKE_KEY }, (path) => {
    if (path === "/health")
      return json({ status: "ok", info: { database: { status: "up" } } });
    if (path === "/app-info") return json(appInfo);
    if (path === "/auth/me") return json(me);
    throw new Error(`Unexpected test HTTP request: ${path}`);
  });
  const { text, data } = await call();
  assert.deepEqual(data, {
    mcp: { name: SERVER_NAME, version: SERVER_VERSION },
    authMode: "api_key",
    writes: "enabled",
    health: { status: "up" },
    bookorbit: { version: "v3.10.0", features: ["reading-history", "book-links"] },
    user: {
      id: 7,
      username: "synthetic-reader",
      authenticationMethod: "api_key",
      permissions: ["book_request_access"],
    },
  });
  assert.ok(!text.includes(FAKE_KEY));
  assert.ok(!text.includes("reader@synthetic.invalid"));
  // The public health check carries no credential; the others use the key.
  assert.equal(requests.find((r) => r.path === "/health")!.authorization, null);
  assert.equal(
    requests.find((r) => r.path === "/app-info")!.authorization,
    `Bearer ${FAKE_KEY}`,
  );
});

test("get_server_info reports each failing part instead of failing the call", async (t) => {
  t.mock.method(console, "error", () => undefined);
  const { call } = await setup(t, { apiKey: FAKE_KEY }, (path) => {
    if (path === "/health") throw new TypeError("fetch failed");
    if (path === "/app-info") return json({ message: "Invalid API key" }, 401);
    if (path === "/auth/me") return json({ message: "Invalid API key" }, 401);
    throw new Error(`Unexpected test HTTP request: ${path}`);
  });
  const { data } = await call();
  assert.equal(data.authMode, "api_key");
  assert.match(data.health.error, /unreachable.*fetch failed/);
  assert.match(data.bookorbit.error, /401.*invalid, expired or revoked/);
  assert.match(data.user.error, /401/);
});

test("get_server_info in password mode reports a down server and never the password", async (t) => {
  const { call } = await setup(
    t,
    { username: "synthetic-user", password: "synthetic-password" },
    (path) => {
      if (path === "/health") return json({ statusCode: 503, message: "down" }, 503);
      if (path === "/auth/login")
        return json({
          accessToken: "synthetic-access",
          refreshToken: "synthetic-refresh",
          accessTokenExpiresAt: "2099-01-01T00:00:00.000Z",
          refreshTokenExpiresAt: "2099-02-01T00:00:00.000Z",
          sessionId: 1,
          user: { id: 7 },
        });
      if (path === "/app-info") return json({ version: "Local build" });
      if (path === "/auth/me")
        return json({ ...me, authenticationMethod: "password", permissions: ["*"] });
      throw new Error(`Unexpected test HTTP request: ${path}`);
    },
  );
  const { text, data } = await call();
  assert.equal(data.authMode, "password");
  assert.deepEqual(data.health, { status: "down", httpStatus: 503 });
  assert.deepEqual(data.bookorbit, { version: "Local build", features: [] });
  assert.equal(data.user.authenticationMethod, "password");
  assert.ok(!text.includes("synthetic-password") && !text.includes("synthetic-access"));
});

test("get_server_info reports writes disabled in read-only mode", async (t) => {
  const { call } = await setup(
    t,
    { apiKey: FAKE_KEY },
    (path) => {
      if (path === "/health") return json({ status: "ok" });
      if (path === "/app-info") return json(appInfo);
      if (path === "/auth/me") return json(me);
      throw new Error(`Unexpected test HTTP request: ${path}`);
    },
    { readOnly: true },
  );
  const { data } = await call();
  assert.equal(data.writes, "disabled");
});

test("get_server_info is advertised as a read-only tool", async (t) => {
  const { client } = await setup(t, { apiKey: FAKE_KEY }, () => json({}));
  const { tools } = await client.listTools();
  const tool = tools.find((candidate) => candidate.name === "get_server_info");
  assert.equal(tool?.annotations?.readOnlyHint, true);
});

test("the advertised server version matches package.json", async () => {
  const { readFile } = await import("node:fs/promises");
  const pkg = JSON.parse(
    await readFile(new URL("../package.json", import.meta.url), "utf8"),
  ) as { version: string };
  assert.equal(SERVER_VERSION, pkg.version);
});
