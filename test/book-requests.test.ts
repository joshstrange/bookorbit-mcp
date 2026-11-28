import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { BookOrbitClient } from "../src/bookorbit-client.js";
import type { BookService } from "../src/book-service.js";
import { registerTools } from "../src/tools.js";

const candidate = {
  provider: "openLibrary",
  providerId: "OL123W",
  title: "Synthetic Orbit",
  subtitle: "An example",
  authors: ["Test Author"],
  isbn13: "9780000000002",
  seriesName: "Test Series",
  seriesIndex: "1.5",
  publishedYear: 2026,
  language: "fr",
  coverUrl: "https://covers.invalid/orbit.jpg",
};
const owned = {
  ownedBookId: null,
  existingRequestId: null,
  existingRequestStatus: null,
  alreadySubscribed: false,
};
const destination = { libraryId: 7, libraryName: "Test Library", folderId: 8 };
const result = {
  request: {
    id: 101,
    title: candidate.title,
    authors: candidate.authors,
    mediaKind: "ebook",
    status: "pending",
    preferredFormats: ["epub"],
    targetLibraryId: 7,
    targetLibraryName: "Test Library",
    targetFolderId: 8,
    matchedBookId: null,
    statusReason: null,
    createdAt: "2026-10-02T00:00:00Z",
    updatedAt: "2026-10-02T00:00:00Z",
    subscribers: [{ username: "private", userId: 99 }],
    download: { url: "private" },
  },
  subscribed: false,
};
const resetError = () =>
  new TypeError("fetch failed", {
    cause: Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" }),
  });
function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}
function stream(events: string, chunkSize = events.length) {
  const bytes = new TextEncoder().encode(events);
  let index = 0;
  return new Response(
    new ReadableStream<Uint8Array>({
      pull(controller) {
        if (index >= bytes.length) return controller.close();
        controller.enqueue(bytes.slice(index, index + chunkSize));
        index += chunkSize;
      },
    }),
    { headers: { "Content-Type": "text/event-stream; charset=utf-8" } },
  );
}
async function setup(
  t: TestContext,
  override?: (
    path: string,
    init: RequestInit,
  ) => Response | Promise<Response> | undefined,
  auth: { username: string; password: string } | { token: string } = {
    token: "test-session",
  },
) {
  const calls: Array<{ path: string; method: string; body?: unknown }> = [];
  const fetchImpl = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const path = url.pathname.replace("/api/v1", "") + url.search;
    calls.push({
      path,
      method: init.method ?? "GET",
      body: init.body ? JSON.parse(String(init.body)) : undefined,
    });
    const response = await override?.(path, init);
    if (response) return response;
    if (path === "/book-requests/default-destinations")
      return json({ ebook: destination, audiobook: destination, comic: destination });
    if (path.startsWith("/metadata-fetch/stream?"))
      return stream(
        `: heartbeat\r\nevent: provider-status\r\ndata: {"provider":"google","outcome":"throttled"}\r\n\r\ndata: ${JSON.stringify(candidate)}\r\n\r\n`,
        1,
      );
    if (path.startsWith("/metadata-fetch/lookup?")) return json(candidate);
    if (path === "/book-requests/availability") return json([owned]);
    if (path === "/book-requests" && init.method === "POST") return json(result, 201);
    throw new Error(`unexpected HTTP ${path}`);
  }) as typeof fetch;
  const api = new BookOrbitClient({
    baseUrl: "https://test.invalid",
    ...auth,
    retryDelayMs: 0,
    fetchImpl,
  });
  const server = new McpServer({ name: "requests-test", version: "0.3.0" });
  registerTools(server, api, {} as BookService);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "requests-client", version: "1" });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  t.after(async () => {
    await client.close();
    await server.close();
  });
  return { client, calls };
}
function data(result: Awaited<ReturnType<Client["callTool"]>>) {
  assert.notEqual(result.isError, true, JSON.stringify(result.content));
  return JSON.parse((result.content as Array<{ text: string }>)[0].text);
}

test("request search consumes chunked SSE, keeps provider identity and reports availability without a submission", async (t) => {
  const { client, calls } = await setup(t);
  const out = data(
    await client.callTool({
      name: "search_requestable_books",
      arguments: { query: "Synthetic Orbit", author: "Test Author" },
    }),
  );
  assert.equal(out.results[0].providerKey, "openLibrary");
  assert.equal(out.results[0].providerId, "OL123W");
  assert.equal(out.results[0].availability.ownedBookId, null);
  assert.equal(out.destination.libraryId, 7);
  assert.ok(out.warnings.some((warning: string) => /google.*throttled/.test(warning)));
  const request = calls.find((call) => call.path.startsWith("/metadata-fetch/stream?"))!;
  assert.equal(
    new URL("https://test.invalid" + request.path).searchParams.get("mediaKind"),
    "ebook",
  );
  assert.deepEqual(
    calls.find((call) => call.path === "/book-requests/availability")!.body,
    {
      items: [
        {
          title: "Synthetic Orbit",
          author: "Test Author",
          isbn13: "9780000000002",
          providerKey: "openLibrary",
          providerId: "OL123W",
          mediaKind: "ebook",
        },
      ],
    },
  );
  assert.equal(calls.filter((call) => call.path === "/book-requests").length, 0);
});

test("the selected provider record is rehydrated into one normal EPUB request", async (t) => {
  const { client, calls } = await setup(t);
  const out = data(
    await client.callTool({
      name: "request_book",
      arguments: {
        providerKey: "openLibrary",
        providerId: "OL123W",
        language: "en",
        note: "Please add this book",
        targetLibraryId: 7,
        targetFolderId: 8,
      },
    }),
  );
  assert.equal(out.requestId, 101);
  assert.equal(out.status, "pending");
  assert.equal(out.subscribed, false);
  assert.equal(out.subscribers, undefined);
  assert.equal(out.download, undefined);
  const submitted = calls.filter((call) => call.path === "/book-requests");
  assert.equal(submitted.length, 1);
  assert.deepEqual(submitted[0].body, {
    title: "Synthetic Orbit",
    subtitle: "An example",
    authors: ["Test Author"],
    seriesName: "Test Series",
    isbn13: "9780000000002",
    publishedYear: 2026,
    coverUrl: "https://covers.invalid/orbit.jpg",
    providerKey: "openLibrary",
    providerId: "OL123W",
    mediaKind: "ebook",
    preferredFormats: ["epub"],
    language: "en",
    note: "Please add this book",
    targetLibraryId: 7,
    targetFolderId: 8,
  });
  assert.equal((submitted[0].body as Record<string, unknown>).selfServe, undefined);
  assert.equal((submitted[0].body as Record<string, unknown>).userId, undefined);
});

test("request defaults do not silently inherit an edition language and repeated work reports subscription", async (t) => {
  const { client, calls } = await setup(t, (path) =>
    path === "/book-requests" ? json({ ...result, subscribed: true }) : undefined,
  );
  const out = data(
    await client.callTool({
      name: "request_book",
      arguments: { providerKey: "openLibrary", providerId: "OL123W" },
    }),
  );
  assert.equal(out.subscribed, true);
  const body = calls.find((call) => call.path === "/book-requests")!.body as Record<
    string,
    unknown
  >;
  assert.equal(body.language, undefined);
  assert.equal(body.targetLibraryId, undefined);
});

test("missing or mismatched provider selections never create a request", async (t) => {
  for (const metadata of [null, { ...candidate, providerId: "WRONG" }]) {
    const { client, calls } = await setup(t, (path) =>
      path.startsWith("/metadata-fetch/lookup?") ? json(metadata) : undefined,
    );
    const out = await client.callTool({
      name: "request_book",
      arguments: { providerKey: "openLibrary", providerId: "OL123W" },
    });
    assert.equal(out.isError, true);
    assert.equal(calls.filter((call) => call.path === "/book-requests").length, 0);
  }
});

test("submission failures are not automatically retried", async (t) => {
  const { client, calls } = await setup(t, (path) =>
    path === "/book-requests"
      ? json(
          { message: "Choose a destination", errorCode: "SUBMIT_DESTINATION_REQUIRED" },
          400,
        )
      : undefined,
  );
  const out = await client.callTool({
    name: "request_book",
    arguments: { providerKey: "openLibrary", providerId: "OL123W" },
  });
  assert.equal(out.isError, true);
  assert.match(
    (out.content as Array<{ text: string }>)[0].text,
    /SUBMIT_DESTINATION_REQUIRED/,
  );
  assert.equal(calls.filter((call) => call.path === "/book-requests").length, 1);
});

test("request tools distinguish search from mutation and reject unselected records", async (t) => {
  const { client, calls } = await setup(t);
  const { tools } = await client.listTools();
  assert.equal(
    tools.find((tool) => tool.name === "search_requestable_books")?.annotations
      ?.readOnlyHint,
    true,
  );
  assert.equal(
    tools.find((tool) => tool.name === "request_book")?.annotations?.readOnlyHint,
    false,
  );
  const invalid = await client.callTool({
    name: "request_book",
    arguments: { providerKey: "openLibrary" },
  });
  assert.equal(invalid.isError, true);
  assert.equal(calls.length, 0);
});

test("request searches bound streamed output and cancel once enough choices arrive", async (t) => {
  let cancelled = false;
  const entries = [
    candidate,
    candidate,
    { ...candidate, providerId: "OL456W", title: "Café 🚀" },
    { ...candidate, providerId: "OL789W" },
  ];
  const body = entries.map((entry) => `data: ${JSON.stringify(entry)}\n\n`).join("");
  const { client, calls } = await setup(t, (path) => {
    if (path.startsWith("/metadata-fetch/stream?"))
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(body));
          },
          cancel() {
            cancelled = true;
          },
        }),
        { headers: { "Content-Type": "text/event-stream" } },
      );
    if (path === "/book-requests/availability") return json([owned, owned]);
  });
  const out = data(
    await client.callTool({
      name: "search_requestable_books",
      arguments: { query: "Orbit", limit: 2 },
    }),
  );
  assert.equal(out.count, 2);
  assert.equal(out.results[1].title, "Café 🚀");
  assert.equal(out.limitReached, true);
  assert.equal(cancelled, true);
  assert.equal(
    (
      calls.find((call) => call.path === "/book-requests/availability")!.body as {
        items: unknown[];
      }
    ).items.length,
    2,
  );
});

test("provider status messages cannot overwhelm the search output", async (t) => {
  const huge = "x".repeat(10000);
  const { client } = await setup(t, (path) =>
    path.startsWith("/metadata-fetch/stream?")
      ? stream(
          `event: provider-status\ndata: ${JSON.stringify({ provider: huge, outcome: "throttled" })}\n\ndata: ${JSON.stringify(candidate)}\n\n`,
        )
      : undefined,
  );
  const out = data(
    await client.callTool({
      name: "search_requestable_books",
      arguments: { query: "Orbit" },
    }),
  );
  assert.equal(out.count, 1);
  assert.ok(JSON.stringify(out).length < 6000);
});

test("request permission failures stop search before querying providers", async (t) => {
  const { client, calls } = await setup(t, (path) =>
    path === "/book-requests/default-destinations"
      ? json({ message: "Missing book_request_access permission" }, 403)
      : undefined,
  );
  const out = await client.callTool({
    name: "search_requestable_books",
    arguments: { query: "Orbit" },
  });
  assert.equal(out.isError, true);
  assert.equal(calls.length, 1);
});

test("a lost submission response reports an uncertain outcome and never repeats the write", async (t) => {
  t.mock.method(console, "error", () => undefined);
  const { client, calls } = await setup(t, (path) => {
    if (path === "/book-requests") throw new TypeError("connection lost");
  });
  const out = await client.callTool({
    name: "request_book",
    arguments: { providerKey: "openLibrary", providerId: "OL123W" },
  });
  assert.equal(out.isError, true);
  assert.match(
    (out.content as Array<{ text: string }>)[0].text,
    /confirm.*submission.*Check BookOrbit Requests/,
  );
  assert.equal(calls.filter((call) => call.path === "/book-requests").length, 1);
});

test("a reset during the provider lookup says the request was not sent", async (t) => {
  const lines = t.mock.method(console, "error", () => undefined);
  const { client, calls } = await setup(t, (path) => {
    if (path.startsWith("/metadata-fetch/lookup?")) throw resetError();
  });
  const out = await client.callTool({
    name: "request_book",
    arguments: { providerKey: "openLibrary", providerId: "OL123W" },
  });
  const text = (out.content as Array<{ text: string }>)[0].text;
  assert.equal(out.isError, true);
  assert.match(
    text,
    /^Error: The book request was not sent, so nothing changed: looking up the selected record failed first \(No response from BookOrbit for GET \/metadata-fetch\/lookup: fetch failed \(ECONNRESET\)\)\. Trying again is safe\./,
  );
  assert.match(text, /\nHint: The connection to BookOrbit was closed/);
  assert.doesNotMatch(text, /OL123W/, "the query string stays out of the message");
  assert.equal(calls.filter((call) => call.path === "/book-requests").length, 0);
  assert.equal(lines.mock.callCount(), 2);
  assert.doesNotMatch(String(lines.mock.calls[0].arguments[0]), /OL123W|openLibrary/);
});

test("a reset on the submission is not confirmed, with the cause and where to check", async (t) => {
  t.mock.method(console, "error", () => undefined);
  const { client, calls } = await setup(t, (path, init) => {
    if (path === "/book-requests" && init.method === "POST") throw resetError();
  });
  const out = await client.callTool({
    name: "request_book",
    arguments: { providerKey: "openLibrary", providerId: "OL123W" },
  });
  const text = (out.content as Array<{ text: string }>)[0].text;
  assert.match(
    text,
    /^Error: Could not confirm the book request submission; BookOrbit may or may not have created it \(No response from BookOrbit for POST \/book-requests: fetch failed \(ECONNRESET\)\)\. Check BookOrbit Requests \(list_my_book_requests\) before retrying\./,
  );
  assert.match(text, /\nHint: The connection to BookOrbit was closed/);
  assert.equal(calls.filter((call) => call.path === "/book-requests").length, 1);
});

test("a refused connection on the submission says the request was not sent", async (t) => {
  t.mock.method(console, "error", () => undefined);
  const { client, calls } = await setup(t, (path, init) => {
    if (path === "/book-requests" && init.method === "POST")
      throw new TypeError("fetch failed", {
        cause: Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:1"), {
          code: "ECONNREFUSED",
        }),
      });
  });
  const out = await client.callTool({
    name: "request_book",
    arguments: { providerKey: "openLibrary", providerId: "OL123W" },
  });
  const text = (out.content as Array<{ text: string }>)[0].text;
  assert.match(
    text,
    /^Error: The book request was not sent, so nothing changed: BookOrbit could not be reached \(No response from BookOrbit for POST \/book-requests: fetch failed \(ECONNREFUSED\)\)\. Trying again is safe\./,
  );
  assert.doesNotMatch(text, /Could not confirm|list_my_book_requests/);
  assert.equal(calls.filter((call) => call.path === "/book-requests").length, 1);
});

test("a 503 on the request write or availability check is never retried", async (t) => {
  const write = await setup(t, (path) =>
    path === "/book-requests" ? json({ message: "unavailable" }, 503) : undefined,
  );
  const out = await write.client.callTool({
    name: "request_book",
    arguments: { providerKey: "openLibrary", providerId: "OL123W" },
  });
  assert.equal(out.isError, true);
  assert.equal(write.calls.filter((call) => call.path === "/book-requests").length, 1);

  const availability = await setup(t, (path) =>
    path === "/book-requests/availability"
      ? json({ message: "unavailable" }, 503)
      : undefined,
  );
  const search = await availability.client.callTool({
    name: "search_requestable_books",
    arguments: { query: "Orbit" },
  });
  assert.equal(search.isError, true);
  assert.equal(
    availability.calls.filter((call) => call.path === "/book-requests/availability")
      .length,
    1,
  );
});

test("a provider's sparse detail lookup retains the selected search metadata", async (t) => {
  const { client, calls } = await setup(t, (path) =>
    path.startsWith("/metadata-fetch/lookup?")
      ? json({
          provider: candidate.provider,
          providerId: candidate.providerId,
          title: candidate.title,
        })
      : undefined,
  );
  data(
    await client.callTool({
      name: "search_requestable_books",
      arguments: { query: "Synthetic Orbit" },
    }),
  );
  data(
    await client.callTool({
      name: "request_book",
      arguments: { providerKey: "openLibrary", providerId: "OL123W" },
    }),
  );
  const payload = calls.find((call) => call.path === "/book-requests")!.body as Record<
    string,
    unknown
  >;
  assert.deepEqual(payload.authors, ["Test Author"]);
  assert.equal(payload.isbn13, "9780000000002");
  assert.equal(payload.language, undefined);
});

test("expired selection metadata requires a new search before submitting a sparse lookup", async (t) => {
  let now = 1000000;
  t.mock.method(Date, "now", () => now);
  const { client, calls } = await setup(t, (path) =>
    path.startsWith("/metadata-fetch/lookup?")
      ? json({
          provider: candidate.provider,
          providerId: candidate.providerId,
          title: candidate.title,
        })
      : undefined,
  );
  data(
    await client.callTool({
      name: "search_requestable_books",
      arguments: { query: "Orbit" },
    }),
  );
  now += 16 * 60 * 1000;
  const out = await client.callTool({
    name: "request_book",
    arguments: { providerKey: "openLibrary", providerId: "OL123W" },
  });
  assert.equal(out.isError, true);
  assert.match((out.content as Array<{ text: string }>)[0].text, /Search again/);
  assert.equal(calls.filter((call) => call.path === "/book-requests").length, 0);
});

test("external metadata providers are searchable, reported and requestable", async (t) => {
  const external = { ...candidate, provider: "example-catalog", providerId: "ext-1" };
  const events = [
    `event: provider-status\ndata: ${JSON.stringify({ provider: "example-catalog", outcome: "timeout" })}\n\n`,
    `data: ${JSON.stringify(external)}\n\n`,
    `data: ${JSON.stringify({ ...candidate, provider: "openlibrary", providerId: "x" })}\n\n`,
    `data: ${JSON.stringify({ ...candidate, provider: "Not_A_Key", providerId: "y" })}\n\n`,
  ].join("");
  const { client, calls } = await setup(t, (path) => {
    if (path.startsWith("/metadata-fetch/stream?")) return stream(events);
    if (path.startsWith("/metadata-fetch/lookup?")) return json(external);
  });
  const out = data(
    await client.callTool({
      name: "search_requestable_books",
      arguments: { query: "Orbit", providers: ["example-catalog", "hardcover"] },
    }),
  );
  const search = calls.find((call) => call.path.startsWith("/metadata-fetch/stream?"))!;
  assert.equal(
    new URLSearchParams(search.path.split("?")[1]).get("providers"),
    "example-catalog,hardcover",
  );
  assert.equal(out.count, 1);
  assert.equal(out.results[0].providerKey, "example-catalog");
  assert.ok(out.warnings.includes("example-catalog: timeout"));
  const made = data(
    await client.callTool({
      name: "request_book",
      arguments: { providerKey: "example-catalog", providerId: "ext-1" },
    }),
  );
  assert.equal(made.requestId, 101);
  const lookup = calls.find((call) => call.path.startsWith("/metadata-fetch/lookup?"))!;
  assert.equal(lookup.path, "/metadata-fetch/lookup?provider=example-catalog&id=ext-1");
  const submit = calls.find((call) => call.path === "/book-requests")!;
  assert.equal((submit.body as { providerKey: string }).providerKey, "example-catalog");
});

test("provider keys follow the upstream built-in and external key syntax", async (t) => {
  const { client, calls } = await setup(t);
  for (const providerKey of [
    "any",
    "openlibrary",
    "external",
    "Example",
    "x",
    "a".repeat(33),
  ]) {
    const result = await client.callTool({
      name: "request_book",
      arguments: { providerKey, providerId: "id" },
    });
    assert.equal(result.isError, true, providerKey);
  }
  assert.equal(calls.length, 0);
  const tools = (await client.listTools()).tools;
  const description = JSON.stringify(
    tools.find((tool) => tool.name === "request_book")?.inputSchema,
  );
  assert.match(description, /openLibrary/);
  assert.match(description, /external/i);
});

test("provider IDs longer than the request DTO allows are skipped, not sent to availability", async (t) => {
  const long = { ...candidate, provider: "example-catalog", providerId: "x".repeat(300) };
  const { client, calls } = await setup(t, (path) =>
    path.startsWith("/metadata-fetch/stream?")
      ? stream(`data: ${JSON.stringify(long)}\n\ndata: ${JSON.stringify(candidate)}\n\n`)
      : undefined,
  );
  const out = data(
    await client.callTool({
      name: "search_requestable_books",
      arguments: { query: "Orbit" },
    }),
  );
  assert.equal(out.count, 1);
  assert.equal(out.results[0].providerId, "OL123W");
  const availability = calls.find((call) => call.path === "/book-requests/availability")!;
  assert.equal((availability.body as { items: unknown[] }).items.length, 1);
});

test("targetBookId joins the request to an existing book and is reported back", async (t) => {
  const { client, calls } = await setup(t, (path) =>
    path === "/book-requests"
      ? json(
          {
            ...result,
            request: { ...result.request, targetBookId: 555, targetFolderId: 9 },
          },
          201,
        )
      : undefined,
  );
  const out = data(
    await client.callTool({
      name: "request_book",
      arguments: { providerKey: "openLibrary", providerId: "OL123W", targetBookId: 555 },
    }),
  );
  assert.equal(out.targetBookId, 555);
  const body = calls.find((call) => call.path === "/book-requests")!.body as Record<
    string,
    unknown
  >;
  assert.equal(body.targetBookId, 555);
  assert.equal(body.mediaKind, "ebook");
  const plain = data(
    await (
      await setup(t)
    ).client.callTool({
      name: "request_book",
      arguments: { providerKey: "openLibrary", providerId: "OL123W" },
    }),
  );
  assert.equal(plain.targetBookId, null);
  const { tools } = await client.listTools();
  const description = tools.find((tool) => tool.name === "request_book")!.description!;
  assert.match(description, /targetBookId/);
  assert.match(description, /no ebook/i);
  assert.match(description, /default destination/);
  const invalid = await client.callTool({
    name: "request_book",
    arguments: { providerKey: "openLibrary", providerId: "OL123W", targetBookId: 0 },
  });
  assert.equal(invalid.isError, true);
});

test("a target book that already has an ebook is refused once, with a hint", async (t) => {
  const { client, calls } = await setup(t, (path) =>
    path === "/book-requests"
      ? json(
          {
            statusCode: 400,
            message: "That book already has a ebook",
            errorCode: "SUBMIT_TARGET_BOOK_HAS_MEDIUM",
            errorMeta: { mediaKind: "ebook" },
          },
          400,
        )
      : undefined,
  );
  const out = await client.callTool({
    name: "request_book",
    arguments: { providerKey: "openLibrary", providerId: "OL123W", targetBookId: 555 },
  });
  assert.equal(out.isError, true);
  const text = (out.content as Array<{ text: string }>)[0].text;
  assert.match(text, /SUBMIT_TARGET_BOOK_HAS_MEDIUM/);
  assert.match(text, /Hint: .*targetBookId/);
  assert.equal(calls.filter((call) => call.path === "/book-requests").length, 1);
});

test("a request refused with 401 whose re-login fails is reported as not submitted", async (t) => {
  const credentials = {
    accessToken: "synthetic-access",
    refreshToken: "synthetic-refresh",
    accessTokenExpiresAt: "2099-01-01T00:00:00.000Z",
    refreshTokenExpiresAt: "2099-02-01T00:00:00.000Z",
    sessionId: 1,
    user: { id: 12 },
  };
  const { client, calls } = await setup(
    t,
    (path, init) => {
      if (path === "/auth/login") return json(credentials);
      if (path === "/auth/refresh") return json({ message: "down" }, 503);
      if (path === "/book-requests" && init.method === "POST")
        return json({ statusCode: 401, message: "Unauthorized" }, 401);
      return undefined;
    },
    { username: "synthetic-user", password: "synthetic-password" },
  );
  const out = await client.callTool({
    name: "request_book",
    arguments: { providerKey: "openLibrary", providerId: "OL123W" },
  });
  assert.equal(out.isError, true);
  const text = (out.content as Array<{ text: string }>)[0].text;
  assert.match(text, /not submitted/i);
  assert.doesNotMatch(text, /Could not confirm/);
  assert.equal(calls.filter((call) => call.path === "/book-requests").length, 1);
});
