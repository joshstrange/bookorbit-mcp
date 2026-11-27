import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { BookOrbitClient } from "./bookorbit-client.js";
import { queryBooksInputShape } from "./query-schema.js";
import { positiveId } from "./tool-inputs.js";
import { READ_ONLY_ANNOTATIONS, guard, ok, shapeBookListItem } from "./tool-utils.js";

const kind = z
  .enum(["genre", "tag"])
  .describe("genre or tag: BookOrbit keeps them as separate lists with their own ids.");
const taxonomyId = positiveId.describe(
  "Genre or tag id from list_genres, or from get_book's genreRefs/tagRefs.",
);
const libraryId = positiveId
  .optional()
  .describe("Narrow to one library (from list_libraries).");

/** Genre/tag browse (BookOrbit v3.9+). */
export function registerBrowseTools(server: McpServer, client: BookOrbitClient): void {
  server.registerTool(
    "list_genres",
    {
      title: "List genres or tags",
      annotations: READ_ONLY_ANNOTATIONS,
      description:
        "Browse the library's genres or tags (kind) with visible-book, read and currently-reading counts, sorting and 1-based pagination (default 25, max 100). q is an accent-insensitive contains match. totals counts every genre and tag with visible books, ignoring q. Use an entry's id with get_genre and get_genre_books. Book cards carry genre names only; get_book has the ids.",
      inputSchema: {
        kind,
        page: z.number().int().positive().default(1),
        size: z.number().int().min(1).max(100).default(25),
        q: z.string().trim().max(200).optional(),
        sort: z
          .enum(["name", "bookCount", "readProgress", "libraryCount", "lastAddedAt"])
          .optional()
          .describe("Default name; readProgress is the share of books read."),
        order: z.enum(["asc", "desc"]).optional().describe("Default asc."),
        libraryId,
      },
    },
    async ({ kind, ...opts }) =>
      guard(async () => {
        const res = await client.listTaxonomy(kind, opts);
        return ok({
          kind,
          total: res.total,
          page: res.page,
          size: res.size,
          totals: res.totals ?? null,
          entries: res.items.map((e) => ({
            id: e.id,
            name: e.name,
            bookCount: e.bookCount,
            readCount: e.readCount,
            readingCount: e.readingCount,
            libraryCount: e.libraryCount,
            lastAddedAt: e.lastAddedAt,
          })),
        });
      }),
  );

  server.registerTool(
    "get_genre",
    {
      title: "Get a genre or tag",
      annotations: READ_ONLY_ANNOTATIONS,
      description:
        "One genre or tag by kind and id: name, visible book count, the libraries holding its books (most books first), and up to 40 similarly named genres or tags (similar) with their ids and book counts. A name with no visible books is a 404.",
      inputSchema: { kind, id: taxonomyId },
    },
    async ({ kind, id }) =>
      guard(async () => {
        const [detail, similar] = await Promise.all([
          client.getTaxonomy(kind, id),
          client.getSimilarTaxonomy(kind, id),
        ]);
        return ok({
          kind,
          id: detail.id,
          name: detail.name,
          bookCount: detail.bookCount,
          libraries: detail.libraries.map(({ id, name, bookCount }) => ({
            id,
            name,
            bookCount,
          })),
          similar: similar.items.map(({ id, name, bookCount }) => ({
            id,
            name,
            bookCount,
          })),
        });
      }),
  );

  server.registerTool(
    "get_genre_books",
    {
      title: "Get books in a genre or tag",
      annotations: READ_ONLY_ANNOTATIONS,
      description:
        "Browse the books in one genre or tag with the query_books grammar: q, nested filter, sort, 1-based pagination, randomSeed, collapseSeries and collapseLinked. The filter is ANDed with membership; libraryId narrows to one library. BookOrbit does not check the id here: an unknown id returns an empty page, so take ids from list_genres or get_book.",
      inputSchema: { kind, id: taxonomyId, libraryId, ...queryBooksInputShape },
    },
    async ({ kind, id, libraryId, ...query }) =>
      guard(async () => {
        const res = await client.getTaxonomyBooks(kind, id, query, libraryId);
        return ok({
          kind,
          id,
          total: res.total,
          bookTotal: res.bookTotal,
          page: res.page,
          size: res.size,
          books: res.items.map(shapeBookListItem),
        });
      }),
  );
}
