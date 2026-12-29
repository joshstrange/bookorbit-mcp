import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ReadingTimelineBook, ReadingTimelineDay } from "./api-schemas.js";
import type { BookOrbitClient } from "./bookorbit-client.js";
import { isDateKey } from "./query-schema.js";
import { positiveId } from "./tool-inputs.js";
import { READ_ONLY_ANNOTATIONS, guard, ok } from "./tool-utils.js";
import { READING_TIMELINE_DEVICES } from "./types.js";

/**
 * Most entries kept per list. An import can put hundreds of finished books on
 * one day, and BookOrbit sends up to 20 highlights with every sitting.
 */
interface Limits {
  entries: number;
  highlights: number;
}
const PAGE_LIMITS: Limits = { entries: 12, highlights: 3 };
const DAY_LIMITS: Limits = { entries: 100, highlights: 20 };
const MAX_JOURNAL_CHARS = 500;

type Sitting = ReadingTimelineDay["sittings"][number];
type Highlight = Sitting["highlights"][number];
type Milestone = ReadingTimelineDay["milestones"][number];

const percent = (value: number | null) =>
  value === null ? null : Math.round(value * 10) / 10;

/** Cut between code points, never inside a surrogate pair. */
function clip(text: string): string {
  const chars = Array.from(text);
  return chars.length <= MAX_JOURNAL_CHARS
    ? text
    : `${chars.slice(0, MAX_JOURNAL_CHARS).join("")}…`;
}

const shapeHighlights = (highlights: Highlight[], limits: Limits) =>
  highlights
    .slice(0, limits.highlights)
    .map(({ id, text, note, createdAt }) => ({ id, text, note, createdAt }));

const shapeMilestone = (m: Milestone) => ({
  attemptId: m.attemptId,
  kind: m.kind,
  bookId: m.bookId,
  title: m.title,
  startedOn: m.startedOn,
  endedOn: m.endedOn,
  days: m.days,
  rating: m.rating,
  earlierReads: m.earlierReads,
});

/** One day, with each list cut to its limit and its full size beside it when it was cut. */
function shapeDay(
  day: ReadingTimelineDay,
  titles: Map<number, string | null>,
  limits: Limits,
) {
  const title = (bookId: number) => titles.get(bookId) ?? null;
  const shown = day.sittings.slice(0, limits.entries);
  const cut = day.sittings.slice(limits.entries);
  const hidden = (day.more?.sittings ?? 0) + cut.length;
  const count = (key: string, list: unknown[]) =>
    list.length > limits.entries ? { [key]: list.length } : {};
  return {
    day: day.day,
    seconds: day.seconds,
    readingSeconds: day.readingSeconds,
    listeningSeconds: day.listeningSeconds,
    removedSeconds: day.removedSeconds,
    sittings: shown.map((s) => ({
      bookId: s.bookId,
      title: title(s.bookId),
      medium: s.medium,
      startedAt: s.startedAt,
      endedAt: s.endedAt,
      crossesMidnight: s.crossesMidnight,
      seconds: s.seconds,
      progressFrom: percent(s.progressFrom),
      progressTo: percent(s.progressTo),
      devices: s.devices,
      formats: s.formats,
      sessionCount: s.sessions.length,
      milestones: s.milestones.slice(0, limits.entries).map(shapeMilestone),
      highlightCount: s.highlightCount,
      highlights: shapeHighlights(s.highlights, limits),
      titleDay: s.titleDay && {
        seconds: s.titleDay.seconds,
        listeningSeconds: s.titleDay.listeningSeconds,
        sittings: s.titleDay.sittings,
        progressFrom: percent(s.titleDay.progressFrom),
        progressTo: percent(s.titleDay.progressTo),
      },
    })),
    moreSittings: hidden
      ? {
          sittings: hidden,
          seconds: cut.reduce((sum, s) => sum + s.seconds, day.more?.seconds ?? 0),
        }
      : null,
    // Under a minute each: name the books, not every opening. A started read can be here.
    brief: day.brief && {
      seconds: day.brief.seconds,
      sittings: day.brief.sittings.length,
      books: [...new Set(day.brief.sittings.map((s) => s.bookId))]
        .slice(0, limits.entries)
        .map((bookId) => ({ bookId, title: title(bookId) })),
      milestones: day.brief.sittings
        .flatMap((s) => s.milestones)
        .slice(0, limits.entries)
        .map(shapeMilestone),
    },
    milestones: day.milestones.slice(0, limits.entries).map(shapeMilestone),
    ...count("milestoneCount", day.milestones),
    highlights: day.highlights.slice(0, limits.entries).map((h) => ({
      bookId: h.bookId,
      title: title(h.bookId),
      highlightCount: h.highlightCount,
      highlights: shapeHighlights(h.highlights, limits),
    })),
    ...count("highlightedBookCount", day.highlights),
    journal: day.journal.slice(0, limits.entries).map((j) => ({
      id: j.id,
      bookId: j.bookId,
      title: title(j.bookId),
      body: clip(j.body),
      createdAt: j.createdAt,
    })),
    ...count("journalCount", day.journal),
    achievements: day.achievements
      .slice(0, limits.entries)
      .map(({ name, description, awardedAt }) => ({ name, description, awardedAt })),
    ...count("achievementCount", day.achievements),
  };
}

/** The details of the books the shaped days name; a cut entry's book is left out. */
function shapeBooks(
  books: ReadingTimelineBook[],
  days: Array<ReturnType<typeof shapeDay>>,
) {
  const named = new Set<number | null>();
  for (const day of days)
    for (const entry of [
      ...day.sittings,
      ...(day.brief?.books ?? []),
      ...day.milestones,
      ...day.highlights,
      ...day.journal,
    ])
      named.add(entry.bookId);
  return books
    .filter((b) => named.has(b.id))
    .map((b) => ({
      bookId: b.id,
      title: b.title,
      authors: b.authors,
      libraryId: b.libraryId,
      libraryName: b.libraryName,
      pageCount: b.pageCount,
    }));
}

const dayKey = z.string().refine(isDateKey, "Use a valid YYYY-MM-DD calendar date");

/** The day-by-day reading timeline (BookOrbit v3.14+). */
export function registerReadingTimelineTool(
  server: McpServer,
  client: BookOrbitClient,
): void {
  server.registerTool(
    "get_reading_timeline",
    {
      title: "Get reading timeline",
      annotations: READ_ONLY_ANNOTATIONS,
      description:
        "What the user read and listened to, day by day, in their time zone. Without `day`: the latest days that have anything (default 7, max 31), newest first; pass nextCursor back as `cursor` for more, until it is null. To start at a date, pass the day after it as `cursor` (the day before it with order oldest), because the cursor's own day is left out. With `day`: that one day with more detail; `days` is empty when nothing was recorded.\n" +
        "Each day has reading and listening seconds and `sittings`: sessions of one book less than ten minutes apart, with times, progress (0-100), devices, and the milestones (started, completed, skimmed, abandoned) and highlights that belong to them. titleDay totals a book read in several sittings that day. moreSittings counts the ones left out, and brief covers openings under a minute. milestones, highlights and journal on the day itself belong to books without a sitting. removedSeconds is time on books since deleted. A medium or device filter leaves only sittings, without milestones, highlights or journal. A *Count field beside a list means the list was cut; ask for that `day` to see more.\n" +
        "Use get_reading_statistic reading-calendar for a year of daily totals, get_reading_sessions for every session of one book, and get_reading_history for finished books.",
      inputSchema: {
        day: dayKey.optional().describe("One day, YYYY-MM-DD. Not with cursor or limit."),
        cursor: dayKey
          .optional()
          .describe(
            "nextCursor from the previous answer, or any YYYY-MM-DD; that day is not included.",
          ),
        limit: z
          .number()
          .int()
          .min(1)
          .max(31)
          .optional()
          .describe("Days to return (default 7)."),
        order: z
          .enum(["newest", "oldest"])
          .optional()
          .describe("Order of days and of sittings within a day (default newest)."),
        libraryId: positiveId
          .optional()
          .describe(
            "Only this library (list_libraries). One you cannot see gives an empty answer.",
          ),
        search: z.string().trim().max(200).optional().describe("Title or author text."),
        bookId: positiveId
          .optional()
          .describe("Only this book, with its linked editions."),
        medium: z.enum(["reading", "listening"]).optional(),
        device: z
          .enum(READING_TIMELINE_DEVICES)
          .optional()
          .describe("Where the reading was recorded."),
      },
    },
    async ({ day, cursor, limit, ...filter }) =>
      guard(async () => {
        if (day !== undefined) {
          if (cursor !== undefined || limit !== undefined)
            throw new Error(
              "day returns one day; do not combine it with cursor or limit",
            );
          const res = await client.getReadingTimelineDay(day, filter);
          const titles = new Map(res.books.map((b) => [b.id, b.title]));
          const days = res.day ? [shapeDay(res.day, titles, DAY_LIMITS)] : [];
          return ok({
            timezone: res.timezone,
            days,
            books: shapeBooks(res.books, days),
            nextCursor: null,
          });
        }
        const res = await client.getReadingTimeline({ ...filter, cursor, limit });
        const titles = new Map(res.books.map((b) => [b.id, b.title]));
        const days = res.days.map((d) => shapeDay(d, titles, PAGE_LIMITS));
        return ok({
          timezone: res.timezone,
          days,
          books: shapeBooks(res.books, days),
          nextCursor: res.nextCursor,
        });
      }),
  );
}
