import { test } from "node:test";
import assert from "node:assert/strict";
import { json, recordingClient, tools } from "./helpers.js";

/** Fields BookOrbit added in v3.11 and v3.12, through the real client and tools. */
const page = (item: unknown, extra: object = {}) =>
  json({ items: [item], total: 1, page: 0, size: 25, ...extra });
const card = {
  id: 1,
  title: "Synthetic",
  authors: [],
  files: [],
  seriesId: 2,
  seriesName: "Series",
  seriesIndex: "3",
};
const detail = {
  ...card,
  files: [],
  libraryId: 1,
  updatedAt: null,
  publishedYear: null,
  language: null,
  subtitle: null,
  publisher: null,
  description: null,
  genres: [],
  tags: [],
};
const read = {
  id: 5,
  bookId: 1,
  title: "Synthetic",
  authors: [],
  startedOn: null,
  endedOn: "2026-12-01",
  outcome: "completed",
  sessions: 1,
  seconds: 60,
};
const attempt = {
  id: 5,
  bookId: 1,
  startedOn: null,
  endedOn: null,
  outcome: "completed",
  origin: "manual",
  externalProvider: null,
  externalId: null,
  totalSessions: 0,
  totalSeconds: 0,
  createdAt: "2026-12-01T00:00:00Z",
  updatedAt: "2026-12-01T00:00:00Z",
};
const annotation = {
  id: 1,
  bookId: 1,
  cfi: null,
  jumpFileId: 9,
  pageno: null,
  text: "",
  color: "#FACC15",
  style: "highlight",
  note: "A synthetic page note",
  chapterTitle: null,
  chapterIndex: null,
  origin: "web",
  positionStatus: null,
  highlightedAt: "2026-12-01T00:00:00Z",
  createdAt: "2026-12-01T00:00:00Z",
};

test("every read that reports the user's rating returns the exact half star", async () => {
  for (const [ratings, expected] of [
    [{ rating: 5, ratingExact: 4.5 }, 4.5],
    [{ rating: 1, ratingExact: 0.5 }, 0.5],
    [{ rating: 4, ratingExact: null }, 4],
    [{ rating: 4 }, 4],
    [{ rating: null, ratingExact: null }, null],
  ] as const) {
    const { client } = recordingClient((path) => {
      if (path.startsWith("/reading-history"))
        return json({
          items: [{ ...read, ...ratings }],
          offset: 0,
          limit: 25,
          total: 1,
          months: null,
        });
      if (path.includes("/reading-attempts"))
        return json({
          items: [{ ...attempt, ...ratings }],
          total: 1,
          page: 1,
          pageSize: 25,
        });
      return json({ ...detail, ...ratings });
    });
    const { call } = tools(client);
    const label = JSON.stringify(ratings);
    assert.equal((await call("get_book", { bookId: 1 })).data.rating, expected, label);
    const history = (await call("get_reading_history")).data.reads[0];
    assert.equal(history.rating, expected, label);
    const past = (await call("get_reading_attempts", { bookId: 1 })).data.attempts[0];
    assert.equal(past.rating, expected, label);
    assert.equal(Object.hasOwn(past, "ratingExact"), false, label);
  }
});

test("get_series_books filters by unit and labels volumes, chapters and issues", async () => {
  const seriesInfo = {
    id: 2,
    unitCounts: { volume: 0, chapter: 0, issue: 1 },
    chapterGapPositions: [{ index: 2, volumeIndex: "2" }],
  };
  const { client, requests } = recordingClient(() =>
    page({ ...card, seriesUnit: "issue", seriesVolumeIndex: "2" }, { seriesInfo }),
  );
  const { call } = tools(client);
  const { data } = await call("get_series_books", { seriesId: 2, unit: "chapter" });
  assert.match(requests[0].path, /^\/series\/2\/books\?.*\bunit=chapter\b/);
  assert.equal(data.books[0].seriesUnit, "issue");
  assert.equal(data.books[0].seriesVolumeIndex, "2");
  assert.deepEqual(data.seriesInfo, { ...seriesInfo, chapterGapPositionsCount: 1 });

  await call("get_series_books", { seriesId: 2 });
  assert.doesNotMatch(requests[1].path, /unit=/);
  await assert.rejects(call("get_series_books", { seriesId: 2, unit: "issue" }));
  assert.equal(requests.length, 2);
});

test("a book with no series unit carries no unit fields", async () => {
  const { client } = recordingClient(() =>
    page({ ...card, seriesUnit: null, seriesVolumeIndex: null }),
  );
  const book = (await tools(client).call("query_books")).data.books[0];
  assert.equal(Object.hasOwn(book, "seriesUnit"), false);
  assert.equal(Object.hasOwn(book, "seriesVolumeIndex"), false);
});

test("list_series reports unit counts and chapter gaps beside the volume gaps", async () => {
  const chapters = {
    nextUnit: "issue",
    nextVolumeIndex: "2",
    unitCounts: { volume: 1, chapter: 0, issue: 3 },
    chapterReadCount: 1,
    chapterGapPositions: [
      { index: 2, volumeIndex: "2" },
      { index: 7, volumeIndex: null },
    ],
    chapterGapPositionCount: 2,
  };
  const series = {
    id: 2,
    name: "Series",
    bookCount: 4,
    readCount: 1,
    authors: [],
    coverBookIds: [],
    lastAddedAt: null,
    gaps: [],
    gapCount: 0,
  };
  const full = recordingClient(() => page({ ...series, ...chapters })).client;
  const item = (await tools(full).call("list_series")).data.series[0];
  for (const [key, value] of Object.entries(chapters))
    assert.deepEqual(item[key], value, key);
  assert.deepEqual(item.gaps, []);

  const bare = recordingClient(() => page(series)).client;
  assert.equal((await tools(bare).call("list_series")).data.series[0].bookCount, 4);
});

test("get_next_series_book keeps the next entry's unit", async () => {
  const next = {
    bookId: 4,
    fileId: 8,
    format: "epub",
    title: null,
    seriesIndex: "4",
    seriesUnit: "chapter",
    seriesVolumeIndex: "1",
  };
  const { client } = recordingClient(() => json({ next }));
  const { data } = await tools(client).call("get_next_series_book", {
    seriesId: 2,
    bookId: 1,
  });
  assert.deepEqual(data.next, next);
});

test("a comic page note reports its 1-based page; other annotations have none", async () => {
  const hub = { bookTitle: null, author: null, deletedAt: null, jumpFileFormat: "cbz" };
  const items = [
    { ...annotation, ...hub, page: { page: 0 } },
    { ...annotation, ...hub, id: 2, text: "passage", page: null },
    { ...annotation, ...hub, id: 3, text: "passage", origin: "import" },
  ];
  const { client } = recordingClient((path) =>
    json({
      items,
      total: 3,
      page: 1,
      pageSize: 25,
      stats: path.startsWith("/books/")
        ? {
            totalHighlights: 3,
            colorBreakdown: [],
            originBreakdown: [],
            chaptersWithHighlights: 0,
            highlightsWithNotes: 3,
            highlightsNeedingReview: 0,
            chapters: [],
            chapterBreakdown: [],
            activity: [],
          }
        : { books: 1, withNotes: 3, originBreakdown: [{ origin: "import", count: 1 }] },
    }),
  );
  const { call } = tools(client);
  for (const out of [
    await call("get_annotations", { bookId: 1 }),
    await call("list_annotations"),
  ]) {
    const [note, highlight, imported] = out.data.annotations;
    assert.equal(note.notePage, 1);
    assert.equal(note.text, "");
    assert.equal(note.note, "A synthetic page note");
    assert.equal(Object.hasOwn(highlight, "notePage"), false);
    assert.equal(imported.origin, "import");
  }
});

test("suggest_metadata looks up comic story arcs", async () => {
  const { client, requests } = recordingClient(() => json([{ name: "Synthetic Arc" }]));
  const { data } = await tools(client).call("suggest_metadata", {
    kind: "story-arcs",
    q: "arc",
  });
  assert.equal(requests[0].path, "/metadata/story-arcs?q=arc");
  assert.deepEqual(data.matches, [{ name: "Synthetic Arc" }]);
});

test("get_series_books bounds the missing numbers and keeps their totals", async () => {
  const missing = Array.from({ length: 1098 }, (_, index) => index + 2);
  const { client } = recordingClient(() =>
    page(card, {
      seriesInfo: {
        id: 2,
        possibleGaps: missing,
        chapterGaps: missing,
        chapterGapPositions: missing.map((index) => ({ index, volumeIndex: null })),
      },
    }),
  );
  const info = (await tools(client).call("get_series_books", { seriesId: 2 })).data
    .seriesInfo;
  assert.deepEqual(info.possibleGaps, missing.slice(0, 50));
  assert.equal(info.possibleGapsCount, 1098);
  assert.equal(info.chapterGapPositions.length, 50);
  assert.equal(info.chapterGapPositionsCount, 1098);
  assert.equal(Object.hasOwn(info, "chapterGaps"), false);
});
