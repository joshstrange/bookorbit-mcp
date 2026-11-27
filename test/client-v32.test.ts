import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { BookOrbitClient, BookOrbitError } from "../src/bookorbit-client.js";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
const search = {
  id: 1,
  title: null,
  authors: [],
  seriesName: null,
  libraryId: 1,
  libraryName: "Synthetic",
  updatedAt: null,
  formats: ["epub"],
};
const card = {
  id: 1,
  title: null,
  authors: [],
  seriesIndex: "1.5",
  files: [{ id: 7, format: "epub", role: "primary", sizeBytes: 42 }],
};
const session = (token: string, refreshToken = "refresh-1", expired = false) => ({
  accessToken: token,
  refreshToken,
  accessTokenExpiresAt: expired ? "2020-01-01T00:00:00.000Z" : "2099-01-01T00:00:00.000Z",
  refreshTokenExpiresAt: "2099-02-01T00:00:00.000Z",
  sessionId: 1,
  user: { id: 12 },
});
type Handler = (url: URL, init: RequestInit) => Response | Promise<Response>;
const client = (handler: Handler, credentials = false, baseUrl = "https://ex.com/") =>
  new BookOrbitClient({
    baseUrl,
    ...(credentials ? { username: "u", password: "p" } : { token: "static" }),
    fetchImpl: (async (input, init = {}) =>
      handler(new URL(String(input)), init)) as typeof fetch,
  });

test("native login is singleflight and sends native credentials with a timeout", async () => {
  let logins = 0;
  const c = client(async (url, init) => {
    assert.ok(init.signal instanceof AbortSignal);
    if (url.pathname.endsWith("/auth/login")) {
      logins++;
      assert.deepEqual(JSON.parse(String(init.body)), {
        username: "u",
        password: "p",
        clientKind: "native",
        deviceLabel: "bookorbit-mcp",
      });
      await new Promise((resolve) => setTimeout(resolve, 10));
      return json(session("first"));
    }
    assert.equal(new Headers(init.headers).get("authorization"), "Bearer first");
    return json([search]);
  }, true);
  const results = await Promise.all([
    c.searchBooks("synthetic"),
    c.searchBooks("synthetic"),
  ]);
  assert.equal(logins, 1);
  assert.equal(results[0][0].title, null);
});

test("expired sessions refresh once and send the rotating refresh token in the body", async () => {
  let refreshes = 0;
  const c = client((url, init) => {
    if (url.pathname.endsWith("/auth/login"))
      return json(session("expired", "body-refresh", true));
    if (url.pathname.endsWith("/auth/refresh")) {
      refreshes++;
      assert.deepEqual(JSON.parse(String(init.body)), { refreshToken: "body-refresh" });
      assert.equal(new Headers(init.headers).get("cookie"), null);
      return json(session("fresh", "rotated"));
    }
    assert.equal(new Headers(init.headers).get("authorization"), "Bearer fresh");
    return json([search]);
  }, true);
  await Promise.all([c.searchBooks("synthetic"), c.searchBooks("synthetic")]);
  assert.equal(refreshes, 1);
});

test("late concurrent 401s retry the fresh session without rotating it twice", async () => {
  let refreshes = 0;
  let resolveLate!: (response: Response) => void;
  let oldCalls = 0;
  const c = client((url, init) => {
    if (url.pathname.endsWith("/auth/login")) return json(session("old"));
    if (url.pathname.endsWith("/auth/refresh")) {
      refreshes++;
      return json(session("new", "rotated"));
    }
    if (new Headers(init.headers).get("authorization") === "Bearer old") {
      oldCalls++;
      if (oldCalls === 2)
        return new Promise((resolve) => {
          resolveLate = resolve;
        });
      return json({ message: "expired" }, 401);
    }
    return json([search]);
  }, true);
  const a = c.searchBooks("synthetic");
  const b = c.searchBooks("synthetic");
  await a;
  resolveLate(json({ message: "expired" }, 401));
  await b;
  assert.equal(refreshes, 1);
});

test("refresh outages surface their code and retry delay without re-login", async () => {
  let logins = 0;
  const c = client((url) => {
    if (url.pathname.endsWith("/auth/login")) {
      logins++;
      return json(session("expired", "refresh", true));
    }
    return json(
      {
        message: "temporarily unavailable",
        errorCode: "UNAVAILABLE",
        retryAfterSeconds: 17,
      },
      503,
    );
  }, true);
  await assert.rejects(
    c.searchBooks("synthetic"),
    (error: unknown) =>
      error instanceof BookOrbitError &&
      error.status === 503 &&
      error.errorCode === "UNAVAILABLE" &&
      error.retryAfterSeconds === 17 &&
      /17/.test(error.message),
  );
  assert.equal(logins, 1);
});

test("refresh rejection re-logins while static 401s explain how to replace credentials", async () => {
  let logins = 0;
  const c = client((url) => {
    if (url.pathname.endsWith("/auth/login"))
      return json(session(++logins === 1 ? "old" : "new", "refresh", logins === 1));
    if (url.pathname.endsWith("/auth/refresh")) return json({ message: "revoked" }, 401);
    return json([search]);
  }, true);
  await c.searchBooks("synthetic");
  assert.equal(logins, 2);
  await assert.rejects(
    client(() => json({ message: "expired" }, 401)).searchBooks("synthetic"),
    /BOOKORBIT_TOKEN.*BOOKORBIT_USERNAME/,
  );
});

test("cache namespaces use the verified user and normalized URL without token material", async () => {
  let lookups = 0;
  const c = client((url) => {
    assert.ok(url.pathname.endsWith("/auth/me"));
    lookups++;
    return json({ id: 12 });
  });
  const expected = createHash("sha256")
    .update(JSON.stringify(["https://ex.com", 12]))
    .digest("hex");
  assert.deepEqual(await Promise.all([c.getCacheNamespace(), c.getCacheNamespace()]), [
    expected,
    expected,
  ]);
  assert.equal(lookups, 1);
});

test("browse maps public page one to wire zero and preserves page extensions", async () => {
  const c = client((url) => {
    assert.equal(url.searchParams.get("page"), "0");
    assert.equal(url.searchParams.get("completionStatus"), "has_gaps");
    return json({ items: [], total: 0, page: 0, size: 25, facets: { synthetic: true } });
  });
  const page = await c.listSeries({ page: 1, completionStatus: "has_gaps" });
  assert.equal(page.page, 1);
  assert.deepEqual(page.facets, { synthetic: true });
});

test("shelves use their envelope and nullable/string metadata validates", async () => {
  const c = client(() => json({ books: [card], total: null }));
  const shelf = await c.getBookShelf("recently-added");
  assert.equal(shelf.books[0].seriesIndex, "1.5");
  assert.equal(shelf.total, null);
  await assert.rejects(
    client(() => json({ books: [{ ...card, id: "wrong" }], total: 1 })).getBookShelf(
      "recently-added",
    ),
    /Invalid BookOrbit response/,
  );
});

test("search limits are constrained to the stable maximum", async () => {
  await assert.rejects(client(() => json([])).searchBooks("synthetic", 21), /20/);
});

test("file selection is identical for EPUB info and content and absent TOC is accepted", async () => {
  const urls: string[] = [];
  const c = client((url) => {
    urls.push(url.toString());
    return url.pathname.endsWith("/info")
      ? json({
          containerPath: "META-INF/container.xml",
          rootPath: "OPS",
          spine: [],
          manifest: [],
          metadata: {},
          toc: null,
        })
      : new Response("<p>Synthetic</p>");
  });
  assert.equal((await c.getEpubInfo(1, 7)).toc, null);
  await c.getEpubFile(1, "OPS/a b.xhtml", 7);
  assert.deepEqual(urls, [
    "https://ex.com/api/v1/epub/1/info?fileId=7",
    "https://ex.com/api/v1/epub/1/file/OPS/a%20b.xhtml?fileId=7",
  ]);
});

test("per-book annotations always request a paginated envelope and endpoint filters", async () => {
  const c = client((url) => {
    assert.equal(
      url.search,
      "?page=1&pageSize=25&bookFileId=7&search=synthetic&sortBy=position&hasNote=false",
    );
    return json({
      items: [],
      total: 30,
      page: 1,
      pageSize: 25,
      stats: {
        totalHighlights: 30,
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
  });
  assert.equal(
    (
      await c.getAnnotations(1, {
        bookFileId: 7,
        search: "synthetic",
        sortBy: "position",
        hasNote: false,
      })
    ).total,
    30,
  );
});

test("new read methods use stable routes, paging, and query body", async () => {
  const requests: Array<{ url: string; body?: unknown }> = [];
  const c = client((url, init) => {
    requests.push({
      url: url.pathname + url.search,
      ...(init.body ? { body: JSON.parse(String(init.body)) } : {}),
    });
    if (url.pathname.endsWith("/search"))
      return json({
        query: "syn",
        books: { items: [], total: 0 },
        authors: { items: [], total: 0 },
        series: { items: [], total: 0 },
      });
    if (url.pathname.endsWith("/query"))
      return json({ items: [card], total: 1, page: 0, size: 25 });
    if (url.pathname.endsWith("/reading-attempts"))
      return json({ items: [], total: 0, page: 2, pageSize: 5 });
    if (url.pathname.endsWith("/next")) return json({ next: null });
    return json([]);
  });
  await c.searchLibrary("syn", { libraryId: 1 });
  await c.queryBooks({});
  await c.listCustomMetadataFields();
  await c.getNextSeriesBook(2, 1);
  await c.getAnnotationOverview();
  await c.getBookmarks(1);
  await c.getReadingAttempts(1, { page: 2, pageSize: 5 });
  assert.deepEqual(requests, [
    { url: "/api/v1/search?q=syn&limit=5&libraryId=1" },
    {
      url: "/api/v1/books/query",
      body: {
        sort: [{ field: "addedAt", dir: "desc" }],
        pagination: { page: 0, size: 25 },
      },
    },
    { url: "/api/v1/custom-metadata/fields/active" },
    { url: "/api/v1/series/2/books/1/next?formatGroup=epub" },
    { url: "/api/v1/annotations/overview" },
    { url: "/api/v1/books/1/bookmarks" },
    { url: "/api/v1/books/1/reading-attempts?page=2&pageSize=5" },
  ]);
  assert.equal("getReadingActivity" in c, false);
});

test("book detail rejects missing user-visible identity metadata and author strings", async () => {
  const book = {
    ...card,
    files: [
      {
        ...card.files[0],
        filename: "synthetic.epub",
        absolutePath: "/synthetic/synthetic.epub",
        durationSeconds: null,
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    ],
    subtitle: null,
    publisher: null,
    description: null,
    publishedYear: null,
    language: null,
    seriesName: null,
    genres: [],
    tags: [],
    libraryId: 1,
    updatedAt: null,
    authors: [{ id: 2, name: "Synthetic Author", sortName: null }],
  };
  assert.equal(
    (await client(() => json(book)).getBook(1)).authors[0].name,
    "Synthetic Author",
  );
  const { libraryId: _libraryId, ...missingLibrary } = book;
  await assert.rejects(client(() => json(missingLibrary)).getBook(1), /libraryId/);
  await assert.rejects(
    client(() => json({ ...book, authors: ["Synthetic Author"] })).getBook(1),
    /authors/,
  );
});

test("book detail files carry the optional fileHash and contentVersion fingerprints", async () => {
  const file = {
    ...card.files[0],
    filename: "synthetic.epub",
    absolutePath: "/synthetic/synthetic.epub",
    durationSeconds: null,
    createdAt: "2026-01-01T00:00:00.000Z",
  };
  const book = {
    ...card,
    files: [{ ...file, fileHash: "abc123", contentVersion: "2026-01-02T00:00:00.000Z" }],
    subtitle: null,
    publisher: null,
    description: null,
    publishedYear: null,
    language: null,
    seriesName: null,
    genres: [],
    tags: [],
    libraryId: 1,
    updatedAt: null,
    authors: [],
  };
  const parsed = await client(() => json(book)).getBook(1);
  assert.equal(parsed.files[0].fileHash, "abc123");
  assert.equal(parsed.files[0].contentVersion, "2026-01-02T00:00:00.000Z");
  // Both are optional upstream, and fileHash may be null.
  await client(() => json({ ...book, files: [{ ...file, fileHash: null }] })).getBook(1);
  await client(() => json({ ...book, files: [file] })).getBook(1);
  for (const bad of [{ fileHash: 7 }, { contentVersion: false }])
    await assert.rejects(
      client(() => json({ ...book, files: [{ ...file, ...bad }] })).getBook(1),
      new RegExp(Object.keys(bad)[0]),
    );
});

test("consumed progress and current resume fields reject malformed responses", async () => {
  await assert.rejects(
    client(() => json([{ fileId: "bad" }])).getReadingProgress(1),
    /Invalid BookOrbit response/,
  );
  await assert.rejects(
    client(() =>
      json({
        items: [
          {
            type: "currently-reading",
            failed: false,
            data: {
              books: [
                {
                  bookId: 1,
                  title: "Synthetic",
                  authors: [],
                  progress: null,
                  fileFormat: null,
                  hasCover: false,
                  fileId: null,
                  readFileId: "bad",
                  readFileFormat: null,
                  readAlongFileId: null,
                  hasAudio: false,
                },
              ],
            },
          },
        ],
      }),
    ).listCurrentlyReading(),
    /readFileId/,
  );
});

test("EPUB routes keep book identity 327 separate from selected file identity 69", async () => {
  const urls: string[] = [];
  const c = client((url) => {
    urls.push(url.pathname + url.search);
    return url.pathname.endsWith("/info")
      ? json({
          containerPath: "META-INF/container.xml",
          rootPath: "OPS",
          spine: [],
          manifest: [],
          metadata: {},
        })
      : new Response("<p>Synthetic</p>");
  });
  await c.getEpubInfo(327, 69);
  await c.getEpubFile(327, "OPS/chapter.xhtml", 69);
  assert.deepEqual(urls, [
    "/api/v1/epub/327/info?fileId=69",
    "/api/v1/epub/327/file/OPS/chapter.xhtml?fileId=69",
  ]);
});

test("password-login-disabled failure explains the native-token alternative", async () => {
  const c = client(
    (url) =>
      url.pathname.endsWith("/login-options")
        ? json({ passwordLoginEnabled: false })
        : json({ message: "disabled" }, 403),
    true,
  );
  await assert.rejects(
    c.searchBooks("synthetic"),
    /Password login is disabled.*BOOKORBIT_API_KEY.*BOOKORBIT_TOKEN/,
  );
});

test("data authentication retries stop after one fresh-session failure", async () => {
  let requests = 0;
  const c = client((url) => {
    if (url.pathname.endsWith("/login")) return json(session("old"));
    if (url.pathname.endsWith("/refresh")) return json(session("new"));
    requests++;
    return json({ message: "forbidden" }, 401);
  }, true);
  await assert.rejects(
    c.searchBooks("synthetic"),
    (error: unknown) => error instanceof BookOrbitError && error.status === 401,
  );
  assert.equal(requests, 2);
});

test("related/library/shelf navigation rejects missing required IDs", async () => {
  await assert.rejects(
    client(() => json([{ id: "bad", title: null, authors: [] }])).getRelatedBooks(
      1,
      "same_author",
    ),
    /Invalid BookOrbit response/,
  );
  await assert.rejects(
    client(() => json([{ name: "Synthetic", displayOrder: 1 }])).listLibraries(),
    /Invalid BookOrbit response/,
  );
  await assert.rejects(
    client(() => json([{ name: "Synthetic" }])).listCollections(),
    /Invalid BookOrbit response/,
  );
});

test("series completion fields preserve metadata while validating their consumed types", async () => {
  await assert.rejects(
    client(() =>
      json({
        items: [
          {
            id: 1,
            name: "Synthetic",
            bookCount: 1,
            readCount: 0,
            authors: [],
            coverBookIds: [],
            lastAddedAt: null,
            nextIndex: 1.5,
          },
        ],
        total: 1,
        page: 0,
        size: 25,
      }),
    ).listSeries(),
    /nextIndex/,
  );
});

test("native refresh rotation survives two successive data authentication failures", async () => {
  let dataRequests = 0;
  const refreshBodies: string[] = [];
  const c = client((url, init) => {
    if (url.pathname.endsWith("/login")) return json(session("a1", "r1"));
    if (url.pathname.endsWith("/refresh")) {
      assert.ok(init.signal instanceof AbortSignal);
      refreshBodies.push(JSON.parse(String(init.body)).refreshToken);
      return json(
        session(`a${refreshBodies.length + 1}`, `r${refreshBodies.length + 1}`),
      );
    }
    dataRequests++;
    return dataRequests % 2 === 1 ? json({}, 401) : json([search]);
  }, true);
  await c.searchBooks("synthetic");
  await c.searchBooks("synthetic");
  assert.deepEqual(refreshBodies, ["r1", "r2"]);
});

test("native login identity namespaces never call auth/me", async () => {
  const c = client((url) => {
    assert.equal(url.pathname, "/api/v1/auth/login");
    return json(session("fresh"));
  }, true);
  assert.equal(
    await c.getCacheNamespace(),
    createHash("sha256")
      .update(JSON.stringify(["https://ex.com", 12]))
      .digest("hex"),
  );
});

test("password-auth-disabled error code is actionable when login-options is unavailable", async () => {
  const c = client((url) => {
    if (url.pathname.endsWith("/login-options")) return json({}, 503);
    return json({ message: "disabled", errorCode: "password_auth_disabled" }, 403);
  }, true);
  await assert.rejects(
    c.searchBooks("synthetic"),
    /Password login is disabled.*BOOKORBIT_TOKEN/,
  );
});

test("explicit undefined pagination options still send the annotation envelope defaults", async () => {
  const c = client((url) => {
    assert.equal(url.searchParams.get("page"), "1");
    assert.equal(url.searchParams.get("pageSize"), "25");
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
  });
  await c.getAnnotations(1, { page: undefined, pageSize: undefined });
});

test("detail file properties used by reader fingerprints cannot silently disappear", async () => {
  const detail = {
    ...card,
    subtitle: null,
    publisher: null,
    description: null,
    publishedYear: null,
    language: null,
    seriesName: null,
    genres: [],
    tags: [],
    libraryId: 1,
    updatedAt: null,
    authors: [],
  };
  await assert.rejects(client(() => json(detail)).getBook(1), /filename/);
});

test("refresh expiry does not hide a non-401 refresh failure behind another login", async () => {
  let logins = 0;
  const c = client((url) => {
    if (url.pathname.endsWith("/login")) {
      logins++;
      return json({
        ...session("old", "expired", true),
        refreshTokenExpiresAt: "2020-01-02T00:00:00.000Z",
      });
    }
    if (url.pathname.endsWith("/refresh")) return json({ message: "unavailable" }, 503);
    return json([search]);
  }, true);
  await assert.rejects(
    c.searchBooks("synthetic"),
    (error: unknown) => error instanceof BookOrbitError && error.status === 503,
  );
  assert.equal(logins, 1);
});

test("EPUB info preserves a nullable cover path while keeping book and file IDs distinct", async () => {
  const c = client((url) => {
    assert.equal(url.pathname + url.search, "/api/v1/epub/327/info?fileId=69");
    return json({
      containerPath: "OPS/content.opf",
      rootPath: "OPS",
      spine: [],
      manifest: [],
      metadata: {},
      toc: null,
      coverPath: null,
    });
  });
  const info = await c.getEpubInfo(327, 69);
  assert.equal(info.coverPath, null);
});

const readingBook = {
  bookId: 101,
  title: "Synthetic Title",
  authors: ["Synthetic Author"],
  progress: 0.37,
  hasCover: true,
  fileId: 501,
  fileFormat: "m4b",
  readFileId: 502,
  readFileFormat: "epub",
  readAlongFileId: null,
  hasAudio: true,
};

test("currently reading uses the unguarded widget batch and unwraps its item", async () => {
  const requests: Array<{ method: string; url: string; body: unknown }> = [];
  const c = client((url, init) => {
    requests.push({
      method: init.method ?? "GET",
      url: url.pathname,
      body: init.body ? JSON.parse(String(init.body)) : undefined,
    });
    return json({
      items: [
        { type: "currently-reading", failed: false, data: { books: [readingBook] } },
      ],
    });
  });
  const result = await c.listCurrentlyReading();
  assert.deepEqual(requests, [
    {
      method: "POST",
      url: "/api/v1/dashboard/widgets/batch",
      body: { widgets: ["currently-reading"] },
    },
  ]);
  assert.equal(result.books[0].readFileId, 502);
  assert.equal(result.books[0].hasAudio, true);
});

test("a failed or missing batch widget is an error rather than empty data", async () => {
  await assert.rejects(
    client(() =>
      json({ items: [{ type: "currently-reading", failed: true, data: null }] }),
    ).listCurrentlyReading(),
    /currently-reading.*failed/,
  );
  await assert.rejects(
    client(() => json({ items: [] })).listCurrentlyReading(),
    /currently-reading/,
  );
  await assert.rejects(
    client(() =>
      json({ items: [{ type: "reading-goal", failed: true, data: null }] }),
    ).getDashboardWidget("reading-goal"),
    /reading-goal.*failed/,
  );
});

test("App-Attest-guarded widgets go through the batch while unguarded ones keep GET", async () => {
  const requests: string[] = [];
  const c = client((url, init) => {
    requests.push(
      `${init.method ?? "GET"} ${url.pathname}${init.body ? ` ${String(init.body)}` : ""}`,
    );
    if (url.pathname.endsWith("/batch"))
      return json({
        items: [{ type: "highlight-of-the-day", failed: false, data: null }],
      });
    return json({ totalBooks: 1 });
  });
  assert.equal(await c.getDashboardWidget("highlight-of-the-day"), null);
  assert.deepEqual(await c.getDashboardWidget("library-overview"), { totalBooks: 1 });
  assert.deepEqual(requests, [
    'POST /api/v1/dashboard/widgets/batch {"widgets":["highlight-of-the-day"]}',
    "GET /api/v1/dashboard/widgets/library-overview",
  ]);
});

test("smart scope books use the query POST with zero-based pages and the scope's sort", async () => {
  const requests: Array<{ method: string; url: string; body: unknown }> = [];
  const c = client((url, init) => {
    requests.push({
      method: init.method ?? "GET",
      url: url.pathname + url.search,
      body: init.body ? JSON.parse(String(init.body)) : undefined,
    });
    return json({ items: [card], total: 11, page: 1, size: 10 }, 201);
  });
  const page = await c.getSmartScopeBooks(3, { page: 2, size: 10, q: "syn" });
  assert.equal(page.page, 2);
  assert.equal(page.items[0].seriesIndex, "1.5");
  const filter = {
    type: "group" as const,
    join: "AND" as const,
    rules: [
      {
        type: "rule" as const,
        field: "format",
        operator: "includesAny",
        value: ["epub"],
      },
    ],
  };
  await c.getSmartScopeBooks(3, {
    filter,
    sort: [{ field: "title", dir: "asc" }],
  });
  assert.deepEqual(requests, [
    {
      method: "POST",
      url: "/api/v1/smart-scopes/3/books/query",
      body: { q: "syn", sort: [], pagination: { page: 1, size: 10 } },
    },
    {
      method: "POST",
      url: "/api/v1/smart-scopes/3/books/query",
      body: {
        filter,
        sort: [{ field: "title", dir: "asc" }],
        pagination: { page: 0, size: 25 },
      },
    },
  ]);
  await assert.rejects(
    c.getSmartScopeBooks(3, { sort: [{ field: "collectionOrder", dir: "asc" }] }),
    /collectionOrder/,
  );
  assert.equal(requests.length, 2);
});

test("linked-edition folding reaches every listing that supports it", async () => {
  const requests: Array<{ url: string; body?: unknown }> = [];
  const c = client((url, init) => {
    requests.push({
      url: url.pathname + url.search,
      ...(init.body ? { body: JSON.parse(String(init.body)) } : {}),
    });
    return json({ items: [], total: 0, bookTotal: 0, page: 0, size: 25 });
  });
  await c.queryBooks({ collapseLinked: true });
  await c.getSmartScopeBooks(3, { collapseLinked: true });
  await c.getSeriesBooks(2, { collapseLinked: true });
  await c.getAuthorBooks(4, { collapseLinked: false });
  assert.equal((requests[0].body as { collapseLinked: boolean }).collapseLinked, true);
  assert.equal((requests[1].body as { collapseLinked: boolean }).collapseLinked, true);
  assert.equal(requests[2].url, "/api/v1/series/2/books?page=0&collapseLinked=true");
  assert.equal(requests[3].url, "/api/v1/authors/4/books?page=0&collapseLinked=false");
});

test("new optional v3.10 fields validate when present and may be absent", async () => {
  const linkedCard = {
    ...card,
    editionName: "Full Cast",
    linked: {
      groupId: 4,
      memberCount: 2,
      books: [{ bookId: 2, libraryId: 1, formats: ["m4b"], mediaKind: "audiobook" }],
    },
  };
  const page = (item: unknown) => json({ items: [item], total: 1, page: 0, size: 25 });
  assert.equal(
    (await client(() => page(linkedCard)).queryBooks({})).items[0].linked?.groupId,
    4,
  );
  await assert.rejects(
    client(() => page({ ...linkedCard, linked: { groupId: "x" } })).queryBooks({}),
    /linked/,
  );
  const attempts = (items: unknown[]) => json({ items, total: 1, page: 1, pageSize: 25 });
  const attempt = {
    id: 1,
    bookId: 1,
    startedOn: null,
    endedOn: null,
    outcome: null,
    origin: "manual",
    externalProvider: null,
    externalId: null,
    totalSessions: 0,
    totalSeconds: 0,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
  };
  assert.equal(
    (await client(() => attempts([{ ...attempt, rating: 4 }])).getReadingAttempts(1))
      .items[0].rating,
    4,
  );
  await client(() => attempts([attempt])).getReadingAttempts(1);
  await assert.rejects(
    client(() => attempts([{ ...attempt, rating: "four" }])).getReadingAttempts(1),
    /rating/,
  );
});
