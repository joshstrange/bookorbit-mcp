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
/** Every tool, and those left in read-only mode (all but the write tools). */
const TOOL_COUNT = 63;
const READ_TOOL_COUNT = 53;

test(`the built dist/server.js initializes over stdio and lists all ${TOOL_COUNT} tools`, async (t) => {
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
  assert.equal(names.length, TOOL_COUNT);
  assert.equal(new Set(names).size, TOOL_COUNT);
  for (const name of [
    "search_library",
    "get_chapter",
    "get_book_text",
    "request_book",
    "set_rating",
    "create_annotation",
  ])
    assert.ok(names.includes(name), name);
  // A current build: the newest input is present in the published schema.
  const chapters = tools.find((tool) => tool.name === "list_chapters");
  assert.ok(chapters?.inputSchema.properties?.includeLocators);

  assert.match(stderr, /BOOKORBIT_API_KEY is set but empty; ignoring it\./);
  assert.match(stderr, /server ready \(stdio\)/);
  assert.doesNotMatch(stderr, /synthetic-password/);
});

test("the built server with BOOKORBIT_READ_ONLY=1 lists only the read-only tools", async (t) => {
  assert.ok(existsSync(entry), `${entry} is missing; run npm run build first`);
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
      BOOKORBIT_USERNAME: "synthetic-user",
      BOOKORBIT_PASSWORD: "synthetic-password",
      BOOKORBIT_READ_ONLY: "1",
      CACHE_DIR: join(sandbox, "cache"),
    },
    stderr: "pipe",
  });
  const client = new Client({ name: "built-entry-check", version: "1" });
  t.after(() => client.close());
  await client.connect(transport);
  const { tools } = await client.listTools();
  assert.equal(tools.length, READ_TOOL_COUNT);
  for (const tool of tools) assert.equal(tool.annotations?.readOnlyHint, true, tool.name);
  assert.doesNotMatch(client.getInstructions() ?? "", /WRITE|request_book/);
});

test("the built server refuses an unrecognised BOOKORBIT_READ_ONLY value at startup", async (t) => {
  assert.ok(existsSync(entry), `${entry} is missing; run npm run build first`);
  const sandbox = await mkdtemp(join(tmpdir(), "bookorbit-built-"));
  t.after(() => rm(sandbox, { recursive: true, force: true }));
  const { execFile } = await import("node:child_process");
  const result = await new Promise<{ code: number | null; stderr: string }>((resolve) => {
    execFile(
      process.execPath,
      [entry],
      {
        cwd: sandbox,
        env: {
          PATH: process.env.PATH ?? "",
          HOME: sandbox,
          BOOKORBIT_URL: "http://127.0.0.1:9",
          BOOKORBIT_USERNAME: "synthetic-user",
          BOOKORBIT_PASSWORD: "synthetic-password",
          BOOKORBIT_READ_ONLY: "false",
          CACHE_DIR: join(sandbox, "cache"),
        },
        timeout: 10_000,
      },
      (error, _stdout, stderr) =>
        resolve({
          code: error ? ((error as { code?: number }).code ?? null) : 0,
          stderr,
        }),
    );
  });
  assert.equal(result.code, 1);
  assert.match(result.stderr, /Fatal: BOOKORBIT_READ_ONLY must be true, 1 or yes/);
});
