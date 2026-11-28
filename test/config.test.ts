import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { authNotice, configNotices, loadConfig, loadHttpConfig } from "../src/config.js";
import { SessionStore } from "../src/session-store.js";
import { syntheticSession } from "./session-fixture.js";
import { mkdtempSync, rmSync } from "node:fs";

// The default CACHE_DIR is under HOME, where a real SSO session could live.
process.env.HOME = mkdtempSync(join(tmpdir(), "bookorbit-home-"));
process.on("exit", () => rmSync(process.env.HOME!, { recursive: true, force: true }));

test("HTTP mode listens on 0.0.0.0:8000 by default", () => {
  assert.deepEqual(loadHttpConfig({}), { host: "0.0.0.0", port: 8000 });
});

test("MCP_HTTP_HOST and MCP_HTTP_PORT override the listener", () => {
  assert.deepEqual(
    loadHttpConfig({ MCP_HTTP_HOST: "127.0.0.1", MCP_HTTP_PORT: "9123" }),
    {
      host: "127.0.0.1",
      port: 9123,
    },
  );
});

test("an invalid MCP_HTTP_PORT is rejected", () => {
  for (const bad of ["0", "65536", "80a", "-1", "1.5"])
    assert.throws(() => loadHttpConfig({ MCP_HTTP_PORT: bad }), /MCP_HTTP_PORT/);
});

test("MCP_ALLOWED_HOSTS is a trimmed, lower-cased host[:port] list", () => {
  assert.deepEqual(
    loadHttpConfig({ MCP_ALLOWED_HOSTS: " bookorbit-mcp:8000, LocalHost ,[::1]:8000," }),
    {
      host: "0.0.0.0",
      port: 8000,
      allowedHosts: ["bookorbit-mcp:8000", "localhost", "[::1]:8000"],
    },
  );
  // Blank means unset: no Host check.
  assert.equal(loadHttpConfig({ MCP_ALLOWED_HOSTS: " , " }).allowedHosts, undefined);
});

test("an invalid MCP_ALLOWED_HOSTS entry is rejected by name", () => {
  for (const bad of [
    "http://bookorbit-mcp:8000",
    "bookorbit-mcp:80a",
    "bookorbit-mcp:70000",
    "bad host",
    "a/b",
    "::1",
  ])
    assert.throws(
      () => loadHttpConfig({ MCP_ALLOWED_HOSTS: bad }),
      /MCP_ALLOWED_HOSTS/,
      bad,
    );
});

// Synthetic and obviously fake: "bok_" plus 49 base62 characters, as the format requires.
const FAKE_KEY = `bok_${"SyntheticFakeKeyForTests".padEnd(49, "0")}`;
const URL_ONLY = { BOOKORBIT_URL: "https://bookorbit.invalid" };

test("BOOKORBIT_API_KEY alone configures key mode without password or token", () => {
  const config = loadConfig({ ...URL_ONLY, BOOKORBIT_API_KEY: ` ${FAKE_KEY} ` });
  assert.equal(config.authMode, "api_key");
  assert.deepEqual(config.client, { baseUrl: URL_ONLY.BOOKORBIT_URL, apiKey: FAKE_KEY });
  assert.deepEqual(config.ignoredAuthVariables, []);
});

test("a malformed API key is rejected without echoing it", () => {
  for (const bad of [
    "bok_short",
    `${FAKE_KEY}0`,
    `bok_${"Synthetic-Fake".padEnd(49, "0")}`,
    FAKE_KEY.replace("bok_", "key_"),
  ]) {
    assert.throws(
      () => loadConfig({ ...URL_ONLY, BOOKORBIT_API_KEY: bad }),
      (error: Error) =>
        /BOOKORBIT_API_KEY/.test(error.message) && !error.message.includes(bad),
    );
  }
});

test("a credential with a character no HTTP header allows is refused at startup, naming the variable but never the value", () => {
  const cases: Array<[string, string]> = [
    ["BOOKORBIT_TOKEN", "synthetic.jwt\nSECRETPART"],
    ["BOOKORBIT_TOKEN", "synthetic.jwt\r\nSECRETPART"],
    ["BOOKORBIT_TOKEN", "synthetic.jwt\u0000SECRETPART"],
    ["BOOKORBIT_TOKEN", "synthetic.jwt\tSECRETPART"],
    ["BOOKORBIT_TOKEN", "synthetic.jwt SECRETPART"],
    ["BOOKORBIT_TOKEN", "synthetic.jwt\u00e9SECRETPART"],
    ["BOOKORBIT_TOKEN", "synthetic.jwt\u007fSECRETPART"],
    ["BOOKORBIT_API_KEY", `${FAKE_KEY.slice(0, 20)}\n${FAKE_KEY.slice(20)}`],
  ];
  for (const [name, value] of cases) {
    // Even a token that would lose to an API key is checked.
    for (const env of [
      { ...URL_ONLY, [name]: value },
      { ...URL_ONLY, BOOKORBIT_API_KEY: FAKE_KEY, [name]: value },
    ])
      assert.throws(
        () => loadConfig(env),
        (error: Error) =>
          error.message.startsWith(`${name} contains a character`) &&
          !/SECRETPART|synthetic\.jwt|SyntheticFake/.test(error.message),
        JSON.stringify(value),
      );
  }
  // Surrounding whitespace is still trimmed, as before.
  assert.equal(
    loadConfig({ ...URL_ONLY, BOOKORBIT_TOKEN: " synthetic.jwt.value\n" }).client.token,
    "synthetic.jwt.value",
  );
});

test("an API key in BOOKORBIT_TOKEN is rejected with a hint to use BOOKORBIT_API_KEY", () => {
  assert.throws(
    () => loadConfig({ ...URL_ONLY, BOOKORBIT_TOKEN: FAKE_KEY }),
    (error: Error) =>
      /BOOKORBIT_API_KEY/.test(error.message) && !error.message.includes(FAKE_KEY),
  );
});

test("auth precedence is API key, then static token, then username and password", () => {
  const all = loadConfig({
    ...URL_ONLY,
    BOOKORBIT_API_KEY: FAKE_KEY,
    BOOKORBIT_TOKEN: "synthetic-session",
    BOOKORBIT_USERNAME: "synthetic-user",
    BOOKORBIT_PASSWORD: "synthetic-password",
  });
  assert.equal(all.authMode, "api_key");
  assert.deepEqual(all.client, { baseUrl: URL_ONLY.BOOKORBIT_URL, apiKey: FAKE_KEY });
  assert.deepEqual(all.ignoredAuthVariables, [
    "BOOKORBIT_TOKEN",
    "BOOKORBIT_USERNAME",
    "BOOKORBIT_PASSWORD",
  ]);

  const token = loadConfig({
    ...URL_ONLY,
    BOOKORBIT_TOKEN: "synthetic-session",
    BOOKORBIT_USERNAME: "synthetic-user",
    BOOKORBIT_PASSWORD: "synthetic-password",
  });
  assert.equal(token.authMode, "token");
  assert.deepEqual(token.client, {
    baseUrl: URL_ONLY.BOOKORBIT_URL,
    token: "synthetic-session",
  });
  assert.deepEqual(token.ignoredAuthVariables, [
    "BOOKORBIT_USERNAME",
    "BOOKORBIT_PASSWORD",
  ]);

  const password = loadConfig({
    ...URL_ONLY,
    BOOKORBIT_USERNAME: "synthetic-user",
    BOOKORBIT_PASSWORD: "synthetic-password",
  });
  assert.equal(password.authMode, "password");
  assert.deepEqual(password.client, {
    baseUrl: URL_ONLY.BOOKORBIT_URL,
    username: "synthetic-user",
    password: "synthetic-password",
  });
});

test("missing credentials name every supported auth method", () => {
  assert.throws(
    () => loadConfig({ ...URL_ONLY, BOOKORBIT_USERNAME: "synthetic-user" }),
    /BOOKORBIT_API_KEY.*BOOKORBIT_TOKEN.*bookorbit-mcp login.*BOOKORBIT_USERNAME/s,
  );
});

test("the startup notice names ignored auth variables but never their values", () => {
  const config = loadConfig({
    ...URL_ONLY,
    BOOKORBIT_API_KEY: FAKE_KEY,
    BOOKORBIT_PASSWORD: "synthetic-password",
  });
  const notice = authNotice(config);
  assert.match(notice!, /BOOKORBIT_API_KEY.*ignoring BOOKORBIT_PASSWORD/);
  assert.ok(!notice!.includes(FAKE_KEY) && !notice!.includes("synthetic-password"));
  assert.equal(
    authNotice(loadConfig({ ...URL_ONLY, BOOKORBIT_API_KEY: FAKE_KEY })),
    undefined,
  );
});

const PASSWORD_ENV = {
  ...URL_ONLY,
  BOOKORBIT_USERNAME: "synthetic-user",
  BOOKORBIT_PASSWORD: "synthetic-password",
};

test("an empty or whitespace BOOKORBIT_API_KEY is ignored with a one-line warning", () => {
  for (const blank of ["", "   ", "\t\n"]) {
    const config = loadConfig({ ...PASSWORD_ENV, BOOKORBIT_API_KEY: blank });
    assert.equal(config.authMode, "password");
    assert.equal(config.client.apiKey, undefined);
    const notices = configNotices(config);
    assert.deepEqual(notices, [
      "bookorbit-mcp: BOOKORBIT_API_KEY is set but empty; ignoring it.",
    ]);
    assert.ok(notices.every((line) => !line.includes("\n")));
    assert.ok(!notices.join().includes("synthetic-password"));
  }
  const token = loadConfig({
    ...URL_ONLY,
    BOOKORBIT_API_KEY: " ",
    BOOKORBIT_TOKEN: "synthetic-jwt",
  });
  assert.equal(token.authMode, "token");
  assert.equal(configNotices(token).length, 1);
});

test("an empty BOOKORBIT_API_KEY alone still asks for credentials", () => {
  assert.throws(
    () => loadConfig({ ...URL_ONLY, BOOKORBIT_API_KEY: "" }),
    /Provide BOOKORBIT_API_KEY.*BOOKORBIT_API_KEY is set but empty\./,
  );
});

test("PDF_EXTRACT_TIMEOUT_MS defaults to 90 seconds and accepts whole milliseconds", () => {
  assert.equal(loadConfig(PASSWORD_ENV).pdfExtractTimeoutMs, 90_000);
  assert.equal(
    loadConfig({ ...PASSWORD_ENV, PDF_EXTRACT_TIMEOUT_MS: " 30000 " })
      .pdfExtractTimeoutMs,
    30_000,
  );
  assert.equal(
    loadConfig({ ...PASSWORD_ENV, PDF_EXTRACT_TIMEOUT_MS: " " }).pdfExtractTimeoutMs,
    90_000,
  );
});

test("an invalid PDF_EXTRACT_TIMEOUT_MS is rejected by name", () => {
  for (const bad of ["0", "-5", "1.5", "90s", "2147483648"])
    assert.throws(
      () => loadConfig({ ...PASSWORD_ENV, PDF_EXTRACT_TIMEOUT_MS: bad }),
      new RegExp(`PDF_EXTRACT_TIMEOUT_MS must be .*\\(got "${bad}"\\)`),
    );
});

test("startup notices combine the ignored-variables notice and are empty by default", () => {
  assert.deepEqual(configNotices(loadConfig(PASSWORD_ENV)), []);
  assert.deepEqual(
    configNotices(loadConfig({ ...URL_ONLY, BOOKORBIT_API_KEY: FAKE_KEY })),
    [],
  );
  const config = loadConfig({
    ...URL_ONLY,
    BOOKORBIT_API_KEY: FAKE_KEY,
    BOOKORBIT_PASSWORD: "synthetic-password",
  });
  assert.deepEqual(configNotices(config), [authNotice(config)]);
});

// --- SSO session file ------------------------------------------------------

async function sessionDir(t: import("node:test").TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "bookorbit-config-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test("an SSO session file in CACHE_DIR is used before the password", async (t) => {
  const dir = await sessionDir(t);
  await new SessionStore(join(dir, "sso-session.json")).save(syntheticSession());
  const config = loadConfig({
    BOOKORBIT_URL: "https://bookorbit.invalid/",
    CACHE_DIR: dir,
    BOOKORBIT_USERNAME: "u",
    BOOKORBIT_PASSWORD: "p",
  });
  assert.equal(config.authMode, "sso");
  assert.equal(config.sessionFile, join(dir, "sso-session.json"));
  assert.deepEqual(config.client.session, syntheticSession());
  // Kept as the fallback for a session BookOrbit rejects.
  assert.equal(config.client.username, "u");
  assert.equal(config.client.password, "p");
  assert.deepEqual(config.ignoredAuthVariables, []);
  assert.equal(
    authNotice(config),
    "bookorbit-mcp: authenticating with the SSO session file; BOOKORBIT_USERNAME and BOOKORBIT_PASSWORD are used only if BookOrbit rejects the session or it expires.",
  );
});

test("only one of BOOKORBIT_USERNAME and BOOKORBIT_PASSWORD beside a session is ignored, not a fallback", async (t) => {
  const dir = await sessionDir(t);
  await new SessionStore(join(dir, "sso-session.json")).save(syntheticSession());
  const config = loadConfig({ ...URL_ONLY, CACHE_DIR: dir, BOOKORBIT_USERNAME: "u" });
  assert.equal(config.authMode, "sso");
  assert.equal(config.client.username, undefined);
  assert.deepEqual(config.ignoredAuthVariables, ["BOOKORBIT_USERNAME"]);
});

test("a session file marked rejected is skipped at startup in favor of the password", async (t) => {
  const dir = await sessionDir(t);
  const path = join(dir, "sso-session.json");
  await new SessionStore(path).save(
    syntheticSession({ rejectedAt: "2026-11-27T01:00:00.000Z" }),
  );
  const env = { ...URL_ONLY, CACHE_DIR: dir };
  const config = loadConfig({ ...env, BOOKORBIT_USERNAME: "u", BOOKORBIT_PASSWORD: "p" });
  assert.equal(config.authMode, "password");
  assert.equal(config.client.session, undefined);
  assert.deepEqual(configNotices(config), [
    `bookorbit-mcp: ignoring the SSO session file (${path}): BookOrbit rejected it at 2026-11-27T01:00:00.000Z; run bookorbit-mcp login again.`,
  ]);
  assert.throws(
    () => loadConfig(env),
    /The SSO session file \(.*\) cannot be used: BookOrbit rejected it/,
  );
});

test("BOOKORBIT_SESSION_FILE overrides the default path", async (t) => {
  const dir = await sessionDir(t);
  const path = join(dir, "elsewhere", "s.json");
  await new SessionStore(path).save(syntheticSession());
  const config = loadConfig({ ...URL_ONLY, BOOKORBIT_SESSION_FILE: ` ${path} ` });
  assert.equal(config.authMode, "sso");
  assert.equal(config.sessionFile, path);
  assert.deepEqual(configNotices(config), []);
});

test("the API key and static token win over an SSO session, which is named as ignored", async (t) => {
  const dir = await sessionDir(t);
  await new SessionStore(join(dir, "sso-session.json")).save(syntheticSession());
  const keyed = loadConfig({ ...URL_ONLY, CACHE_DIR: dir, BOOKORBIT_API_KEY: FAKE_KEY });
  assert.equal(keyed.authMode, "api_key");
  assert.equal(keyed.client.session, undefined);
  assert.deepEqual(keyed.ignoredAuthVariables, [
    `the SSO session file (${join(dir, "sso-session.json")})`,
  ]);
  const token = loadConfig({
    ...URL_ONLY,
    BOOKORBIT_SESSION_FILE: join(dir, "sso-session.json"),
    BOOKORBIT_TOKEN: "synthetic-jwt",
  });
  assert.equal(token.authMode, "token");
  assert.deepEqual(token.ignoredAuthVariables, ["BOOKORBIT_SESSION_FILE"]);
});

test("a session for another BookOrbit URL, expired, or invalid falls back to the password with a notice", async (t) => {
  const dir = await sessionDir(t);
  const store = new SessionStore(join(dir, "sso-session.json"));
  const env = {
    ...URL_ONLY,
    CACHE_DIR: dir,
    BOOKORBIT_USERNAME: "u",
    BOOKORBIT_PASSWORD: "p",
  };
  for (const [write, reason] of [
    [
      () => store.save(syntheticSession({ baseUrl: "https://other.invalid" })),
      /belongs to https:\/\/other\.invalid/,
    ],
    [
      () =>
        store.save(
          syntheticSession({ refreshTokenExpiresAt: "2020-01-01T00:00:00.000Z" }),
        ),
      /expired/,
    ],
    [
      () => writeFile(join(dir, "sso-session.json"), "{", { mode: 0o600 }),
      /not valid JSON/,
    ],
  ] as const) {
    await write();
    const config = loadConfig(env);
    assert.equal(config.authMode, "password");
    const notices = configNotices(config);
    assert.equal(notices.length, 1);
    assert.match(notices[0], /^bookorbit-mcp: ignoring the SSO session file \(.*\): /);
    assert.match(notices[0], reason);
    assert.match(notices[0], /run bookorbit-mcp login again/);
  }
});

test("with no usable method, the error says how to sign in, including SSO", async (t) => {
  const dir = await sessionDir(t);
  assert.throws(
    () => loadConfig({ ...URL_ONLY, CACHE_DIR: dir }),
    /BOOKORBIT_API_KEY.*bookorbit-mcp login.*BOOKORBIT_USERNAME/s,
  );
  await new SessionStore(join(dir, "sso-session.json")).save(
    syntheticSession({ refreshTokenExpiresAt: "2020-01-01T00:00:00.000Z" }),
  );
  assert.throws(
    () => loadConfig({ ...URL_ONLY, CACHE_DIR: dir }),
    /SSO session file .* expired.*run bookorbit-mcp login again/s,
  );
});

// --- read-only mode ----------------------------------------------------------

test("BOOKORBIT_READ_ONLY unset or blank keeps the write tools", () => {
  assert.equal(loadConfig(PASSWORD_ENV).readOnly, false);
  assert.equal(loadConfig({ ...PASSWORD_ENV, BOOKORBIT_READ_ONLY: " " }).readOnly, false);
});

test("BOOKORBIT_READ_ONLY accepts true, 1 and yes in any case", () => {
  for (const value of ["true", "1", "yes", "TRUE", " Yes "])
    assert.equal(
      loadConfig({ ...PASSWORD_ENV, BOOKORBIT_READ_ONLY: value }).readOnly,
      true,
      value,
    );
});

test("any other BOOKORBIT_READ_ONLY value stops startup with an error naming it", () => {
  for (const bad of ["false", "0", "no", "on", "readonly"])
    assert.throws(
      () => loadConfig({ ...PASSWORD_ENV, BOOKORBIT_READ_ONLY: bad }),
      new RegExp(
        `BOOKORBIT_READ_ONLY must be true, 1 or yes.*unset it to enable writes.*\\(got "${bad}"\\)`,
      ),
    );
});

test("read-only mode adds one startup notice", () => {
  assert.deepEqual(
    configNotices(loadConfig({ ...PASSWORD_ENV, BOOKORBIT_READ_ONLY: "yes" })),
    ["bookorbit-mcp: BOOKORBIT_READ_ONLY is set; no write tools are registered."],
  );
});

// --- AI annotation marker color ----------------------------------------------

test("the AI annotation color defaults to a color no BookOrbit palette uses", () => {
  assert.equal(loadConfig(PASSWORD_ENV).annotationColor, "#A5B4FC");
  assert.equal(
    loadConfig({ ...PASSWORD_ENV, BOOKORBIT_AI_ANNOTATION_COLOR: " #12ab9f " })
      .annotationColor,
    "#12AB9F",
  );
});

test("BOOKORBIT_AI_ANNOTATION_COLOR must be a #RRGGBB color outside BookOrbit's palettes", () => {
  for (const bad of [
    "yellow",
    "#fff",
    "12AB9F",
    "#12AB9G",
    "#FACC15",
    "#c084fc",
    "#F6F3B3",
  ])
    assert.throws(
      () => loadConfig({ ...PASSWORD_ENV, BOOKORBIT_AI_ANNOTATION_COLOR: bad }),
      /BOOKORBIT_AI_ANNOTATION_COLOR must be/,
      bad,
    );
});

test("an unknown BOOKORBIT_* variable is a startup warning naming it, never its value", () => {
  const config = loadConfig({
    ...PASSWORD_ENV,
    BOOKORBIT_READONLY: "1",
    " BOOKORBIT_READ_ONLY": "true",
    bookorbit_url: "https://secret-value.invalid",
    BOOKORBIT_CACHE_DIR: "/tmp/x",
    BOOKORBITX: "not ours",
  });
  // The misspellings change nothing: writes stay on.
  assert.equal(config.readOnly, false);
  const notices = configNotices(config);
  assert.deepEqual(notices, [
    "bookorbit-mcp: unknown environment variable BOOKORBIT_READONLY has no effect (did you mean BOOKORBIT_READ_ONLY?).",
    'bookorbit-mcp: unknown environment variable " BOOKORBIT_READ_ONLY" has no effect (did you mean BOOKORBIT_READ_ONLY?).',
    "bookorbit-mcp: unknown environment variable bookorbit_url has no effect (did you mean BOOKORBIT_URL?).",
    "bookorbit-mcp: unknown environment variable BOOKORBIT_CACHE_DIR has no effect.",
  ]);
  for (const notice of notices) assert.doesNotMatch(notice, /secret-value|\/tmp\/x|true/);
  // Every variable the server reads is known.
  assert.deepEqual(
    configNotices(
      loadConfig({
        ...PASSWORD_ENV,
        BOOKORBIT_SESSION_FILE: join(process.env.HOME!, "none.json"),
        BOOKORBIT_READ_ONLY: "",
        BOOKORBIT_AI_ANNOTATION_COLOR: "",
        BOOKORBIT_TOKEN: "",
      }),
    ),
    [],
  );
});
