import { test } from "node:test";
import assert from "node:assert/strict";
import { authNotice, configNotices, loadConfig, loadHttpConfig } from "../src/config.js";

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
    /BOOKORBIT_API_KEY.*BOOKORBIT_USERNAME.*BOOKORBIT_TOKEN/s,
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
