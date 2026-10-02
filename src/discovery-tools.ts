import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { BookOrbitClient } from "./bookorbit-client.js";
import { READING_ACTIVITY_KINDS } from "./types.js";
import { queryBooksInputShape } from "./query-schema.js";
import { isDateKey } from "./query-schema.js";
import { pageInputShape, positiveId } from "./tool-inputs.js";
import {
  READ_ONLY_ANNOTATIONS,
  guard,
  ok,
  fail,
  shapeBookListItem,
} from "./tool-utils.js";

/** Current read-only discovery and personal-history API additions. */
export function registerDiscoveryTools(server: McpServer, client: BookOrbitClient): void {
  server.registerTool(
    "search_library",
    {
      title: "Search library entities",
      annotations: READ_ONLY_ANNOTATIONS,
      description:
        "Search books, authors and series with relevance-ranked match explanations. This is bounded metadata discovery, not search inside book text; use query_books for complete paginated book results.",
      inputSchema: {
        query: z.string().trim().min(2).max(200),
        limit: z.number().int().min(1).max(10).default(5),
        libraryId: positiveId.optional(),
      },
    },
    async ({ query, limit, libraryId }) =>
      guard(async () => {
        const data = await client.searchLibrary(query, { limit, libraryId });
        return ok({
          query: data.query,
          books: {
            total: data.books.total,
            items: data.books.items.map((hit) => ({
              ...hit,
              item: shapeBookListItem(hit.item),
            })),
          },
          authors: {
            total: data.authors.total,
            items: data.authors.items.map((hit) => ({
              ...hit,
              item: {
                authorId: hit.item.id,
                name: hit.item.name,
                bookCount: hit.item.bookCount,
              },
            })),
          },
          series: {
            total: data.series.total,
            items: data.series.items.map((hit) => ({
              ...hit,
              item: {
                seriesId: hit.item.id,
                name: hit.item.name,
                bookCount: hit.item.bookCount,
              },
            })),
          },
        });
      }),
  );
  server.registerTool(
    "query_books",
    {
      title: "Query books",
      annotations: READ_ONLY_ANNOTATIONS,
      description:
        "Browse books with text search, nested AND/OR filters, sorting and 1-based pagination. Resolve facet names with suggest_metadata and custom field IDs with list_custom_metadata_fields. Reuse randomSeed across random-sorted pages. collectionOrder sorting requires collection context and is not supported here.",
      inputSchema: queryBooksInputShape,
    },
    async (args) =>
      guard(async () => {
        const data = await client.queryBooks(args);
        return ok({
          total: data.total,
          bookTotal: data.bookTotal,
          page: data.page,
          size: data.size,
          books: data.items.map(shapeBookListItem),
        });
      }),
  );
  server.registerTool(
    "list_custom_metadata_fields",
    {
      title: "List active custom metadata fields",
      annotations: READ_ONLY_ANNOTATIONS,
      description:
        "List active field IDs, labels, value types and enabled libraries. Use custom:<fieldId> in query_books filters and sorts. This does not edit field definitions or book values.",
      inputSchema: {},
    },
    async () =>
      guard(async () => {
        const fields = await client.listCustomMetadataFields();
        return ok({ count: fields.length, fields });
      }),
  );
  server.registerTool(
    "get_next_series_book",
    {
      title: "Get next ebook in a series",
      annotations: READ_ONLY_ANNOTATIONS,
      description:
        "Resolve the next ebook entry in a series using BookOrbit's series order and accessible files. Returns next or null with exact fileId/format. The server's ebook group also includes MOBI/AZW/FB2; only literal EPUB files work with this MCP's text tools.",
      inputSchema: { seriesId: positiveId, bookId: positiveId },
    },
    async ({ seriesId, bookId }) =>
      guard(async () =>
        ok({ seriesId, bookId, ...(await client.getNextSeriesBook(seriesId, bookId)) }),
      ),
  );
  server.registerTool(
    "get_annotation_overview",
    {
      title: "Get annotation overview",
      annotations: READ_ONLY_ANNOTATIONS,
      description:
        "Get live annotation totals, review/trash counts, color/source facets, activity and sync-device summaries. Use list_annotations for paginated passages and notes.",
      inputSchema: {},
    },
    async () => guard(async () => ok(await client.getAnnotationOverview())),
  );
  server.registerTool(
    "get_bookmarks",
    {
      title: "Get ebook bookmarks",
      annotations: READ_ONLY_ANNOTATIONS,
      description:
        "Read bookmark titles and canonical positions for a book. Pagination is local to this MCP: the BookOrbit endpoint returns the whole array. Page numbers start at one; no bookmark writes are performed.",
      inputSchema: { bookId: positiveId, ...pageInputShape },
    },
    async ({ bookId, page, pageSize }) =>
      guard(async () => {
        const all = await client.getBookmarks(bookId);
        return ok({
          bookId,
          page,
          pageSize,
          total: all.length,
          bookmarks: all.slice((page - 1) * pageSize, page * pageSize),
        });
      }),
  );
  server.registerTool(
    "get_reading_attempts",
    {
      title: "Get reading attempts",
      annotations: READ_ONLY_ANNOTATIONS,
      description:
        "Read the user's historical reading attempts, completion/abandonment and rereads for one book, with server-side 1-based pagination.",
      inputSchema: { bookId: positiveId, ...pageInputShape },
    },
    async ({ bookId, page, pageSize }) =>
      guard(async () => {
        const data = await client.getReadingAttempts(bookId, { page, pageSize });
        return ok({
          bookId,
          total: data.total,
          page: data.page,
          pageSize: data.pageSize,
          attempts: data.items,
        });
      }),
  );
  server.registerTool(
    "get_reading_activity",
    {
      title: "Get reading activity",
      annotations: READ_ONLY_ANNOTATIONS,
      description:
        "Get reading activity overview, yearly calendar, one day, session patterns, completion speed, genre time or pace. Preserve returned timezone/calendar dates and duration units. calendar requires year; day requires YYYY-MM-DD. format applies only to completion-speed/pace and media only to pace; there is no days parameter.",
      inputSchema: {
        kind: z.enum(READING_ACTIVITY_KINDS),
        year: z.number().int().min(1).max(9999).optional(),
        day: z
          .string()
          .refine(isDateKey, "Use a valid YYYY-MM-DD calendar date")
          .optional(),
        libraryIds: z.array(positiveId).optional(),
        format: z.string().max(32).optional(),
        media: z.enum(["reading", "listening"]).optional(),
      },
    },
    async ({ kind, year, day, libraryIds, format, media }) =>
      guard(async () => {
        if (kind === "calendar" && year == null)
          return fail("get_reading_activity: calendar requires year.");
        if (kind === "day" && day == null)
          return fail("get_reading_activity: day requires a YYYY-MM-DD date.");
        if (format !== undefined && kind !== "completion-speed" && kind !== "pace")
          return fail("format is supported only for completion-speed and pace.");
        if (media !== undefined && kind !== "pace")
          return fail("media is supported only for pace.");
        return ok({
          kind,
          data: await client.getReadingActivity(kind, {
            libraryIds,
            ...(kind === "calendar" ? { year } : {}),
            ...(kind === "day" ? { day } : {}),
            ...(kind === "completion-speed" || kind === "pace" ? { format } : {}),
            ...(kind === "pace" ? { media } : {}),
          }),
        });
      }),
  );
}
