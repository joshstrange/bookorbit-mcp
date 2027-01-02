import { test } from "node:test";
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { BookOrbitClient, BookOrbitError } from "../src/bookorbit-client.js";

const searchResult = {
  id: 1,
  title: "Book",
  seriesName: null,
  authors: [],
  libraryId: 1,
  libraryName: "Synthetic",
  updatedAt: null,
  formats: ["epub"],
};
const credentials = (accessToken: string) => ({
  accessToken,
  refreshToken: "REFRESH",
  accessTokenExpiresAt: "2099-01-01T00:00:00.000Z",
  refreshTokenExpiresAt: "2099-02-01T00:00:00.000Z",
  sessionId: 1,
  user: { id: 12 },
});
type Handler = (url: string, init: RequestInit) => Response | Promise<Response>;

function json(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
    ...init,
  });
}

function mockFetch(handler: Handler): { fetch: typeof fetch; calls: string[] } {
  const calls: string[] = [];
  const fn = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = typeof input === "string" ? input : input.toString();
    calls.push(`${init.method ?? "GET"} ${url}`);
    return handler(url, init);
  }) as unknown as typeof fetch;
  return { fetch: fn, calls };
}

test("normalizes trailing slash in base URL", async () => {
  const { fetch, calls } = mockFetch(() => json([]));
  const client = new BookOrbitClient({
    baseUrl: "https://ex.com/",
    token: "t",
    fetchImpl: fetch,
  });
  await client.searchBooks("hi");
  assert.equal(calls[0], "GET https://ex.com/api/v1/books/search?q=hi");
});

test("sends Bearer token and uses q param", async () => {
  let authHeader: string | null = null;
  const { fetch } = mockFetch((_url, init) => {
    authHeader = new Headers(init.headers).get("authorization");
    return json([searchResult]);
  });
  const client = new BookOrbitClient({
    baseUrl: "https://ex.com",
    token: "abc",
    fetchImpl: fetch,
  });
  const res = await client.searchBooks("dune", 5);
  assert.equal(authHeader, "Bearer abc");
  assert.equal(res[0].title, "Book");
});

test("logs in with native credentials and retries once on 401", async () => {
  let loggedIn = false;
  let refreshed = false;
  const { fetch, calls } = mockFetch((url) => {
    if (url.endsWith("/auth/login")) {
      loggedIn = true;
      return json(credentials("access-1"), {
        headers: {
          "content-type": "application/json",
          "set-cookie": "refresh_token=REFRESH; Path=/api/v1/auth; HttpOnly",
        },
      });
    }
    if (url.endsWith("/auth/refresh")) {
      refreshed = true;
      return json(credentials("access-2"));
    }
    if (url.includes("/books/search")) {
      // First data call (with access-1) fails; second (access-2) succeeds.
      return refreshed
        ? json([{ ...searchResult, id: 9 }])
        : new Response("nope", { status: 401 });
    }
    return new Response("not found", { status: 404 });
  });

  const client = new BookOrbitClient({
    baseUrl: "https://ex.com",
    username: "u",
    password: "p",
    fetchImpl: fetch,
  });
  const res = await client.searchBooks("x");
  assert.ok(loggedIn, "should have logged in");
  assert.ok(refreshed, "should have refreshed on 401");
  assert.equal(res[0].id, 9);
  // login, first search (401), refresh, retried search
  assert.deepEqual(
    calls
      .filter((c) => c.includes("/auth/"))
      .map((c) => c.split(" ")[1].split("/api/v1")[1]),
    ["/auth/login", "/auth/refresh"],
  );
});

test("throws BookOrbitError with server message on non-2xx", async () => {
  const { fetch } = mockFetch(() =>
    json({ message: ["q must be a string"] }, { status: 400 }),
  );
  const client = new BookOrbitClient({
    baseUrl: "https://ex.com",
    token: "t",
    fetchImpl: fetch,
  });
  await assert.rejects(
    () => client.searchBooks("x"),
    (err: unknown) =>
      err instanceof BookOrbitError &&
      err.status === 400 &&
      /q must be a string/.test(err.message),
  );
});

test("annotation endpoints hit the right paths with Bearer auth", async () => {
  let authHeader: string | null = null;
  const { fetch, calls } = mockFetch((url, init) => {
    authHeader = new Headers(init.headers).get("authorization");
    if (url.includes("/annotations/books"))
      return json([{ bookId: 116, bookTitle: "Synthetic", author: null, count: 15 }]);
    if (url.includes("/books/116/annotations"))
      return json({
        items: [],
        total: 0,
        page: 1,
        pageSize: 25,
        stats: {
          totalHighlights: 0,
          colorBreakdown: [],
          originBreakdown: [],
          chaptersWithHighlights: 0,
          highlightsWithNotes: 0,
          highlightsNeedingReview: 0,
          chapters: [],
          chapterBreakdown: [],
          activity: [],
        },
      });
    return json({
      items: [],
      total: 0,
      page: 1,
      pageSize: 25,
      stats: { books: 0, withNotes: 0, originBreakdown: [] },
    });
  });
  const client = new BookOrbitClient({
    baseUrl: "https://ex.com",
    token: "abc",
    fetchImpl: fetch,
  });

  const books = await client.listAnnotatedBooks();
  assert.equal(books[0].bookId, 116);
  assert.equal(authHeader, "Bearer abc");
  assert.equal(calls.at(-1), "GET https://ex.com/api/v1/annotations/books?limit=20");

  await client.getAnnotations(116);
  assert.equal(
    calls.at(-1),
    "GET https://ex.com/api/v1/books/116/annotations?page=1&pageSize=25",
  );

  await client.listAnnotations({ page: 2, pageSize: 5, bookId: 116 });
  assert.equal(
    calls.at(-1),
    "GET https://ex.com/api/v1/annotations?page=2&pageSize=5&bookId=116",
  );

  await client.listAnnotations();
  assert.equal(calls.at(-1), "GET https://ex.com/api/v1/annotations?page=1&pageSize=25");
});

test("suggestMetadata maps kind to path and sends q", async () => {
  const { fetch, calls } = mockFetch(() => json([{ name: "Author Name" }]));
  const client = new BookOrbitClient({
    baseUrl: "https://ex.com",
    token: "t",
    fetchImpl: fetch,
  });

  await client.suggestMetadata("authors", "sand");
  assert.equal(calls.at(-1), "GET https://ex.com/api/v1/metadata/authors?q=sand");

  await client.suggestMetadata("genres", "sci fi");
  // The space is URL-encoded as "+".
  assert.equal(calls.at(-1), "GET https://ex.com/api/v1/metadata/genres?q=sci+fi");
});

test("dashboard, shelf, collection and author-metadata build the right paths", async () => {
  const { fetch, calls } = mockFetch((url) =>
    url.includes("/scrollers/")
      ? json({ books: [], total: 0 })
      : url.endsWith("/widgets/batch")
        ? json({ items: [{ type: "reading-streak", failed: false, data: {} }] })
        : json([]),
  );
  const client = new BookOrbitClient({
    baseUrl: "https://ex.com",
    token: "t",
    fetchImpl: fetch,
  });

  await client.getDashboardWidget("reading-streak");
  assert.equal(calls.at(-1), "POST https://ex.com/api/v1/dashboard/widgets/batch");
  await client.getDashboardWidget("neglected-gems");
  assert.equal(
    calls.at(-1),
    "GET https://ex.com/api/v1/dashboard/widgets/neglected-gems",
  );

  // No opts → bare path.
  await client.getBookShelf("recently-added");
  assert.equal(
    calls.at(-1),
    "GET https://ex.com/api/v1/dashboard/scrollers/recently-added",
  );

  await client.getBookShelf("smart-scope", { limit: 10, smartScopeId: 3 });
  assert.equal(
    calls.at(-1),
    "GET https://ex.com/api/v1/dashboard/scrollers/smart-scope?limit=10&smartScopeId=3",
  );

  await client.getCollection(7);
  assert.equal(calls.at(-1), "GET https://ex.com/api/v1/collections/7");

  await client.searchAuthorMetadata("tolkien", { limit: 5 });
  assert.equal(
    calls.at(-1),
    "GET https://ex.com/api/v1/authors/metadata/search?q=tolkien&limit=5",
  );
});

test("getImage returns bytes + content type and maps cover/thumbnail paths", async () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
  const { fetch, calls } = mockFetch(
    () => new Response(png, { status: 200, headers: { "content-type": "image/png" } }),
  );
  const client = new BookOrbitClient({
    baseUrl: "https://ex.com",
    token: "t",
    fetchImpl: fetch,
  });

  const cover = await client.getBookCover(327, "full");
  assert.equal(calls.at(-1), "GET https://ex.com/api/v1/books/327/cover");
  assert.equal(cover.contentType, "image/png");
  assert.deepEqual([...cover.data], [...png]);

  await client.getBookCover(327, "thumbnail");
  assert.equal(calls.at(-1), "GET https://ex.com/api/v1/books/327/thumbnail");

  await client.getAuthorImage(192, "full");
  assert.equal(calls.at(-1), "GET https://ex.com/api/v1/authors/192/image");

  await client.getAuthorImage(192, "thumbnail");
  assert.equal(calls.at(-1), "GET https://ex.com/api/v1/authors/192/thumbnail");
});

test("encodes internal epub file paths but keeps slashes", async () => {
  const { fetch, calls } = mockFetch(
    () => new Response("<html>ok</html>", { status: 200 }),
  );
  const client = new BookOrbitClient({
    baseUrl: "https://ex.com",
    token: "t",
    fetchImpl: fetch,
  });
  const text = await client.getEpubFile(327, "OPS/xhtml/008 chapter001.xhtml");
  assert.match(text, /ok/);
  assert.equal(
    calls[0],
    "GET https://ex.com/api/v1/epub/327/file/OPS/xhtml/008%20chapter001.xhtml",
  );
});

test("book detail requests queue per book and continue after independent failures", async () => {
  let release!: () => void;
  let entered!: () => void;
  const firstResponse = new Promise<void>((resolve) => {
    release = resolve;
  });
  const firstRequest = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const detail = {
    ...searchResult,
    updatedAt: null,
    publishedYear: null,
    language: null,
    seriesName: null,
    seriesIndex: null,
    subtitle: null,
    publisher: null,
    description: null,
    genres: [],
    tags: [],
    files: [],
  };
  let sameBookCalls = 0;
  let version = "before initialization";
  const { fetch } = mockFetch(async (url) => {
    if (url.endsWith("/books/2")) return json({ ...detail, id: 2 });
    const title = version;
    switch (++sameBookCalls) {
      case 1:
        entered();
        await firstResponse;
        version = "after initialization";
        return json({ ...detail, title });
      case 2:
      case 3:
        return json({ message: "temporary error" }, { status: 503 });
      case 4:
      case 5:
        throw new DOMException("synthetic timeout", "TimeoutError");
      case 6:
        throw new Error("synthetic fetch exception");
      default:
        return json({ ...detail, title });
    }
  });
  const client = new BookOrbitClient({
    baseUrl: "https://ex.com",
    token: "t",
    retryDelayMs: 0,
    fetchImpl: fetch,
  });
  const first = client.getBook(1);
  await firstRequest;
  const queued = Promise.allSettled([
    client.getBook(1),
    client.getBook(1),
    client.getBook(1),
    client.getBook(1),
  ]);
  try {
    assert.equal((await client.getBook(2)).id, 2);
    await setImmediate();
    assert.equal(sameBookCalls, 1, "same-book reads wait for initialization");
  } finally {
    release();
  }
  assert.equal((await first).title, "before initialization");
  const [unavailable, timeout, exception, recovered] = await queued;
  assert.equal(unavailable.status, "rejected");
  assert.equal(timeout.status, "rejected");
  assert.equal(exception.status, "rejected");
  assert.deepEqual(recovered, {
    status: "fulfilled",
    value: { ...detail, title: version },
  });
  assert.equal((await client.getBook(1)).title, "after initialization");
  assert.equal(sameBookCalls, 8, "each call reaches REST, including the two retries");
});
