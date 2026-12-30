/** Built MCP stdio smoke. Uses a disposable cache and never prints book text/metadata. */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

if (existsSync(".env")) process.loadEnvFile?.(".env");
const cache = await mkdtemp(join(tmpdir(), "bookorbit-smoke-"));
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [fileURLToPath(new URL("../dist/server.js", import.meta.url))],
  env: { ...process.env, CACHE_DIR: cache } as Record<string, string>,
  stderr: "pipe",
});
const client = new Client({ name: "bookorbit-smoke", version: "0.2.0" });
async function check(name: string, args: Record<string, unknown> = {}): Promise<any> {
  const result = await client.callTool({ name, arguments: args });
  const first = (result.content as Array<{ type: string; text?: string }>)[0];
  if (result.isError) throw new Error(`${name} failed: ${first.text}`);
  assert.equal(first.type, "text");
  console.log(`${name}: OK`);
  return JSON.parse(first.text!);
}
try {
  await client.connect(transport);
  const { tools } = await client.listTools();
  const writes = [
    "add_books_to_collection",
    "create_annotation",
    "create_collection",
    "delete_annotation",
    "delete_collection",
    "remove_books_from_collection",
    "request_book",
    "set_rating",
    "set_read_status",
    "update_annotation_style",
    "update_collection",
  ];
  assert.equal(tools.length, 65);
  assert.deepEqual(
    tools
      .filter((tool) => tool.annotations?.readOnlyHint !== true)
      .map((tool) => tool.name)
      .sort(),
    writes,
  );
  console.log(
    `MCP ${client.getServerVersion()?.version}: ${tools.length - writes.length} read-only tools and ${writes.length} write tools (writes are never invoked here)`,
  );
  await check("search_library", { query: "book", limit: 1 });
  await check("get_book_shelf", { type: "recently-added", limit: 1 });
  await check("list_series", { size: 1 });
  await check("list_authors", { size: 1 });
  await check("list_annotations", { pageSize: 1 });
  await check("list_annotated_books", { limit: 1 });
  await check("list_custom_metadata_fields");
  await check("get_reading_timeline", { limit: 1 });
  await check("get_annotation_overview");
  await check("list_currently_reading");
  const result = await check("query_books", {
    filter: {
      type: "group",
      join: "AND",
      rules: [
        { type: "rule", field: "format", operator: "includesAny", value: ["epub"] },
      ],
    },
    sort: [{ field: "fileSize", dir: "asc" }],
    size: 1,
  });
  if (result.books.length) {
    const bookId = result.books[0].bookId;
    const book = await check("get_book", { bookId });
    const file = book.files.find((file: { format: string }) => file.format === "epub");
    assert.ok(file);
    const args = { bookId, fileId: file.fileId };
    const chapters = await check("list_chapters", args);
    if (chapters.chapterCount)
      await check("get_chapter", { ...args, chapter: 0, maxChars: 64 });
    await check("get_book_text", { ...args, maxChars: 64 });
    await check("search_in_book", { ...args, query: "the", maxResults: 1 });
    await check("get_annotations", { bookId, pageSize: 1 });
    await check("get_bookmarks", { bookId, pageSize: 1 });
    await check("get_reading_attempts", { bookId, pageSize: 1 });
    await check("get_reading_sessions", { bookId, pageSize: 1 });
    await check("get_reading_progress", { bookId });
  } else {
    console.log("EPUB content checks: skipped (no accessible primary EPUB)");
  }
  console.log("MCP stdio smoke passed.");
} finally {
  await client.close();
  await transport.close();
  await rm(cache, { recursive: true, force: true });
}
