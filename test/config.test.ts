import { test } from "node:test";
import assert from "node:assert/strict";
import { loadHttpConfig } from "../src/config.js";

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
