import { test } from "node:test";
import assert from "node:assert/strict";
import { json, recordingClient, tools } from "./helpers.js";

const entry = {
  id: 12,
  name: "Synthetic Fantasy",
  bookCount: 40,
  readCount: 10,
  readingCount: 2,
  libraryCount: 1,
  lastAddedAt: "2026-05-01T00:00:00.000Z",
  coverBookIds: [101, 102],
};
const card = {
  id: 101,
  title: "Synthetic Title",
  authors: ["Synthetic Author"],
  files: [{ id: 7, format: "epub", role: "primary", sizeBytes: 42 }],
};

function upstream(path: string) {
  const route = path.split("?")[0];
  if (/^\/(genres|tags)$/.test(route))
    return json({
      items: [entry],
      total: 31,
      page: 1,
      size: 10,
      totals: { genre: 30, tag: 8 },
    });
  if (/^\/(genres|tags)\/12$/.test(route))
    return json({
      id: 12,
      kind: route.startsWith("/genres") ? "genre" : "tag",
      name: "Synthetic Fantasy",
      bookCount: 40,
      libraries: [{ id: 1, name: "Synthetic Library", bookCount: 40 }],
    });
  if (/^\/(genres|tags)\/12\/similar$/.test(route))
    return json({ items: [{ id: 13, name: "Synthetic Fantasy Fiction", bookCount: 6 }] });
  if (/^\/(genres|tags)\/\d+\/books\/query$/.test(route))
    return json({ items: [card], total: 1, bookTotal: 1, page: 1, size: 10 }, 201);
  if (/^\/(genres|tags)\/404/.test(route))
    return json({ statusCode: 404, message: "Genre not found" }, 404);
  throw new Error(`unexpected ${path}`);
}

test("genre and tag routes are separate families with zero-based wire pages", async () => {
  const { client, requests } = recordingClient(upstream);
  const page = await client.listTaxonomy("genre", {
    page: 2,
    size: 10,
    q: "fan",
    sort: "bookCount",
    order: "desc",
    libraryId: 3,
  });
  assert.equal(page.page, 2);
  assert.deepEqual(page.totals, { genre: 30, tag: 8 });
  await client.listTaxonomy("tag");
  assert.equal((await client.getTaxonomy("tag", 12)).kind, "tag");
  assert.equal((await client.getSimilarTaxonomy("genre", 12)).items[0].id, 13);
  const books = await client.getTaxonomyBooks("tag", 12, { page: 2, size: 10 }, 3);
  assert.equal(books.page, 2);
  assert.equal(books.items[0].id, 101);
  await client.getTaxonomyBooks("genre", 12, {
    filter: {
      type: "group",
      join: "AND",
      rules: [
        { type: "rule", field: "format", operator: "includesAny", value: ["epub"] },
      ],
    },
    collapseLinked: true,
  });
  assert.deepEqual(
    requests.map(({ method, path }) => `${method} ${path}`),
    [
      "GET /genres?page=1&size=10&q=fan&sort=bookCount&order=desc&libraryId=3",
      "GET /tags?page=0",
      "GET /tags/12",
      "GET /genres/12/similar",
      "POST /tags/12/books/query?libraryId=3",
      "POST /genres/12/books/query",
    ],
  );
  assert.deepEqual(requests[4].body, {
    sort: [{ field: "addedAt", dir: "desc" }],
    pagination: { page: 1, size: 10 },
  });
  assert.equal((requests[5].body as { collapseLinked: boolean }).collapseLinked, true);
  await assert.rejects(
    client.getTaxonomyBooks("genre", 12, {
      sort: [{ field: "collectionOrder", dir: "asc" }],
    }),
    /collectionOrder/,
  );
  await assert.rejects(client.listTaxonomy("genre", { size: 101 }), /size/);
  assert.equal(requests.length, 6);
});

test("taxonomy responses are validated", async () => {
  const bad = recordingClient(() =>
    json({ items: [{ ...entry, bookCount: "many" }], total: 1, page: 0, size: 25 }),
  );
  await assert.rejects(bad.client.listTaxonomy("genre"), /bookCount/);
});

test("list_genres pages genre or tag entries without cover keys", async () => {
  const { client, requests } = recordingClient(upstream);
  const { call } = tools(client);
  const { data } = await call("list_genres", { kind: "tag", q: "fan" });
  assert.equal(requests[0].path, "/tags?page=0&size=25&q=fan");
  assert.equal(data.kind, "tag");
  assert.equal(data.total, 31);
  assert.equal(data.page, 2);
  assert.deepEqual(data.totals, { genre: 30, tag: 8 });
  assert.deepEqual(data.entries[0], {
    id: 12,
    name: "Synthetic Fantasy",
    bookCount: 40,
    readCount: 10,
    readingCount: 2,
    libraryCount: 1,
    lastAddedAt: "2026-05-01T00:00:00.000Z",
  });
  await assert.rejects(() => call("list_genres", { kind: "topic" }));
  await assert.rejects(() => call("list_genres", { kind: "genre", size: 101 }));
});

test("get_genre combines detail and similar names", async () => {
  const { client, requests } = recordingClient(upstream);
  const { call } = tools(client);
  const { data } = await call("get_genre", { kind: "genre", id: 12 });
  assert.deepEqual(requests.map((r) => r.path).sort(), [
    "/genres/12",
    "/genres/12/similar",
  ]);
  assert.equal(data.name, "Synthetic Fantasy");
  assert.equal(data.libraries[0].bookCount, 40);
  assert.deepEqual(data.similar, [
    { id: 13, name: "Synthetic Fantasy Fiction", bookCount: 6 },
  ]);
  const missing = await call("get_genre", { kind: "tag", id: 404 });
  assert.equal(missing.result.isError, true);
  assert.match(missing.text, /Hint: .*list_genres/);
});

test("get_genre_books reuses the query_books grammar and page mapping", async () => {
  const { client, requests } = recordingClient(upstream);
  const { call, configs } = tools(client);
  const { data } = await call("get_genre_books", {
    kind: "genre",
    id: 12,
    page: 2,
    size: 10,
    q: "syn",
    libraryId: 3,
  });
  assert.equal(requests[0].method, "POST");
  assert.equal(requests[0].path, "/genres/12/books/query?libraryId=3");
  assert.deepEqual(requests[0].body, {
    q: "syn",
    sort: [{ field: "addedAt", dir: "desc" }],
    pagination: { page: 1, size: 10 },
  });
  assert.equal(data.kind, "genre");
  assert.equal(data.id, 12);
  assert.equal(data.page, 2);
  assert.equal(data.books[0].bookId, 101);
  assert.equal(data.books[0].hasEpub, true);
  assert.match(configs.get("get_genre_books")!.description ?? "", /empty page/);
  for (const name of ["list_genres", "get_genre", "get_genre_books"])
    assert.equal(configs.get(name)!.annotations?.readOnlyHint, true, name);
});

test("get_book exposes genre and tag ids from book detail", async () => {
  const detail = {
    id: 3,
    title: null,
    authors: [],
    files: [],
    libraryId: 1,
    updatedAt: null,
    publishedYear: null,
    language: null,
    seriesName: null,
    seriesIndex: null,
    subtitle: null,
    publisher: null,
    description: null,
    genres: ["Synthetic Fantasy"],
    tags: ["Synthetic Tag"],
  };
  const withRefs = recordingClient(() =>
    json({
      ...detail,
      genreRefs: [{ id: 12, name: "Synthetic Fantasy" }],
      tagRefs: [{ id: 30, name: "Synthetic Tag" }],
    }),
  );
  const { data } = await tools(withRefs.client).call("get_book", { bookId: 3 });
  assert.deepEqual(data.genreRefs, [{ id: 12, name: "Synthetic Fantasy" }]);
  assert.deepEqual(data.tagRefs, [{ id: 30, name: "Synthetic Tag" }]);
  const without = recordingClient(() => json(detail));
  const plain = await tools(without.client).call("get_book", { bookId: 3 });
  assert.deepEqual(plain.data.genreRefs, []);
  assert.deepEqual(plain.data.tagRefs, []);
  const bad = recordingClient(() => json({ ...detail, genreRefs: [{ id: "x" }] }));
  const rejected = await tools(bad.client).call("get_book", { bookId: 3 });
  assert.equal(rejected.result.isError, true);
});
