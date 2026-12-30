import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { BookOrbitClient } from "../src/bookorbit-client.js";
import { BookService } from "../src/book-service.js";
import { BookCache } from "../src/cache.js";
import { registerTools } from "../src/tools.js";
import { buildServer } from "../src/build-server.js";
import { makePdf } from "./pdf-fixture.js";

const pdfBytes = makePdf({
  pages: [["Synthetic PDF opening."], ["Synthetic PDF body text."]],
  outline: [{ title: "Body", page: 2 }],
});

const file = {
  id: 69,
  format: "epub",
  role: "primary",
  sizeBytes: 100,
  filename: "sample.epub",
  absolutePath: "/library/sample.epub",
  durationSeconds: null,
  createdAt: "2026-09-01T00:00:00Z",
};
const card = {
  id: 327,
  title: "Synthetic Book",
  authors: ["Synthetic Author"],
  seriesName: "Synthetic Series",
  seriesIndex: "1.10",
  files: [file],
};
const detail = {
  ...card,
  authors: [{ id: 1, name: "Synthetic Author", sortName: null }],
  libraryId: 1,
  updatedAt: "2026-09-01T00:00:00Z",
  subtitle: null,
  language: null,
  publisher: null,
  publishedYear: null,
  description: null,
  genres: [],
  tags: [],
};

async function setup(t: TestContext, replaceBetweenReads = false) {
  const dir = await mkdtemp(join(tmpdir(), "bookorbit-protocol-"));
  const info = JSON.parse(
    await readFile(new URL("./fixtures/epub-info.json", import.meta.url), "utf8"),
  );
  const html = await readFile(
    new URL("./fixtures/chapter-bundle.xhtml", import.meta.url),
    "utf8",
  );
  const requests: Array<{ path: string; method: string; body?: unknown }> = [];
  let bookReads = 0;
  const fetchImpl = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const path = url.pathname.replace("/api/v1", "");
    requests.push({
      path: path + url.search,
      method: init.method ?? "GET",
      body: init.body ? JSON.parse(String(init.body)) : undefined,
    });
    let body: unknown;
    if (path === "/books/query") {
      const query = JSON.parse(String(init.body));
      body = query.collapseSeries
        ? {
            items: [
              {
                ...card,
                seriesId: 12,
                collapsedSeries: {
                  bookCount: 3,
                  readCount: 1,
                  coverBookIds: [327, 328, 329],
                  seriesLatestAddedAt: null,
                  firstUnreadBookId: 328,
                },
              },
            ],
            total: 1,
            bookTotal: 3,
            page: 0,
            size: 25,
          }
        : { items: [card], total: 3, page: 1, size: 10 };
    } else if (path === "/dashboard/widgets/batch")
      body = {
        items: [
          {
            type: "currently-reading",
            failed: false,
            data: {
              books: [
                {
                  bookId: 327,
                  title: "Synthetic Book",
                  authors: ["Synthetic Author"],
                  progress: 0.5,
                  hasCover: false,
                  fileId: 69,
                  fileFormat: "epub",
                  readFileId: 69,
                  readFileFormat: "epub",
                  readAlongFileId: null,
                  hasAudio: false,
                },
              ],
            },
          },
        ],
      };
    else if (path === "/smart-scopes/5/books/query")
      body = { items: [card], total: 30, page: 2, size: 10 };
    else if (path === "/dashboard/scrollers/random")
      body = { books: [card], total: null };
    else if (path === "/books/327") {
      bookReads++;
      body = {
        ...detail,
        updatedAt:
          replaceBetweenReads && bookReads > 1
            ? "2026-10-02T00:00:00Z"
            : detail.updatedAt,
      };
    } else if (path === "/books/328")
      body = {
        ...detail,
        id: 328,
        files: [
          {
            ...file,
            id: 80,
            format: "pdf",
            filename: "s.pdf",
            sizeBytes: pdfBytes.length,
          },
        ],
      };
    else if (path === "/books/files/80/serve")
      return new Response(pdfBytes, { headers: { "Content-Type": "application/pdf" } });
    else if (path === "/auth/me") body = { id: 1 };
    else if (path === "/epub/327/info")
      body = replaceBetweenReads
        ? {
            ...info,
            coverPath: null,
            spine: [
              {
                idref: "chapter",
                href: "chapter.xhtml",
                mediaType: "application/xhtml+xml",
                linear: true,
              },
            ],
            toc: {
              label: bookReads > 1 ? "Replacement chapter" : "Old chapter",
              href: "chapter.xhtml",
            },
          }
        : { ...info, coverPath: null };
    else if (path.startsWith("/epub/327/file/"))
      return new Response(
        replaceBetweenReads
          ? `<html><body><p>${bookReads > 1 ? "Replacement passage" : "Old passage"}</p></body></html>`
          : html,
        { headers: { "Content-Type": "application/xhtml+xml" } },
      );
    else throw new Error(`Unexpected test HTTP request: ${path}`);
    return new Response(JSON.stringify(body), {
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;
  const api = new BookOrbitClient({
    baseUrl: "https://synthetic.invalid",
    token: "synthetic-session",
    fetchImpl,
  });
  const server = new McpServer({ name: "bookorbit-test", version: "0.2.0" });
  registerTools(server, api, new BookService(api, new BookCache(dir)));
  const client = new Client({ name: "test-client", version: "1" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  t.after(async () => {
    await client.close();
    await server.close();
    await rm(dir, { recursive: true, force: true });
  });
  return { client, requests };
}

function payload(result: Awaited<ReturnType<Client["callTool"]>>) {
  assert.notEqual(result.isError, true, JSON.stringify(result.content));
  const first = (result.content as Array<{ type: string; text?: string }>)[0];
  assert.equal(first.type, "text");
  return JSON.parse(first.text!);
}

/** Exactly the tools that change BookOrbit state (`readOnlyHint: false`). */
const WRITE_TOOLS = [
  "request_book",
  "create_annotation",
  "update_annotation_style",
  "delete_annotation",
  "set_read_status",
  "set_rating",
  "create_collection",
  "update_collection",
  "delete_collection",
  "add_books_to_collection",
  "remove_books_from_collection",
];

test("MCP transport advertises the complete tool surface and validates arguments", async (t) => {
  const { client, requests } = await setup(t);
  const { tools } = await client.listTools();
  assert.equal(tools.length, 65);
  assert.equal(
    tools.some((tool) => tool.name === "get_reading_activity"),
    false,
  );
  assert.deepEqual(
    tools
      .filter((tool) => tool.annotations?.readOnlyHint === false)
      .map((tool) => tool.name)
      .sort(),
    [...WRITE_TOOLS].sort(),
  );
  for (const tool of tools) {
    assert.equal(typeof tool.annotations?.readOnlyHint, "boolean", tool.name);
    assert.equal(
      /^WRITE:/.test(tool.description ?? ""),
      WRITE_TOOLS.includes(tool.name),
      tool.name,
    );
  }
  assert.ok(
    tools.find((tool) => tool.name === "get_chapter")!.inputSchema.properties!.fileId,
  );
  const invalid = await client.callTool({
    name: "search_books",
    arguments: { query: "Book", limit: 21 },
  });
  assert.equal(invalid.isError, true);
  assert.equal(requests.length, 0);
});

test("tools/list marks external-provider tools open-world and request_book non-idempotent", async (t) => {
  const { client } = await setup(t);
  const { tools } = await client.listTools();
  const openWorld = new Set([
    "search_requestable_books",
    "search_author_metadata",
    "request_book",
  ]);
  for (const tool of tools)
    assert.equal(tool.annotations?.openWorldHint, openWorld.has(tool.name), tool.name);
  const request = tools.find((tool) => tool.name === "request_book")!.annotations!;
  assert.equal(request.destructiveHint, false);
  assert.equal(request.idempotentHint, false);
  for (const tool of tools.filter((candidate) => !WRITE_TOOLS.includes(candidate.name))) {
    assert.equal(tool.annotations?.readOnlyHint, true, tool.name);
    assert.equal(tool.annotations?.destructiveHint, false, tool.name);
  }
  const writes = (hint: "destructiveHint" | "idempotentHint") =>
    tools
      .filter((tool) => WRITE_TOOLS.includes(tool.name) && tool.annotations?.[hint])
      .map((tool) => tool.name)
      .sort();
  assert.deepEqual(writes("destructiveHint"), [
    "delete_annotation",
    "delete_collection",
    "remove_books_from_collection",
    "set_rating",
    "set_read_status",
    "update_annotation_style",
    "update_collection",
  ]);
  assert.deepEqual(writes("idempotentHint"), [
    "add_books_to_collection",
    "delete_annotation",
    "delete_collection",
    "remove_books_from_collection",
    "set_rating",
    "set_read_status",
    "update_annotation_style",
    "update_collection",
  ]);
});

test("MCP query calls preserve nested rules and map pages exactly once", async (t) => {
  const { client, requests } = await setup(t);
  const filter = {
    type: "group",
    join: "AND",
    rules: [{ type: "rule", field: "custom:3", operator: "gt", value: 2 }],
  };
  const data = payload(
    await client.callTool({
      name: "query_books",
      arguments: { filter, page: 2, size: 10, randomSeed: 123 },
    }),
  );
  assert.equal(data.page, 2);
  assert.equal(data.books[0].seriesIndex, "1.10");
  assert.deepEqual(requests[0], {
    path: "/books/query",
    method: "POST",
    body: {
      filter,
      sort: [{ field: "addedAt", dir: "desc" }],
      randomSeed: 123,
      pagination: { page: 1, size: 10 },
    },
  });
  const invalid = await client.callTool({
    name: "query_books",
    arguments: { sort: [{ field: "collectionOrder", dir: "asc" }] },
  });
  assert.equal(invalid.isError, true);
  assert.equal(requests.length, 1);
});

test("MCP shelf calls use the real HTTP wrapper and preserve null totals", async (t) => {
  const { client } = await setup(t);
  const data = payload(
    await client.callTool({ name: "get_book_shelf", arguments: { type: "random" } }),
  );
  assert.equal(data.total, null);
  assert.equal(data.count, 1);
  assert.equal(data.books[0].hasEpub, true);
});

test("MCP EPUB text retains explicit book and file identity for coverless books", async (t) => {
  const { client, requests } = await setup(t);
  const chapters = payload(
    await client.callTool({
      name: "list_chapters",
      arguments: { bookId: 327, fileId: 69 },
    }),
  );
  assert.equal(chapters.fileId, 69);
  assert.ok(
    chapters.chapters.every((chapter: Record<string, unknown>) => !("text" in chapter)),
  );
  const chapter = payload(
    await client.callTool({
      name: "get_chapter",
      arguments: { bookId: 327, fileId: 69, chapter: 0, maxChars: 30 },
    }),
  );
  assert.equal(chapter.fileId, 69);
  assert.ok(chapter.returnedChars <= 30);
  assert.ok(
    requests
      .filter((request) => request.path.startsWith("/epub/"))
      .every(
        (request) =>
          request.path.startsWith("/epub/327/") && request.path.endsWith("fileId=69"),
      ),
  );
});

test("a book replaced between reads is refused instead of mixing snapshots", async (t) => {
  const { client, requests } = await setup(t, true);
  const result = await client.callTool({
    name: "get_chapter",
    arguments: { bookId: 327, fileId: 69, chapter: 0 },
  });
  assert.equal(result.isError, true);
  const text = (result.content as Array<{ text: string }>)[0].text;
  assert.match(text, /changed while its text was being extracted; try again/);
  assert.doesNotMatch(text, /Old passage/);
  // One authorization read, one re-check after the build.
  assert.equal(requests.filter((request) => request.path === "/books/327").length, 2);
});

test("collapsed query cards retain series navigation, group counts and underlying book totals", async (t) => {
  const { client } = await setup(t);
  const data = payload(
    await client.callTool({ name: "query_books", arguments: { collapseSeries: true } }),
  );
  assert.equal(data.total, 1);
  assert.equal(data.bookTotal, 3);
  const group = data.books[0];
  assert.equal(group.seriesId, 12);
  assert.equal(group.collapsedSeries.bookCount, 3);
  assert.equal(group.collapsedSeries.readCount, 1);
  assert.equal(group.collapsedSeries.firstUnreadBookId, 328);
  assert.equal(group.collapsedSeries.coverBookIds, undefined);
});

test("MCP App-Attest replacements use batch widgets and the smart-scope query POST", async (t) => {
  const { client, requests } = await setup(t);
  const reading = payload(
    await client.callTool({ name: "list_currently_reading", arguments: {} }),
  );
  assert.equal(reading.books[0].readFileId, 69);
  const scope = payload(
    await client.callTool({
      name: "get_smart_scope_books",
      arguments: { scopeId: 5, page: 3, size: 10 },
    }),
  );
  assert.equal(scope.page, 3);
  assert.equal(scope.books[0].bookId, 327);
  assert.deepEqual(requests, [
    {
      path: "/dashboard/widgets/batch",
      method: "POST",
      body: { widgets: ["currently-reading"] },
    },
    {
      path: "/smart-scopes/5/books/query",
      method: "POST",
      body: { sort: [], pagination: { page: 2, size: 10 } },
    },
  ]);
});

test("initialize returns short server instructions covering IDs, the read flow and writes", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "bookorbit-instructions-"));
  const api = new BookOrbitClient({
    baseUrl: "https://synthetic.invalid",
    token: "synthetic-session",
    fetchImpl: (async () => {
      throw new Error("initialize must not call BookOrbit");
    }) as unknown as typeof fetch,
  });
  const server = buildServer(api, new BookService(api, new BookCache(dir)));
  const client = new Client({ name: "test-client", version: "1" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  t.after(async () => {
    await client.close();
    await server.close();
    await rm(dir, { recursive: true, force: true });
  });
  const instructions = client.getInstructions() ?? "";
  assert.ok(instructions.length > 0 && instructions.length <= 600, instructions);
  for (const name of ["search_library", "search_books", "query_books"])
    assert.ok(instructions.includes(name), name);
  assert.match(instructions, /get_book.*list_chapters.*get_chapter/s);
  assert.match(instructions, /request_book.*WRITE.*explicit/is);
  const { tools } = await client.listTools();
  const names = new Set(tools.map((tool) => tool.name));
  for (const name of instructions.match(/\b[a-z]+(?:_[a-z]+)+\b/g) ?? [])
    assert.ok(names.has(name), `instructions name an unknown tool: ${name}`);
});

test("MCP PDF text is downloaded through the reader serve route and paged whole", async (t) => {
  const { client, requests } = await setup(t);
  const chapters = payload(
    await client.callTool({ name: "list_chapters", arguments: { bookId: 328 } }),
  );
  assert.equal(chapters.format, "pdf");
  assert.equal(chapters.fileId, 80);
  assert.deepEqual(
    chapters.chapters.map((c: { label: string }) => c.label),
    ["Page 1", "Body"],
  );
  let offset: number | null = 0;
  let whole = "";
  while (offset !== null) {
    const page = payload(
      await client.callTool({
        name: "get_book_text",
        arguments: { bookId: 328, offset, maxChars: 16 },
      }),
    );
    whole += page.text;
    offset = page.nextOffset;
  }
  assert.equal(
    whole,
    "[Page 1]\nSynthetic PDF opening.\n\n[Page 2]\nSynthetic PDF body text.",
  );
  assert.equal(
    requests.filter((request) => request.path === "/books/files/80/serve").length,
    1,
  );
  assert.ok(!requests.some((request) => request.path.startsWith("/epub/")));
  assert.ok(!requests.some((request) => request.path.includes("/download")));
});

/** buildServer as stdio and HTTP mode build it, over a client that must not be called. */
async function connectBuilt(t: TestContext, options?: { readOnly?: boolean }) {
  const dir = await mkdtemp(join(tmpdir(), "bookorbit-read-only-"));
  const api = new BookOrbitClient({
    baseUrl: "https://synthetic.invalid",
    token: "synthetic-session",
    fetchImpl: (async () => {
      throw new Error("tools/list must not call BookOrbit");
    }) as unknown as typeof fetch,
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
  return client;
}

test("read-only mode registers no write tool and its instructions do not mention writes", async (t) => {
  const full = await connectBuilt(t);
  const fullNames = (await full.listTools()).tools.map((tool) => tool.name);
  const client = await connectBuilt(t, { readOnly: true });
  const { tools } = await client.listTools();
  const names = tools.map((tool) => tool.name);
  assert.equal(names.length, fullNames.length - WRITE_TOOLS.length);
  assert.deepEqual(
    names,
    fullNames.filter((name) => !WRITE_TOOLS.includes(name)),
  );
  for (const tool of tools) {
    assert.equal(tool.annotations?.readOnlyHint, true, tool.name);
    assert.doesNotMatch(tool.description ?? "", /^WRITE:/, tool.name);
  }
  const instructions = client.getInstructions() ?? "";
  assert.match(instructions, /get_book.*list_chapters.*get_chapter/s);
  assert.doesNotMatch(instructions, /WRITE|request_book|change server state/i);
  for (const name of instructions.match(/\b[a-z]+(?:_[a-z]+)+\b/g) ?? [])
    assert.ok(names.includes(name), `instructions name an unknown tool: ${name}`);
  // Calling a write tool fails as an unknown tool rather than reaching BookOrbit.
  const refused = await client
    .callTool({ name: "set_rating", arguments: { bookIds: [1], rating: 5 } })
    .then(
      (result) => result.isError === true,
      () => true,
    );
  assert.equal(refused, true);
});

test("the default (writes enabled) server lists every write tool", async (t) => {
  const client = await connectBuilt(t, { readOnly: false });
  const names = (await client.listTools()).tools.map((tool) => tool.name);
  for (const name of WRITE_TOOLS) assert.ok(names.includes(name), name);
});
