import { test } from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import { registerTools } from "../src/tools.js";
import { BookOrbitError, type BookOrbitClient } from "../src/bookorbit-client.js";
import type { BookService } from "../src/book-service.js";

function setup(overrides: Record<string, unknown> = {}) {
  const calls: Array<{ method: string; args: unknown[] }> = [];
  const book = {
    id: 3,
    title: null,
    authors: [{ id: 8, name: "Author", sortName: null }],
    libraryId: 1,
    seriesId: 2,
    seriesIndex: "1.10",
    seriesMemberships: [{ seriesId: 2, seriesIndex: "1.10" }],
    updatedAt: null,
    genres: [],
    tags: [],
    rating: 5,
    readStatus: "reading",
    customMetadata: [],
    files: [
      { id: 9, format: "epub", role: "primary", sizeBytes: 100, filename: "sample.epub" },
    ],
  };
  const client = {
    getBook: async () => book,
    getBookShelf: async () => ({
      books: [{ ...book, authors: ["Author"] }],
      total: null,
    }),
    getAnnotations: async (_bookId: number, opts: Record<string, unknown>) => {
      calls.push({ method: "getAnnotations", args: [opts] });
      return {
        items: [
          {
            id: 1,
            text: "passage",
            cfi: "epubcfi(/6/4)",
            jumpFileId: 9,
            positionStatus: "exact",
            highlightedAt: "2026-09-01",
            chapterIndex: 10,
          },
        ],
        total: 75,
        page: opts.page ?? 1,
        pageSize: opts.pageSize ?? 25,
        stats: {},
      };
    },
    listAnnotations: async (opts: unknown) => {
      calls.push({ method: "listAnnotations", args: [opts] });
      return { items: [], total: 0, page: 1, pageSize: 25, stats: {} };
    },
    listAnnotatedBooks: async (opts: unknown) => {
      calls.push({ method: "listAnnotatedBooks", args: [opts] });
      return [];
    },
    searchLibrary: async (query: string, opts: unknown) => {
      calls.push({ method: "searchLibrary", args: [query, opts] });
      return {
        query,
        books: {
          items: [
            {
              item: { ...book, authors: ["Author"], formats: ["epub"] },
              matchedField: "title",
              matchedText: "Book",
            },
          ],
          total: 1,
        },
        authors: { items: [], total: 0 },
        series: { items: [], total: 0 },
      };
    },
    queryBooks: async (opts: unknown) => {
      calls.push({ method: "queryBooks", args: [opts] });
      return { items: [{ ...book, authors: ["Author"] }], total: 1, page: 1, size: 25 };
    },
    listCustomMetadataFields: async () => [
      {
        id: 2,
        label: "Shelf",
        type: "text",
        displayOrder: 0,
        archivedAt: null,
        enabledLibraryIds: [1],
      },
    ],
    getNextSeriesBook: async () => ({
      next: { bookId: 4, fileId: 10, format: "mobi", title: "Next", seriesIndex: "1.11" },
    }),
    getAnnotationOverview: async () => ({ total: 75 }),
    getBookmarks: async () =>
      Array.from({ length: 30 }, (_, i) => ({
        id: i + 1,
        cfi: `epubcfi(${i})`,
        title: `Bookmark ${i}`,
      })),
    getReadingAttempts: async (_id: number, opts: unknown) => {
      calls.push({ method: "getReadingAttempts", args: [opts] });
      return { items: [], total: 0, page: 1, pageSize: 25 };
    },
    getSmartScopeBooks: async (id: number, opts: unknown) => {
      calls.push({ method: "getSmartScopeBooks", args: [id, opts] });
      return { items: [{ ...book, authors: ["Author"] }], total: 1, page: 1, size: 25 };
    },
    getReadingProgress: async () => [],
    getAudioProgress: async () => null,
    listLibraries: async () => [{ id: 1, name: "Library", displayOrder: 0 }],
    getLibraryStats: async () => ({ totalBooks: 1 }),
    ...overrides,
  } as unknown as BookOrbitClient;
  const handlers = new Map<string, (args: never) => Promise<unknown>>();
  const configs = new Map<
    string,
    { inputSchema: z.ZodRawShape; annotations?: Record<string, boolean> }
  >();
  const server = {
    registerTool(
      name: string,
      cfg: { inputSchema: z.ZodRawShape },
      fn: (args: never) => Promise<unknown>,
    ) {
      configs.set(name, cfg);
      handlers.set(name, fn);
    },
  };
  registerTools(server as never, client, {} as BookService);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const fn = handlers.get(name);
    assert.ok(fn, `missing tool ${name}`);
    const parsed = z.object(configs.get(name)!.inputSchema).parse(args);
    const result = (await fn(parsed as never)) as {
      isError?: boolean;
      content: Array<{ text: string }>;
    };
    return { result, data: result.isError ? null : JSON.parse(result.content[0].text) };
  };
  return { call, calls, configs };
}

test("shelves unwrap books and retain unknown totals", async () => {
  const { call } = setup();
  const { data } = await call("get_book_shelf", { type: "random" });
  assert.equal(data.count, 1);
  assert.equal(data.books[0].bookId, 3);
  assert.equal(data.total, null);
});
test("book detail exposes navigable identities and exact series labels", async () => {
  const { data } = await setup().call("get_book", { bookId: 3 });
  assert.equal(data.files[0].fileId, 9);
  assert.equal(data.libraryId, 1);
  assert.equal(data.authors[0].id, 8);
  assert.equal(data.seriesIndex, "1.10");
});
test("per-book annotations are bounded and preserve canonical file positions", async () => {
  const { call, calls } = setup();
  const { data } = await call("get_annotations", {
    bookId: 3,
    page: 2,
    bookFileId: 9,
    needsReview: true,
  });
  assert.equal(data.annotationCount, 75);
  assert.equal(data.page, 2);
  assert.equal(data.pageSize, 25);
  assert.equal(data.annotations[0].cfi, "epubcfi(/6/4)");
  assert.equal(data.annotations[0].jumpFileId, 9);
  assert.equal(data.annotations[0].positionStatus, "exact");
  assert.equal(data.annotations[0].highlightedAt, "2026-09-01");
  assert.deepEqual(calls[0].args, [
    { page: 2, pageSize: 25, bookFileId: 9, needsReview: true },
  ]);
});
test("annotation hub filters and facet limits are forwarded without conflating their APIs", async () => {
  const { call, calls } = setup();
  await call("list_annotations", {
    search: "space",
    origins: ["koreader"],
    status: "trashed",
  });
  assert.equal((calls[0].args[0] as Record<string, unknown>).search, "space");
  assert.deepEqual((calls[0].args[0] as Record<string, unknown>).origins, ["koreader"]);
  await call("list_annotated_books", { q: "Book", limit: 50, selectedId: 3 });
  assert.equal((calls[1].args[0] as Record<string, unknown>).limit, 50);
});
test("the new read tools are discoverable and queries have bounded defaults", async () => {
  const { call, calls, configs } = setup();
  for (const name of [
    "search_library",
    "query_books",
    "list_custom_metadata_fields",
    "get_next_series_book",
    "get_annotation_overview",
    "get_bookmarks",
    "get_reading_attempts",
  ])
    assert.ok(configs.has(name), name);
  // Every activity-* route requires App Attest since BookOrbit v3.7.
  assert.equal(configs.has("get_reading_activity"), false);
  await call("query_books", {});
  assert.deepEqual(calls[0].args, [
    { page: 1, size: 25, sort: [{ field: "addedAt", dir: "desc" }] },
  ]);
  const next = await call("get_next_series_book", { seriesId: 2, bookId: 3 });
  assert.equal(next.data.next.format, "mobi");
  assert.equal(next.data.next.hasEpub, undefined);
});
test("global search keeps group totals and field-match explanations", async () => {
  const { data } = await setup().call("search_library", { query: "Book" });
  assert.equal(data.books.total, 1);
  assert.equal(data.books.items[0].matchedField, "title");
  assert.equal(data.books.items[0].item.bookId, 3);
});
test("bookmarks are locally paged while attempts use server paging", async () => {
  const { call, calls } = setup();
  const { data } = await call("get_bookmarks", { bookId: 3, page: 2 });
  assert.equal(data.total, 30);
  assert.equal(data.bookmarks.length, 5);
  assert.equal(data.bookmarks[0].id, 26);
  await call("get_reading_attempts", { bookId: 3, page: 3, pageSize: 10 });
  assert.deepEqual(calls[0].args, [{ page: 3, pageSize: 10 }]);
});
test("optional reads do not hide authorization or server failures", async () => {
  const error = new BookOrbitError("denied", 403, "/books/3/audio-progress");
  const { call } = setup({
    getAudioProgress: async () => {
      throw error;
    },
  });
  const progress = await call("get_reading_progress", { bookId: 3 });
  assert.equal(progress.result.isError, true);
  const stats = await setup({
    getLibraryStats: async () => {
      throw error;
    },
  }).call("list_libraries");
  assert.equal(stats.result.isError, true);
});
test("tool hints identify writes and search rejects server-invalid limits", async () => {
  const { configs, call } = setup();
  for (const [name, cfg] of configs)
    assert.equal(
      cfg.annotations?.readOnlyHint,
      !String(cfg.description).startsWith("WRITE:"),
      name,
    );
  await assert.rejects(() => call("search_books", { query: "Book", limit: 21 }));
});

test("browse input limits match the published DTOs", async () => {
  const { call } = setup();
  await assert.rejects(() => call("list_authors", { minBookCount: 0 }));
});

test("author collapse preserves group totals without marking standalone books as collapsed", async () => {
  const grouped = setup({
    getAuthorBooks: async () => ({
      items: [
        {
          id: 3,
          title: "Book",
          authors: ["Author"],
          files: [],
          seriesId: 2,
          collapsedSeries: { bookCount: 3, readCount: 1 },
        },
      ],
      total: 1,
      bookTotal: 3,
      page: 1,
      size: 25,
    }),
  });
  const { data } = await grouped.call("get_author_books", {
    authorId: 8,
    collapseSeries: true,
  });
  assert.equal(data.bookTotal, 3);
  assert.equal(data.books[0].collapsedSeries.bookCount, 3);
  const standalone = await setup().call("query_books", {});
  assert.equal(standalone.data.books[0].collapsedSeries, undefined);
});

test("dashboard widgets drop the batch-less highlights kind", async () => {
  const { call, configs } = setup({ getDashboardWidget: async () => ({}) });
  await assert.rejects(() => call("get_dashboard_widget", { kind: "highlights" }));
  const { data } = await call("get_dashboard_widget", { kind: "reading-goal" });
  assert.equal(data.kind, "reading-goal");
  const description = (configs.get("get_dashboard_widget") as { description?: string })
    .description;
  assert.match(description ?? "", /list_annotations/);
});

test("a failed currently-reading widget surfaces as a tool error", async () => {
  const { call } = setup({
    listCurrentlyReading: async () => {
      throw new Error("BookOrbit could not load the currently-reading widget (failed)");
    },
  });
  const { result } = await call("list_currently_reading");
  assert.equal(result.isError, true);
});

test("smart scope books forward query filters and leave sort to the scope by default", async () => {
  const { call, calls } = setup();
  const filter = {
    type: "group",
    join: "AND",
    rules: [{ type: "rule", field: "format", operator: "includesAny", value: ["epub"] }],
  };
  const { data } = await call("get_smart_scope_books", { scopeId: 4, filter });
  assert.equal(data.books[0].bookId, 3);
  assert.deepEqual(calls[0].args, [4, { page: 1, size: 25, filter }]);
  await assert.rejects(() =>
    call("get_smart_scope_books", {
      scopeId: 4,
      sort: [{ field: "collectionOrder", dir: "asc" }],
    }),
  );
});

const member = {
  bookId: 202,
  libraryId: 2,
  libraryName: "Audio",
  title: "Synthetic Title",
  formats: ["m4b"],
  mediaKind: "audiobook",
  status: "present",
  isLead: false,
  editionName: "Full Cast",
  publisher: null,
  publishedYear: 2010,
  originalPublishedYear: 1999,
  narrators: ["Synthetic Narrator"],
  coverUpdatedAt: "2026-01-01T00:00:00Z",
  progress: { percentage: 40, finished: false },
  lastReadAt: null,
};

test("book detail surfaces linked editions, edition fields and provider links", async () => {
  const base = await setup().call("get_book", { bookId: 3 });
  const { data } = await setup({
    getBook: async () => ({
      ...base.data,
      id: 3,
      authors: [],
      files: [],
      linkGroupId: 4,
      linkIsLead: true,
      linkSelf: { ...member, bookId: 3, formats: ["epub"], mediaKind: "ebook" },
      linkedBooks: [member],
      editionName: null,
      originalPublishedYear: 1999,
      providerIds: { hardcover: "hc-1", "example-catalog": "ext-1" },
      providerLinks: { "example-catalog": "https://catalog.invalid/ext-1" },
    }),
  }).call("get_book", { bookId: 3 });
  assert.equal(data.linkGroupId, 4);
  assert.equal(data.linkIsLead, true);
  assert.equal(data.editionName, null);
  assert.equal(data.originalPublishedYear, 1999);
  assert.equal(data.linkSelf.hasEpub, true);
  assert.deepEqual(data.linkedBooks[0], {
    bookId: 202,
    libraryId: 2,
    libraryName: "Audio",
    title: "Synthetic Title",
    formats: ["m4b"],
    hasEpub: false,
    mediaKind: "audiobook",
    status: "present",
    isLead: false,
    editionName: "Full Cast",
    publisher: null,
    publishedYear: 2010,
    originalPublishedYear: 1999,
    narrators: ["Synthetic Narrator"],
    progress: { percentage: 40, finished: false },
    lastReadAt: null,
  });
  assert.equal(data.providerIds["example-catalog"], "ext-1");
  assert.equal(data.providerLinks["example-catalog"], "https://catalog.invalid/ext-1");
  const unlinked = await setup().call("get_book", { bookId: 3 });
  assert.deepEqual(unlinked.data.linkedBooks, []);
  assert.equal(unlinked.data.linkSelf, null);
});

test("cards carry linked-edition info and every listing forwards collapseLinked", async () => {
  const linked = {
    groupId: 4,
    memberCount: 2,
    books: [{ bookId: 202, libraryId: 2, formats: ["m4b"], mediaKind: "audiobook" }],
  };
  const pageOf = (opts: unknown) => {
    calls.push(opts);
    return {
      items: [{ id: 3, title: null, authors: [], editionName: "Annotated", linked }],
      total: 1,
      bookTotal: 2,
      page: 1,
      size: 25,
    };
  };
  const calls: unknown[] = [];
  const { call } = setup({
    queryBooks: async (opts: unknown) => pageOf(opts),
    getSmartScopeBooks: async (_id: number, opts: unknown) => pageOf(opts),
    getSeriesBooks: async (_id: number, opts: unknown) => pageOf(opts),
    getAuthorBooks: async (_id: number, opts: unknown) => pageOf(opts),
  });
  for (const [name, args] of [
    ["query_books", {}],
    ["get_smart_scope_books", { scopeId: 1 }],
    ["get_series_books", { seriesId: 1 }],
    ["get_author_books", { authorId: 1 }],
  ] as const) {
    const { data } = await call(name, { ...args, collapseLinked: true });
    assert.equal(data.bookTotal, 2, name);
    assert.equal(data.books[0].editionName, "Annotated", name);
    assert.deepEqual(data.books[0].linked, linked, name);
  }
  assert.ok(
    calls.every((opts) => (opts as { collapseLinked?: boolean }).collapseLinked === true),
  );
});

test("authors, series, attempts, sessions and annotations pass through v3.10 fields", async () => {
  const { call } = setup({
    getAuthor: async () => ({
      id: 8,
      name: "Author",
      sortName: null,
      description: null,
      bookCount: 5,
      workCount: 4,
      lastAddedAt: null,
      gender: "non_binary",
    }),
    listAuthors: async () => ({
      items: [{ id: 8, name: "Author", sortName: null, bookCount: 5, workCount: 4 }],
      total: 1,
      page: 1,
      size: 25,
    }),
    listSeries: async () => ({
      items: [
        {
          id: 2,
          name: "Series",
          bookCount: 6,
          workCount: 5,
          readCount: 2,
          authors: [],
          coverBookIds: [],
          lastAddedAt: null,
          ownedVolumeCount: 5,
          readVolumeCount: 2,
          readingVolumeCount: 1,
        },
      ],
      total: 1,
      page: 1,
      size: 25,
    }),
    getReadingAttempts: async () => ({
      items: [{ id: 1, bookId: 3, rating: 4 }],
      total: 1,
      page: 1,
      pageSize: 25,
    }),
    getReadingSessions: async () => ({
      items: [
        {
          id: 1,
          sessionType: "listen",
          device: { deviceId: "dev-1", model: "Synthetic Reader", name: null },
        },
      ],
      total: 1,
      page: 1,
      pageSize: 25,
      stats: {},
    }),
    getAnnotations: async () => ({
      items: [{ id: 1, text: "passage", starredAt: "2026-02-01T00:00:00Z" }],
      total: 1,
      page: 1,
      pageSize: 25,
      stats: {},
    }),
    listAnnotations: async () => ({
      items: [{ id: 2, text: "passage", starredAt: null }],
      total: 1,
      page: 1,
      pageSize: 25,
      stats: {},
    }),
    getAnnotationOverview: async () => ({
      devices: [
        { source: "koreader", deviceId: "dev-1", deviceModel: "Synthetic Reader" },
      ],
    }),
  });
  const author = (await call("get_author", { authorId: 8 })).data;
  assert.equal(author.gender, "non_binary");
  assert.equal(author.workCount, 4);
  assert.equal((await call("list_authors")).data.authors[0].workCount, 4);
  const series = (await call("list_series")).data.series[0];
  assert.equal(series.workCount, 5);
  assert.equal(series.ownedVolumeCount, 5);
  assert.equal(series.readVolumeCount, 2);
  assert.equal(series.readingVolumeCount, 1);
  assert.equal(
    (await call("get_reading_attempts", { bookId: 3 })).data.attempts[0].rating,
    4,
  );
  const session = (await call("get_reading_sessions", { bookId: 3 })).data.sessions[0];
  assert.equal(session.sessionType, "listen");
  assert.equal(session.device.model, "Synthetic Reader");
  assert.equal(
    (await call("get_annotations", { bookId: 3 })).data.annotations[0].starredAt,
    "2026-02-01T00:00:00Z",
  );
  assert.equal((await call("list_annotations")).data.annotations[0].starredAt, null);
  assert.equal(
    (await call("get_annotation_overview")).data.devices[0].deviceModel,
    "Synthetic Reader",
  );
});
