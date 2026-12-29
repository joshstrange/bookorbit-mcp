import { test } from "node:test";
import assert from "node:assert/strict";
import { json, recordingClient, tools } from "./helpers.js";

/** The reading timeline of BookOrbit v3.14.0, through the real client. */
const highlight = (id: number) => ({
  id,
  text: `Synthetic passage ${id}.`,
  note: null,
  color: "#FACC15",
  createdAt: "2026-12-20T10:05:00.000Z",
});
const milestone = (
  attemptId: number,
  bookId: number | null = 101,
  kind = "completed",
) => ({
  attemptId,
  kind,
  bookId,
  title: "Synthetic Title",
  startedOn: "2026-12-01",
  endedOn: "2026-12-20",
  days: 20,
  rating: 4.5,
  earlierReads: 0,
});
const sitting = (over: Record<string, unknown> = {}) => ({
  key: "1",
  bookId: 101,
  medium: "reading",
  startedAt: "2026-12-20T10:00:00.000Z",
  endedAt: "2026-12-20T10:30:00.000Z",
  crossesMidnight: false,
  seconds: 1800,
  progressFrom: 12.3456,
  progressTo: 20,
  devices: ["web"],
  formats: ["epub"],
  sessions: [{ id: 1 }, { id: 2 }],
  milestones: [],
  highlightCount: 0,
  highlights: [],
  titleDay: null,
  ...over,
});
const day = (over: Record<string, unknown> = {}) => ({
  day: "2026-12-20",
  seconds: 1800,
  readingSeconds: 1800,
  listeningSeconds: 0,
  removedSeconds: 0,
  sittings: [sitting()],
  more: null,
  brief: null,
  milestones: [],
  achievements: [],
  highlights: [],
  journal: [],
  ...over,
});
const book = (id: number) => ({
  id,
  title: `Book ${id}`,
  authors: ["Synthetic Author"],
  hasCover: true,
  coverVersion: "v1",
  libraryId: 3,
  libraryName: "Synthetic Library",
  pageCount: 300,
});
const page = (days: unknown[], books = [book(101)], nextCursor: string | null = null) =>
  json({ timezone: "America/New_York", days, books, nextCursor });
const range = (n: number) => Array.from({ length: n }, (_, i) => i + 1);

test("get_reading_timeline pages days by cursor and forwards every filter", async () => {
  const { client, requests } = recordingClient(() =>
    page([day()], undefined, "2026-12-20"),
  );
  const { call, configs } = tools(client);
  const { data } = await call("get_reading_timeline");
  await call("get_reading_timeline", {
    cursor: "2026-12-20",
    limit: 31,
    order: "oldest",
    libraryId: 3,
    search: " synthetic ",
    bookId: 101,
    medium: "listening",
    device: "koreader",
  });
  assert.deepEqual(
    requests.map((r) => `${r.method} ${r.path}`),
    [
      "GET /reading-timeline/days?limit=7",
      "GET /reading-timeline/days?libraryId=3&search=synthetic&bookId=101&medium=listening&device=koreader&order=oldest&cursor=2026-12-20&limit=31",
    ],
  );
  assert.equal(data.timezone, "America/New_York");
  assert.equal(data.nextCursor, "2026-12-20");
  assert.deepEqual(data.books, [
    {
      bookId: 101,
      title: "Book 101",
      authors: ["Synthetic Author"],
      libraryId: 3,
      libraryName: "Synthetic Library",
      pageCount: 300,
    },
  ]);
  assert.deepEqual(data.days[0].sittings[0], {
    bookId: 101,
    title: "Book 101",
    medium: "reading",
    startedAt: "2026-12-20T10:00:00.000Z",
    endedAt: "2026-12-20T10:30:00.000Z",
    crossesMidnight: false,
    seconds: 1800,
    progressFrom: 12.3,
    progressTo: 20,
    devices: ["web"],
    formats: ["epub"],
    sessionCount: 2,
    milestones: [],
    highlightCount: 0,
    highlights: [],
    titleDay: null,
  });
  const { annotations } = configs.get("get_reading_timeline")!;
  assert.equal(annotations?.readOnlyHint, true);
  assert.equal(annotations?.openWorldHint, false);
});

test("get_reading_timeline reads one day in full, or none", async () => {
  let answer: unknown = day({
    sittings: [sitting({ highlightCount: 9, highlights: range(9).map(highlight) })],
  });
  const { client, requests } = recordingClient(() =>
    json({ timezone: "UTC", day: answer, books: [book(101)] }),
  );
  const { call } = tools(client);
  const { data } = await call("get_reading_timeline", { day: "2026-12-20", bookId: 101 });
  assert.equal(requests[0].path, "/reading-timeline/days/2026-12-20?bookId=101");
  assert.equal(data.days.length, 1);
  assert.equal(data.days[0].sittings[0].highlights.length, 9);
  assert.equal(data.nextCursor, null);
  answer = null;
  const empty = (await call("get_reading_timeline", { day: "2026-12-21" })).data;
  assert.deepEqual(empty.days, []);
  assert.deepEqual(empty.books, []);
});

test("get_reading_timeline refuses bad dates, bad limits and mixed inputs before any request", async () => {
  const { client, requests } = recordingClient(() => page([]));
  const { call } = tools(client);
  for (const args of [
    { day: "2026-02-30" },
    { cursor: "yesterday" },
    { limit: 0 },
    { limit: 32 },
    { device: "fridge" },
  ])
    await assert.rejects(() => call("get_reading_timeline", args), JSON.stringify(args));
  for (const extra of [{ cursor: "2026-12-19" }, { limit: 3 }]) {
    const mixed = await call("get_reading_timeline", { day: "2026-12-20", ...extra });
    assert.equal(mixed.result.isError, true);
    assert.match(mixed.text, /do not combine/);
  }
  await assert.rejects(client.getReadingTimeline({ limit: 32 }), /limit/);
  assert.equal(requests.length, 0);
});

test("get_reading_timeline bounds a busy day and reports the full counts", async () => {
  const busy = day({
    sittings: range(12).map((id) =>
      sitting({ bookId: id, highlightCount: 40, highlights: range(20).map(highlight) }),
    ),
    more: { sittings: 5, seconds: 600, ended: 1, bookIds: [900] },
    milestones: range(300).map((id) => milestone(id, 1000 + id)),
    journal: range(30).map((id) => ({
      id,
      bookId: 101,
      body: "😀".repeat(600),
      createdAt: "2026-12-20T11:00:00.000Z",
    })),
  });
  const books = [...range(12), 101, 900, ...range(300).map((id) => 1000 + id)].map(book);
  const { client } = recordingClient(() => page([busy], books));
  const { data, text } = await tools(client).call("get_reading_timeline");
  const [shaped] = data.days;
  assert.equal(shaped.sittings.length, 12);
  assert.equal(shaped.sittings[0].highlights.length, 3);
  assert.equal(shaped.sittings[0].highlightCount, 40);
  assert.deepEqual(shaped.moreSittings, { sittings: 5, seconds: 600 });
  assert.equal(shaped.milestones.length, 12);
  assert.equal(shaped.milestoneCount, 300);
  assert.equal(shaped.journal.length, 12);
  assert.equal(shaped.journalCount, 30);
  assert.equal(shaped.journal[0].body, `${"😀".repeat(500)}…`);
  assert.equal("achievementCount" in shaped, false);
  // Only the books the answer still names: 12 sittings, 1 journal, 12 milestones.
  assert.equal(data.books.length, 25);
  assert.ok(text.length < 60_000, String(text.length));

  const full = recordingClient(() =>
    json({
      timezone: "UTC",
      day: day({ sittings: range(130).map((id) => sitting({ bookId: id })) }),
      books: range(130).map(book),
    }),
  );
  const one = (
    await tools(full.client).call("get_reading_timeline", { day: "2026-12-20" })
  ).data.days[0];
  assert.equal(one.sittings.length, 100);
  assert.deepEqual(one.moreSittings, { sittings: 30, seconds: 30 * 1800 });
});

test("get_reading_timeline keeps brief openings, removed books and entries without a sitting", async () => {
  const quiet = day({
    sittings: [],
    removedSeconds: 120,
    brief: {
      books: 1,
      seconds: 40,
      sittings: [
        sitting({ seconds: 20, milestones: [milestone(8, 101, "started")] }),
        sitting({ seconds: 20 }),
      ],
    },
    milestones: [milestone(9, null, "future-kind")],
    highlights: [{ bookId: 102, highlightCount: 1, highlights: [highlight(1)] }],
    achievements: [
      {
        key: "k",
        name: "Synthetic Award",
        description: "Synthetic.",
        iconName: "star",
        awardedAt: "2026-12-20T12:00:00.000Z",
      },
    ],
  });
  const { client } = recordingClient(() => page([quiet], [book(101), book(102)]));
  const { data } = await tools(client).call("get_reading_timeline");
  const [shaped] = data.days;
  assert.equal(shaped.removedSeconds, 120);
  assert.equal(shaped.moreSittings, null);
  assert.equal(shaped.brief.sittings, 2);
  assert.deepEqual(shaped.brief.books, [{ bookId: 101, title: "Book 101" }]);
  assert.equal(shaped.brief.milestones[0].kind, "started");
  assert.equal(shaped.milestones[0].bookId, null);
  assert.equal(shaped.milestones[0].kind, "future-kind");
  assert.equal(shaped.highlights[0].title, "Book 102");
  assert.deepEqual(shaped.achievements, [
    {
      name: "Synthetic Award",
      description: "Synthetic.",
      awardedAt: "2026-12-20T12:00:00.000Z",
    },
  ]);
  assert.equal(data.books.length, 2);
});

test("the reading timeline rejects a malformed day", async () => {
  const { client } = recordingClient(() => page([day({ seconds: "many" })]));
  await assert.rejects(client.getReadingTimeline(), /seconds/);
});
