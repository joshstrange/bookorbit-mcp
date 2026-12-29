import { test } from "node:test";
import assert from "node:assert/strict";
import { json, recordingClient, tools } from "./helpers.js";

const read = {
  id: 9001,
  bookId: 101,
  title: "Synthetic Title",
  authors: ["Synthetic Author"],
  seriesName: null,
  seriesIndex: null,
  format: "epub",
  pageCount: 300,
  coverVersion: "v1",
  startedOn: "2026-03-01",
  endedOn: "2026-03-20",
  outcome: "completed",
  readNumber: 2,
  completedReads: 2,
  progressPercent: null,
  sessions: 12,
  seconds: 36000,
  sources: ["web", "koreader"],
  rating: 4,
  highlightCount: 3,
  journalCount: 1,
  removedAt: null,
};
const month = {
  month: "2026-03",
  reads: 1,
  completed: 1,
  rereads: 1,
  pages: 300,
  seconds: 36000,
};
const summary = {
  year: 2026,
  quarter: null,
  years: [{ year: 2026, reads: 5 }],
  undatedReads: 0,
  reads: 5,
  books: 4,
  rereads: 1,
  pages: 1500,
  seconds: 180000,
  daysRead: 40,
  averageRating: 4.2,
  ratedReads: 5,
  notCounted: 1,
  outcomes: { completed: 5, skimmed: 0, abandoned: 1 },
  months: [{ month: 3, reads: 1, rereads: 1, seconds: 36000 }],
  records: { longestBook: null, mostReread: null, longestRead: null, fastest: null },
  formats: [{ format: "epub", reads: 5 }],
  sources: [{ source: "bookorbit", reads: 5 }],
  goal: { target: 12, reached: 5, metOn: null },
};
const marks = {
  highlights: [
    {
      id: 7,
      text: "Synthetic passage.",
      note: null,
      color: "#FACC15",
      chapterTitle: "Chapter 1",
      createdAt: "2026-03-02T10:00:00.000Z",
    },
  ],
  highlightCount: 5,
  journal: [],
  journalCount: 0,
};

function upstream(path: string) {
  if (path.startsWith("/reading-history/summary")) return json(summary);
  if (path.startsWith("/reading-history/9001/marks")) return json(marks);
  if (path.startsWith("/reading-history/404/marks"))
    return json({ statusCode: 404, message: "Read not found" }, 404);
  const offset = Number(new URLSearchParams(path.split("?")[1]).get("offset") ?? 0);
  return json({
    items: [read],
    offset,
    limit: 25,
    total: 60,
    months: offset === 0 ? [month] : null,
  });
}

test("reading history translates MCP pages to offset/limit and forwards its filters", async () => {
  const { client, requests } = recordingClient(upstream);
  const first = await client.getReadingHistory();
  assert.equal(first.page, 1);
  assert.equal(first.pageSize, 25);
  assert.deepEqual(first.months, [month]);
  const third = await client.getReadingHistory({
    page: 3,
    pageSize: 25,
    year: 2026,
    quarter: 1,
    outcomes: ["completed", "abandoned"],
    search: "synthetic",
    libraryId: 3,
    bookId: 101,
    sort: "oldest",
  });
  assert.equal(third.page, 3);
  assert.equal(third.months, null);
  assert.deepEqual(
    requests.map((r) => r.path),
    [
      "/reading-history?offset=0&limit=25",
      "/reading-history?year=2026&quarter=1&outcomes=completed%2Cabandoned&search=synthetic&libraryId=3&bookId=101&sort=oldest&offset=50&limit=25",
    ],
  );
  await assert.rejects(client.getReadingHistory({ quarter: 2 }), /quarter.*year/);
  await assert.rejects(client.getReadingHistory({ pageSize: 101 }), /pageSize/);
  assert.equal(requests.length, 2);
});

test("reading history summary and marks use their own routes", async () => {
  const { client, requests } = recordingClient(upstream);
  assert.equal((await client.getReadingHistorySummary()).books, 4);
  await client.getReadingHistorySummary({ year: 2026, quarter: 4, libraryId: 3 });
  assert.equal((await client.getReadingHistoryMarks(9001)).highlightCount, 5);
  assert.deepEqual(
    requests.map((r) => r.path),
    [
      "/reading-history/summary",
      "/reading-history/summary?year=2026&quarter=4&libraryId=3",
      "/reading-history/9001/marks",
    ],
  );
  await assert.rejects(client.getReadingHistorySummary({ quarter: 4 }), /quarter.*year/);
});

test("reading history rejects malformed reads but accepts new outcome or source values", async () => {
  const bad = recordingClient(() =>
    json({ items: [{ ...read, sessions: "many" }], offset: 0, limit: 25, total: 1 }),
  );
  await assert.rejects(bad.client.getReadingHistory(), /sessions/);
  const novel = recordingClient(() =>
    json({
      items: [{ ...read, outcome: "paused", sources: ["future-app"] }],
      offset: 0,
      limit: 25,
      total: 1,
      months: null,
    }),
  );
  assert.equal((await novel.client.getReadingHistory()).items[0].outcome, "paused");
});

test("get_reading_history pages finished reads and names attempt IDs", async () => {
  const { client, requests } = recordingClient(upstream);
  const { call, configs } = tools(client);
  const { data } = await call("get_reading_history", {
    page: 2,
    outcomes: ["skimmed"],
  });
  assert.equal(requests[0].path, "/reading-history?outcomes=skimmed&offset=25&limit=25");
  assert.equal(data.total, 60);
  assert.equal(data.page, 2);
  assert.equal(data.pageSize, 25);
  assert.equal(data.hasMore, true);
  assert.equal(data.months, null);
  assert.deepEqual(data.reads[0], {
    attemptId: 9001,
    bookId: 101,
    title: "Synthetic Title",
    authors: ["Synthetic Author"],
    seriesName: null,
    seriesIndex: null,
    format: "epub",
    pageCount: 300,
    startedOn: "2026-03-01",
    endedOn: "2026-03-20",
    outcome: "completed",
    readNumber: 2,
    completedReads: 2,
    progressPercent: null,
    sessions: 12,
    seconds: 36000,
    sources: ["web", "koreader"],
    rating: 4,
    highlightCount: 3,
    journalCount: 1,
    removedAt: null,
  });
  const description = configs.get("get_reading_history")!.description ?? "";
  assert.match(description, /one work/);
  assert.match(description, /completed/);
  await assert.rejects(() => call("get_reading_history", { pageSize: 101 }));
  await assert.rejects(() => call("get_reading_history", { outcomes: ["finished"] }));
  const quarter = await call("get_reading_history", { quarter: 1 });
  assert.equal(quarter.result.isError, true);
  assert.match(quarter.text, /quarter.*year/);
});

test("get_reading_history_summary and marks are bounded reads", async () => {
  const { client, requests } = recordingClient(upstream);
  const { call, configs } = tools(client);
  const totals = (await call("get_reading_history_summary", { year: 2026 })).data;
  assert.equal(totals.reads, 5);
  await call("get_reading_history_summary", { libraryId: 3 });
  assert.equal(requests[1].path, "/reading-history/summary?libraryId=3");
  await call("get_reading_history", { libraryId: 3 });
  assert.equal(requests[2].path, "/reading-history?libraryId=3&offset=0&limit=25");
  await assert.rejects(() => call("get_reading_history", { libraryId: 0 }));
  assert.equal(totals.books, 4);
  assert.deepEqual(totals.outcomes, { completed: 5, skimmed: 0, abandoned: 1 });
  const preview = (await call("get_reading_history_marks", { attemptId: 9001 })).data;
  assert.equal(preview.attemptId, 9001);
  assert.equal(preview.highlightCount, 5);
  assert.equal(preview.highlights.length, 1);
  const missing = await call("get_reading_history_marks", { attemptId: 404 });
  assert.equal(missing.result.isError, true);
  assert.match(missing.text, /Hint: .*get_reading_history/);
  for (const name of [
    "get_reading_history",
    "get_reading_history_summary",
    "get_reading_history_marks",
  ]) {
    assert.equal(configs.get(name)!.annotations?.readOnlyHint, true, name);
    assert.equal(configs.get(name)!.annotations?.openWorldHint, false, name);
  }
});
