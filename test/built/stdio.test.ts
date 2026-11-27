import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

/**
 * Runs the BUILT stdio entry (`npm run build` first) as an MCP client would.
 * Offline: the environment is synthetic, BOOKORBIT_URL points at a closed
 * local port, and initialize/tools/list never contact BookOrbit.
 */
const root = fileURLToPath(new URL("../../", import.meta.url));
const entry = join(root, "dist", "server.js");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
  version: string;
};

test("the built dist/server.js initializes over stdio and lists all 61 tools", async (t) => {
  assert.ok(existsSync(entry), `${entry} is missing; run npm run build first`);
  // An empty directory as cwd and HOME, so no local .env or cache is read.
  const sandbox = await mkdtemp(join(tmpdir(), "bookorbit-built-"));
  t.after(() => rm(sandbox, { recursive: true, force: true }));
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [entry],
    cwd: sandbox,
    env: {
      PATH: process.env.PATH ?? "",
      HOME: sandbox,
      BOOKORBIT_URL: "http://127.0.0.1:9",
      BOOKORBIT_API_KEY: " ",
      BOOKORBIT_USERNAME: "synthetic-user",
      BOOKORBIT_PASSWORD: "synthetic-password",
      CACHE_DIR: join(sandbox, "cache"),
    },
    stderr: "pipe",
  });
  let stderr = "";
  transport.stderr?.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
  const client = new Client({ name: "built-entry-check", version: "1" });
  t.after(() => client.close());

  await client.connect(transport);
  assert.deepEqual(client.getServerVersion(), {
    name: "bookorbit-mcp",
    version: pkg.version,
  });
  assert.ok(client.getInstructions()?.includes("list_chapters"));

  const { tools } = await client.listTools();
  const names = tools.map((tool) => tool.name);
  assert.equal(names.length, 61);
  assert.equal(new Set(names).size, 61);
  for (const name of [
    "search_library",
    "get_chapter",
    "get_book_text",
    "request_book",
    "set_rating",
  ])
    assert.ok(names.includes(name), name);
  // A current build: the newest input is present in the published schema.
  const chapters = tools.find((tool) => tool.name === "list_chapters");
  assert.ok(chapters?.inputSchema.properties?.includeLocators);

  assert.match(stderr, /BOOKORBIT_API_KEY is set but empty; ignoring it\./);
  assert.match(stderr, /server ready \(stdio\)/);
  assert.doesNotMatch(stderr, /synthetic-password/);
});
