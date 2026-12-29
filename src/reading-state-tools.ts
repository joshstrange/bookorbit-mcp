import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { BookOrbitClient } from "./bookorbit-client.js";
import type { ReadingHistoryItem, ReadingProgressEntry } from "./api-schemas.js";
import { registerReadingTimelineTool } from "./reading-timeline-tool.js";
import { pageInputShape, positiveId } from "./tool-inputs.js";
import { READ_ONLY_ANNOTATIONS, exactRating, guard, ok } from "./tool-utils.js";

const periodShape = {
  year: z
    .number()
    .int()
    .min(1000)
    .max(9999)
    .optional()
    .describe("Calendar year. Omit year and quarter for all time."),
  quarter: z
    .number()
    .int()
    .min(1)
    .max(4)
    .optional()
    .describe("Quarter 1-4 of `year`; requires year."),
};

const libraryId = positiveId
  .optional()
  .describe(
    "Only this library (list_libraries). One you cannot see gives an empty answer.",
  );

/** One finished read, without the cover cache key. */
function shapeRead(r: ReadingHistoryItem) {
  return {
    attemptId: r.id,
    bookId: r.bookId,
    title: r.title,
    authors: r.authors,
    seriesName: r.seriesName ?? null,
    seriesIndex: r.seriesIndex ?? null,
    format: r.format ?? null,
    pageCount: r.pageCount ?? null,
    startedOn: r.startedOn,
    endedOn: r.endedOn,
    outcome: r.outcome,
    readNumber: r.readNumber ?? null,
    completedReads: r.completedReads ?? null,
    progressPercent: r.progressPercent ?? null,
    sessions: r.sessions,
    seconds: r.seconds,
    sources: r.sources ?? [],
    rating: exactRating(r),
    highlightCount: r.highlightCount ?? 0,
    journalCount: r.journalCount ?? 0,
    removedAt: r.removedAt ?? null,
  };
}

/** One file's positions; drops unknown upstream extras. */
function shapePosition(p: ReadingProgressEntry) {
  return {
    fileId: p.fileId,
    percentage: p.percentage,
    updatedAt: p.updatedAt,
    text: { cfi: p.text.cfi, page: p.text.page, updatedAt: p.text.updatedAt },
    narration: {
      seconds: p.narration.seconds,
      fragment: p.narration.fragment,
      sectionIndex: p.narration.sectionIndex,
      percentage: p.narration.percentage,
      updatedAt: p.narration.updatedAt,
    },
    kobo: {
      source: p.kobo.source,
      type: p.kobo.type,
      value: p.kobo.value,
      contentPercent: p.kobo.contentPercent,
    },
    koreader: p.koreader,
  };
}

/** Reading-state reads added since BookOrbit v3.6 (history, grouped progress, timeline). */
export function registerReadingStateTools(
  server: McpServer,
  client: BookOrbitClient,
): void {
  server.registerTool(
    "get_reading_history",
    {
      title: "Get reading history",
      annotations: READ_ONLY_ANNOTATIONS,
      description:
        "The user's finished reads across the library, newest first, with 1-based pagination (default 25, max 100). Only completed reads unless `outcomes` adds skimmed or abandoned ones. Each read has its attemptId, bookId (null once the book was deleted), dates, outcome, readNumber (which finish of the book), sessions, seconds, sources, rating (half stars) and highlight/journal counts. Since BookOrbit v3.10, linked editions count as one work, so finishing another edition counts as a reread. `months` (first page only) counts the filtered reads per YYYY-MM. Filter by year/quarter, libraryId, search (title or author) or bookId. Use get_reading_history_summary for totals and records.",
      inputSchema: {
        ...pageInputShape,
        ...periodShape,
        libraryId,
        outcomes: z
          .array(z.enum(["completed", "skimmed", "abandoned"]))
          .min(1)
          .max(3)
          .optional()
          .describe("Which endings to include (default completed only)."),
        search: z.string().trim().max(200).optional().describe("Title or author text."),
        bookId: positiveId.optional().describe("Only the reads of this book."),
        sort: z
          .enum(["newest", "oldest"])
          .optional()
          .describe("By finish date (default newest)."),
      },
    },
    async (opts) =>
      guard(async () => {
        const res = await client.getReadingHistory(opts);
        return ok({
          total: res.total,
          page: res.page,
          pageSize: res.pageSize,
          hasMore: res.offset + res.items.length < res.total,
          months: res.months ?? null,
          reads: res.items.map(shapeRead),
        });
      }),
  );

  server.registerTool(
    "get_reading_history_summary",
    {
      title: "Get reading history summary",
      annotations: READ_ONLY_ANNOTATIONS,
      description:
        "Totals of the user's completed reads for a year, one quarter of it, or all time: reads, books (distinct works since BookOrbit v3.10, so linked editions count once), rereads, pages, seconds, days read, average rating, outcome counts (skimmed and abandoned are in notCounted, never in the totals), per-month counts for the year, records (longest book, most reread, longest and fastest read), formats, sources, the year's goal (null with libraryId, because the goal counts every library), and the years that have reads.",
      inputSchema: { ...periodShape, libraryId },
    },
    async (period) =>
      guard(async () => ok(await client.getReadingHistorySummary(period))),
  );

  server.registerTool(
    "get_reading_history_marks",
    {
      title: "Get a read's highlights and journal",
      annotations: READ_ONLY_ANNOTATIONS,
      description:
        "A preview of what one finished read left behind: at most 3 highlights and 2 journal entries made between its start and finish, with highlightCount and journalCount as the totals. attemptId comes from get_reading_history. Use list_annotations for every highlight.",
      inputSchema: {
        attemptId: positiveId.describe("attemptId from get_reading_history."),
      },
    },
    async ({ attemptId }) =>
      guard(async () => {
        const marks = await client.getReadingHistoryMarks(attemptId);
        return ok({
          attemptId,
          highlightCount: marks.highlightCount,
          highlights: marks.highlights,
          journalCount: marks.journalCount,
          journal: marks.journal,
        });
      }),
  );

  registerReadingTimelineTool(server, client);

  server.registerTool(
    "list_reading_progress",
    {
      title: "List reading positions per file",
      annotations: READ_ONLY_ANNOTATIONS,
      description:
        "Saved positions for every file of one book (bookId, including files never opened) or for one file (fileId); pass exactly one. Each file has percentage (0-100, the same scale as get_reading_progress), updatedAt, the text position (EPUB cfi or 1-based page), the narration position for read-along or narrated files (seconds, fragment, sectionIndex, percentage 0-100), the Kobo location (contentPercent 0-100) and the KOReader XPointer. sectionIndex is BookOrbit's spine index, not a list_chapters index. Files are paged locally (default 25, max 100).",
      inputSchema: {
        bookId: positiveId.optional().describe("Every file of this book."),
        fileId: positiveId
          .optional()
          .describe("Just this file (a fileId from get_book)."),
        ...pageInputShape,
      },
    },
    async ({ bookId, fileId, page, pageSize }) =>
      guard(async () => {
        const { items } = await client.listReadingProgress({ bookId, fileId });
        return ok({
          ...(bookId != null ? { bookId } : { fileId }),
          total: items.length,
          page,
          pageSize,
          files: items.slice((page - 1) * pageSize, page * pageSize).map(shapePosition),
        });
      }),
  );
}
