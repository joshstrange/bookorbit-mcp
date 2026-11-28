import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BookOrbitClient } from "../src/bookorbit-client.js";
import { SessionStore } from "../src/session-store.js";
import { parseLoginArgs, ssoLogin, type LoginOptions } from "../src/sso-login.js";

const BASE = "https://bookorbit.invalid";
const provider = (slug: string, enabled = true) => ({
  slug,
  displayName: `Synthetic ${slug}`,
  enabled,
  iconUrl: null,
  clientId: `client-${slug}`,
  scopes: "openid profile email",
});
const credentials = {
  mode: "login",
  accessToken: "synthetic-sso-access",
  refreshToken: "synthetic-sso-refresh",
  accessTokenExpiresAt: "2099-01-01T00:00:00.000Z",
  refreshTokenExpiresAt: "2099-02-01T00:00:00.000Z",
  sessionId: 56,
  user: { id: 12, username: "synthetic-user", permissions: [] },
};

interface Fake {
  providers?: unknown[];
  endpoint?: string;
  callback?: { status: number; body: unknown };
}

async function setup(t: TestContext, fake: Fake = {}) {
  const dir = await mkdtemp(join(tmpdir(), "bookorbit-login-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const calls: Array<{ method: string; path: string; auth: string | null; body?: any }> =
    [];
  const fetchImpl = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const path = url.pathname.replace("/api/v1", "");
    calls.push({
      method: init.method ?? "GET",
      path,
      auth: new Headers(init.headers).get("authorization"),
      body: init.body ? JSON.parse(String(init.body)) : undefined,
    });
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      });
    if (path === "/app-settings/oidc/providers/public")
      return json(fake.providers ?? [provider("synthetic-idp")]);
    if (/^\/auth\/oidc\/[^/]+\/state$/.test(path))
      return json({
        state: "synthetic-state",
        authorizationEndpoint: fake.endpoint ?? "https://idp.invalid/authorize?tenant=x",
      });
    if (path === "/auth/oidc/callback")
      return json(fake.callback?.body ?? credentials, fake.callback?.status ?? 200);
    throw new Error(`unexpected ${path}`);
  }) as typeof fetch;
  const client = new BookOrbitClient({ baseUrl: `${BASE}/`, fetchImpl });
  const store = new SessionStore(join(dir, "sso-session.json"));
  const logs: string[] = [];
  const run = (
    answer: string | ((authorizationUrl: URL) => string),
    options: LoginOptions = {},
  ) =>
    ssoLogin(client, store, options, {
      log: (line) => logs.push(line),
      prompt: async () => {
        const printed = logs
          .map((line) => line.trim())
          .find((line) => line.startsWith("https://idp"));
        assert.ok(printed, "the authorization URL is printed before the prompt");
        return typeof answer === "string" ? answer : answer(new URL(printed));
      },
    });
  return { dir, calls, store, logs, run };
}

const redirected = (query: string) => `${BASE}/oauth2-callback?${query}`;

test("login prints an authorization URL with PKCE and a nonce, then saves the native session", async (t) => {
  const { calls, store, logs, run, dir } = await setup(t);
  let authorization: URL | undefined;
  const session = await run((url) => {
    authorization = url;
    return `  ${redirected(`code=synthetic-code&state=${url.searchParams.get("state")}`)}  `;
  });
  assert.ok(authorization);
  const params = Object.fromEntries(authorization.searchParams);
  assert.equal(
    authorization.origin + authorization.pathname,
    "https://idp.invalid/authorize",
  );
  assert.equal(params.tenant, "x", "the endpoint's own query is kept");
  assert.equal(params.response_type, "code");
  assert.equal(params.client_id, "client-synthetic-idp");
  assert.equal(params.redirect_uri, `${BASE}/oauth2-callback`);
  assert.equal(params.scope, "openid profile email");
  assert.equal(params.state, "synthetic-state");
  assert.equal(params.code_challenge_method, "S256");
  assert.match(params.nonce, /^[A-Za-z0-9_-]{43}$/);

  const callback = calls.find((call) => call.path === "/auth/oidc/callback")!;
  assert.equal(callback.method, "POST");
  assert.equal(callback.auth, null, "the sign-in calls carry no credentials");
  assert.deepEqual(Object.keys(callback.body).sort(), [
    "clientKind",
    "code",
    "codeVerifier",
    "deviceLabel",
    "nonce",
    "redirectUri",
    "state",
  ]);
  assert.equal(callback.body.code, "synthetic-code");
  assert.equal(callback.body.clientKind, "native");
  assert.equal(callback.body.deviceLabel, "bookorbit-mcp");
  assert.equal(callback.body.redirectUri, `${BASE}/oauth2-callback`);
  assert.equal(callback.body.nonce, params.nonce);
  assert.equal(callback.body.state, "synthetic-state");
  assert.match(callback.body.codeVerifier, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(
    createHash("sha256").update(callback.body.codeVerifier).digest("base64url"),
    params.code_challenge,
  );
  assert.deepEqual(
    calls.map((call) => `${call.method} ${call.path}`),
    [
      "GET /app-settings/oidc/providers/public",
      "POST /auth/oidc/synthetic-idp/state",
      "POST /auth/oidc/callback",
    ],
  );

  assert.equal(session.baseUrl, BASE);
  assert.equal(session.userId, 12);
  assert.equal(session.username, "synthetic-user");
  assert.equal(session.sessionId, 56);
  assert.deepEqual(await store.read(), { status: "ok", session });
  if (process.platform !== "win32")
    assert.equal((await stat(store.path)).mode & 0o777, 0o600);
  assert.deepEqual(await readdir(dir), ["sso-session.json"]);
  const output = logs.join("\n");
  assert.doesNotMatch(output, /synthetic-sso-(access|refresh)|synthetic-code/);
  assert.match(output, /synthetic-user/);
  assert.match(output, /sso-session\.json/);
});

test("the bare code may be pasted instead of the URL", async (t) => {
  const { calls, run } = await setup(t);
  await run("synthetic-code\n");
  const callback = calls.find((call) => call.path === "/auth/oidc/callback")!;
  assert.equal(callback.body.code, "synthetic-code");
});

for (const [label, answer, error] of [
  ["another state", redirected("code=c&state=forged"), /state does not match/],
  [
    "two states",
    redirected("code=c&state=synthetic-state&state=x"),
    /state does not match/,
  ],
  ["two codes", redirected("code=c&code=d&state=synthetic-state"), /exactly one code/],
  [
    "a provider error",
    redirected(
      "error=access_denied&error_description=User+said+no&state=synthetic-state",
    ),
    /access_denied: User said no/,
  ],
  ["no code", redirected("state=synthetic-state"), /exactly one code/],
  ["empty input", "   ", /nothing was pasted/i],
  ["a code with spaces", "two words", /code/],
] as const) {
  test(`a pasted redirect with ${label} is refused before BookOrbit sees it`, async (t) => {
    const { calls, store, run } = await setup(t);
    await assert.rejects(run(answer), error);
    assert.ok(!calls.some((call) => call.path === "/auth/oidc/callback"));
    assert.deepEqual(await store.read(), { status: "missing" });
  });
}

test("with several providers one must be chosen; disabled providers are skipped", async (t) => {
  const providers = [provider("alpha"), provider("beta"), provider("gamma", false)];
  const { calls, run } = await setup(t, { providers });
  await assert.rejects(run("code"), /--provider.*alpha, beta/);
  await assert.rejects(
    run("code", { provider: "gamma" }),
    /No enabled SSO provider "gamma".*alpha, beta/,
  );
  await run((url) => redirected(`code=c&state=${url.searchParams.get("state")}`), {
    provider: "beta",
  });
  assert.ok(calls.some((call) => call.path === "/auth/oidc/beta/state"));
});

test("a server without SSO providers is reported", async (t) => {
  const { run } = await setup(t, { providers: [provider("off", false)] });
  await assert.rejects(run("code"), /no enabled SSO \(OIDC\) provider/);
});

test("a non-HTTPS authorization endpoint is refused", async (t) => {
  const { run, logs } = await setup(t, { endpoint: "http://idp.invalid/authorize" });
  await assert.rejects(run("code"), /HTTPS/);
  assert.ok(!logs.some((line) => line.includes("idp.invalid")));
});

test("the redirect URI may be the native scheme; other paths are refused", async (t) => {
  const { calls, run } = await setup(t);
  await run(
    (url) => `bookorbit://oauth2-callback?code=c&state=${url.searchParams.get("state")}`,
    {
      redirectUri: "bookorbit://oauth2-callback",
    },
  );
  assert.equal(
    calls.find((call) => call.path === "/auth/oidc/callback")!.body.redirectUri,
    "bookorbit://oauth2-callback",
  );
  for (const bad of [
    `${BASE}/other-callback`,
    "https://user:pw@bookorbit.invalid/oauth2-callback",
    `${BASE}/oauth2-callback#x`,
    "not a uri",
  ])
    await assert.rejects(run("code", { redirectUri: bad }), /redirect URI/, bad);
});

test("a rejected callback writes no session and passes BookOrbit's message on", async (t) => {
  const { store, run } = await setup(t, {
    callback: {
      status: 401,
      body: {
        message: "Your login session expired. Please try signing in again.",
        errorCode: "STATE_EXPIRED",
      },
    },
  });
  await assert.rejects(
    run((url) => redirected(`code=c&state=${url.searchParams.get("state")}`)),
    /login session expired.*STATE_EXPIRED/,
  );
  assert.deepEqual(await store.read(), { status: "missing" });
});

test("a callback that is not a native login is refused", async (t) => {
  const { store, run } = await setup(t, {
    callback: { status: 200, body: { mode: "link", linked: true } },
  });
  await assert.rejects(
    run((url) => redirected(`code=c&state=${url.searchParams.get("state")}`)),
    /Invalid BookOrbit response from \/auth\/oidc\/callback/,
  );
  assert.deepEqual(await store.read(), { status: "missing" });
});

test("login arguments", () => {
  assert.deepEqual(parseLoginArgs([]), {});
  assert.deepEqual(
    parseLoginArgs(["--provider", "idp", "--redirect-uri=bookorbit://oauth2-callback"]),
    { provider: "idp", redirectUri: "bookorbit://oauth2-callback" },
  );
  assert.deepEqual(parseLoginArgs(["--help"]), { help: true });
  assert.throws(() => parseLoginArgs(["--provider"]), /--provider needs a value/);
  assert.throws(() => parseLoginArgs(["--bogus"]), /Unknown option --bogus/);
});
