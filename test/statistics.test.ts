import { test } from "node:test";
import assert from "node:assert/strict";
import { json, recordingClient, tools } from "./helpers.js";
import { LIBRARY_STAT_KINDS, USER_STAT_KINDS } from "../src/types.js";

/** The statistics tools since BookOrbit v3.13.0, through the real client. */
const answering = (body: unknown) => {
  const { client, requests } = recordingClient(() => json(body));
  return { ...tools(client), requests };
};
const period = { key: "2026", startDay: "2026-01-01", endDay: "2026-12-31" };

test("get_library_stats reads the v3.13 library overview", async () => {
  const overview = { libraryIds: [1], books: 2, storageBytes: 10, medianScore: null };
  const { call, requests } = answering(overview);
  assert.deepEqual((await call("get_library_stats")).data, overview);
  assert.equal(requests[0].path, "/statistics/library-overview");
});

test("every library statistic has its own route and repeats libraryIds", async () => {
  const { call, requests } = answering({ libraryIds: [1, 2] });
  for (const kind of LIBRARY_STAT_KINDS) {
    const { data } = await call("get_library_statistic", { kind, libraryIds: [1, 2] });
    assert.equal(data.kind, kind);
    assert.equal(
      requests.at(-1)!.path,
      `/statistics/${kind}?libraryIds=1&libraryIds=2`,
      kind,
    );
  }
});

test("every reading statistic sends only the inputs its route declares", async () => {
  const { call, requests } = answering({});
  const cases: Record<string, [Record<string, unknown>, string]> = {
    "reading-year": [{ period: "2025" }, "reading-year?period=2025"],
    "reading-calendar": [
      { period: "last-12-months" },
      "reading-calendar?period=last-12-months",
    ],
    "reading-day": [
      { day: "2026-12-01", libraryIds: [3] },
      "reading-day/2026-12-01?libraryIds=3",
    ],
    "reading-rhythm": [{}, "reading-rhythm"],
    nightstand: [{ libraryIds: [3] }, "nightstand?libraryIds=3"],
    "finished-books": [{ period: "2025" }, "finished-books?period=2025"],
    "genre-hours": [{ period: "2025" }, "genre-hours?period=2025"],
    "where-you-stop": [{ period: "2025" }, "where-you-stop?period=2025"],
    "stopped-books": [
      { stage: "25-to-50", medium: "listening" },
      "where-you-stop/books?stage=25-to-50&medium=listening",
    ],
    "session-length": [{ period: "2025" }, "session-length?period=2025"],
    "session-timeline": [{ year: 2026, week: 1 }, "session-timeline?year=2026&week=1"],
  };
  assert.deepEqual(Object.keys(cases).sort(), [...USER_STAT_KINDS].sort());
  for (const [kind, [args, path]] of Object.entries(cases)) {
    const { data } = await call("get_reading_statistic", { kind, ...args });
    assert.equal(data.kind, kind);
    assert.equal(requests.at(-1)!.path, `/user-statistics/${path}`);
  }
});

test("an input a statistic does not take is refused before any request", async () => {
  const { call, requests } = answering({});
  for (const [tool, args, message] of [
    ["get_reading_statistic", { kind: "nightstand", period: "2025" }, /only libraryIds/],
    ["get_reading_statistic", { kind: "reading-year", year: 2025 }, /it takes period/],
    ["get_reading_statistic", { kind: "session-timeline", period: "2025" }, /year, week/],
    ["get_reading_statistic", { kind: "reading-day" }, /requires day/],
    ["get_reading_statistic", { kind: "stopped-books" }, /requires stage/],
    [
      "get_library_statistic",
      { kind: "library-genres", granularity: "yearly" },
      /only library-growth/,
    ],
  ] as const) {
    const out = await call(tool, args);
    assert.equal(out.result.isError, true, JSON.stringify(args));
    assert.match(out.text, message);
  }
  for (const args of [
    { kind: "reading-year", period: "last-year" },
    { kind: "reading-day", day: "../summary" },
    { kind: "peak-hours" },
    { kind: "reading-year", days: 30 },
    { kind: "reading-year", goalBooks: 12 },
  ])
    await assert.rejects(call("get_reading_statistic", args), JSON.stringify(args));
  await assert.rejects(
    call("get_library_statistic", { kind: "library-growth", range: "last-year" }),
    /range/,
  );
  assert.equal(requests.length, 0);
});

test("library-growth drops empty months and sums years on request", async () => {
  const growth = {
    libraryIds: [1],
    formats: ["epub"],
    before: { added: 0, byFormat: [0, 0] },
    months: [
      { month: "2025-11", added: 3, byFormat: [2, 1] },
      { month: "2025-12", added: 0, byFormat: [0, 0] },
      { month: "2026-01", added: 1, byFormat: [1, 0] },
      { month: "2026-02", added: 4, byFormat: [1, 3] },
    ],
  };
  const { call, requests } = answering(growth);
  const kind = "library-growth";
  const monthly = (await call("get_library_statistic", { kind })).data.data;
  assert.deepEqual(
    monthly.months.map((m: { month: string }) => m.month),
    ["2025-11", "2026-01", "2026-02"],
  );
  const yearly = (await call("get_library_statistic", { kind, granularity: "yearly" }))
    .data.data;
  assert.deepEqual(yearly.years, [
    { year: 2025, added: 3, byFormat: [2, 1] },
    { year: 2026, added: 5, byFormat: [2, 3] },
  ]);
  assert.equal(Object.hasOwn(yearly, "months"), false);
  assert.deepEqual(yearly.before, growth.before);
  assert.equal(requests[1].path, "/statistics/library-growth");
});

test("library-series lists missing numbers instead of the ladder", async () => {
  const { call } = answering({
    libraryIds: [1],
    total: 1,
    withGaps: 1,
    series: [
      {
        id: 2,
        name: "Series",
        books: 2,
        missingCount: 5,
        ladder: [
          { index: 1, status: "read" },
          { index: 2, status: "missing" },
          { index: null, status: "unread" },
        ],
        truncated: true,
      },
    ],
  });
  const { data } = (await call("get_library_statistic", { kind: "library-series" })).data;
  assert.deepEqual(data.series, [
    {
      id: 2,
      name: "Series",
      books: 2,
      missingCount: 5,
      missing: [2],
      missingTruncated: true,
    },
  ]);
  assert.equal(data.withGaps, 1);
});

test("library-series names no missing numbers when numbering restarts", async () => {
  const ladder = [
    { index: 1, status: "read" },
    { index: 2, status: "missing" },
    { index: 1, status: "unread" },
  ];
  const comic = { id: 3, name: "Comic", books: 2, missingCount: 0, truncated: false };
  const whole = { ...comic, id: 4, ladder: [ladder[0]] };
  const { call } = answering({ series: [{ ...comic, ladder }, whole] });
  const { data } = (await call("get_library_statistic", { kind: "library-series" })).data;
  assert.deepEqual(data.series, [
    { id: 3, name: "Comic", books: 2, missingUnknown: true },
    {
      id: 4,
      name: "Comic",
      books: 2,
      missingCount: 0,
      missing: [],
      missingTruncated: false,
    },
  ]);
});

test("reading-calendar totals its parts", async () => {
  const days = [
    { day: "2026-12-01", readingSeconds: 90, listeningSeconds: 30, sessionsCount: 3 },
  ];
  const part = { day: "2026-12-01", device: "web", medium: "reading", format: "epub" };
  const { call } = answering({
    period,
    days,
    parts: [
      { ...part, seconds: 30 },
      { ...part, device: "koreader", seconds: 60 },
      { ...part, medium: "listening", format: "m4b", seconds: 30 },
    ],
  });
  const { data } = (await call("get_reading_statistic", { kind: "reading-calendar" }))
    .data;
  assert.deepEqual(data, {
    period,
    days,
    secondsByDevice: { web: 60, koreader: 60 },
    secondsByMedium: { reading: 90, listening: 30 },
    secondsByFormat: { epub: 90, m4b: 30 },
  });
});

test("finished-books returns the latest 100 and says when there are more", async () => {
  const book = {
    title: "Synthetic",
    hasCover: true,
    coverVersion: "v",
    endedOn: "2026-01-01",
  };
  const finished = (count: number) => ({
    period,
    goalBooks: null,
    books: Array.from({ length: count }, (_, i) => ({ bookId: i + 1, ...book })),
    truncated: false,
    months: [],
  });
  for (const [count, shown, truncated] of [
    [100, 100, false],
    [101, 100, true],
  ] as const) {
    const { call } = answering(finished(count));
    const { data } = (await call("get_reading_statistic", { kind: "finished-books" }))
      .data;
    assert.equal(data.books.length, shown);
    assert.equal(data.truncated, truncated);
    assert.deepEqual(data.books[0], {
      bookId: 1,
      title: "Synthetic",
      endedOn: "2026-01-01",
    });
  }
});
