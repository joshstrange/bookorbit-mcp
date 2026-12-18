import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { BookOrbitClient } from "./bookorbit-client.js";
import { BookOrbitError } from "./bookorbit-client.js";
import { registerDiscoveryTools } from "./discovery-tools.js";
import { registerBookRequestTools } from "./book-request-tools.js";
import { registerServerInfoTools } from "./server-info-tools.js";
import { registerReadingStateTools } from "./reading-state-tools.js";
import { registerBrowseTools } from "./browse-tools.js";
import { registerWriteTools } from "./write-tools.js";
import { registerAnnotationWriteTools } from "./annotation-write-tools.js";
import { registerUploadTools } from "./upload-tools.js";
import type { UploadTickets } from "./upload-tickets.js";
import { AnnotationNotes } from "./annotation-notes.js";
import { DEFAULT_AI_ANNOTATION_COLOR } from "./config.js";
import {
  EXTERNAL_READ_ANNOTATIONS,
  READ_ONLY_ANNOTATIONS,
  guard,
  ok,
  fail,
  okImage,
  shapeBookListItem,
  shapeSeriesInfo,
  shapeRelatedBook,
  exactRating,
  shapeAnnotation,
  shapeLinkedBook,
} from "./tool-utils.js";
import {
  annotationHubInputShape,
  bookAnnotationInputShape,
  annotatedBooksInputShape,
  seriesInputShape,
  seriesBooksInputShape,
  authorInputShape,
  authorBooksInputShape,
  sessionInputShape,
} from "./tool-inputs.js";
import { smartScopeBooksInputShape } from "./query-schema.js";
import type { BookService } from "./book-service.js";
import {
  BOOK_SHELF_TYPES,
  DASHBOARD_WIDGET_KINDS,
  LIBRARY_STAT_KINDS,
  STOP_MEDIA,
  STOP_STAGES,
  METADATA_FACET_KINDS,
  USER_STAT_KINDS,
  type TextFormat,
} from "./types.js";
import { shapeLibraryStatistic, shapeUserStatistic } from "./statistics.js";

/** Default cap on chapter text returned per call (~6k tokens). */
const DEFAULT_MAX_CHARS = 24_000;
const MAX_ALLOWED_CHARS = 50_000;

/** Default/limit page size for the browse/list tools (series, authors, etc.). */
const DEFAULT_BROWSE_PAGE_SIZE = 25;
const MAX_BROWSE_PAGE_SIZE = 100;

/** Input bounds well above real use: a server rarely has more than a few libraries. */
const MAX_LIBRARY_IDS = 100;
/** A search phrase, not a passage; longer queries would only slow the scan. */
const MAX_SEARCH_QUERY_CHARS = 500;

/** Opt-in EPUB locators, so a model can relate annotation CFI/spine positions to MCP sections. */
const includeLocators = z
  .boolean()
  .optional()
  .describe(
    "Also return each section's spineHref (its EPUB spine file) and startAnchor/endAnchor " +
      "(the fragment IDs bounding it; null means the file's start or end). Use them to match " +
      "annotation CFI or spine locations to MCP chapters. EPUB only: PDF sections always " +
      "carry pageStart/pageEnd instead. Default false.",
  );

/** File selection shared by the text tools. */
const textFileId = z
  .number()
  .int()
  .positive()
  .optional()
  .describe(
    "Select an EPUB or PDF file from get_book. Default: the primary EPUB, else the sole EPUB; " +
      "with no EPUB, the primary or sole PDF. Required when several files qualify.",
  );

/** PDF page fields for one section, or nothing for EPUB. */
function pages(
  parsed: { format: TextFormat; emptyPages?: number[] },
  section: { pageStart?: number; pageEnd?: number },
) {
  if (parsed.format !== "pdf") return {};
  const start = section.pageStart ?? 0;
  const end = section.pageEnd ?? 0;
  return {
    pageStart: section.pageStart,
    pageEnd: section.pageEnd,
    emptyPages: (parsed.emptyPages ?? []).filter((page) => page >= start && page <= end),
  };
}

/** A section's EPUB locators; `chapter` remains the MCP section index. */
function locators(section: {
  spineHref: string;
  startAnchor: string | null;
  endAnchor: string | null;
}) {
  return {
    spineHref: section.spineHref,
    startAnchor: section.startAnchor,
    endAnchor: section.endAnchor,
  };
}

export interface ToolOptions {
  /** Register no write tool (BOOKORBIT_READ_ONLY). Default false. */
  readOnly?: boolean;
  /** The marker color of the MCP's annotations (BOOKORBIT_AI_ANNOTATION_COLOR). */
  annotationColor?: string;
  /** The notes create_annotation wrote, for delete_annotation's check; in memory by default. */
  annotationNotes?: AnnotationNotes;
  /** One-time upload URLs (HTTP mode with MCP_PUBLIC_URL); without it, no upload tool. */
  uploads?: UploadTickets;
}

export function registerTools(
  server: McpServer,
  client: BookOrbitClient,
  service: BookService,
  options: ToolOptions = {},
): void {
  const writes = !options.readOnly;
  const markerColor = options.annotationColor ?? DEFAULT_AI_ANNOTATION_COLOR;
  server.registerTool(
    "search_books",
    {
      annotations: READ_ONLY_ANNOTATIONS,

      title: "Search books",
      description:
        "Search the BookOrbit library by title, author, or series. Returns matching " +
        "books with their bookId and available formats. Use this first to find the " +
        "book (and confirm it has an EPUB or PDF) before reading its text.",
      inputSchema: {
        query: z
          .string()
          .min(1)
          .max(500)
          .describe("Title, author, or series text to search for."),
        limit: z
          .number()
          .int()
          .min(1)
          .max(20)
          .optional()
          .describe("Max results (default server-side)."),
      },
    },
    async ({ query, limit }) =>
      guard(async () => {
        const books = await client.searchBooks(query, limit);
        return ok(
          books.map((b) => ({
            bookId: b.id,

            title: b.title,
            authors: b.authors,
            seriesName: b.seriesName,
            libraryName: b.libraryName,
            formats: b.formats,
            hasEpub: b.formats?.map((f) => f.toLowerCase()).includes("epub") ?? false,
            hasPdf: b.formats?.map((f) => f.toLowerCase()).includes("pdf") ?? false,
          })),
        );
      }),
  );

  server.registerTool(
    "get_book",
    {
      annotations: READ_ONLY_ANNOTATIONS,

      title: "Get book details",
      description:
        "Get full metadata for one book by bookId, including its files and formats. " +
        "Use to pick an EPUB or PDF file for the text tools and to read the description/series info. " +
        "linkedBooks lists other editions or formats of the same work (possibly in other " +
        "libraries, each with hasEpub), e.g. the EPUB edition of an audiobook. genreRefs/tagRefs " +
        "give the genre and tag ids for get_genre and get_genre_books.",
      inputSchema: {
        bookId: z.number().int().describe("The book's id (from search_books)."),
      },
    },
    async ({ bookId }) =>
      guard(async () => {
        const b = await client.getBook(bookId);
        return ok({
          bookId: b.id,

          title: b.title,
          subtitle: b.subtitle,
          libraryId: b.libraryId,
          libraryName: b.libraryName,
          seriesId: b.seriesId,
          seriesMemberships: b.seriesMemberships,
          readStatus: b.readStatus,
          rating: exactRating(b),
          personalNote: b.personalNote,
          pageCount: b.pageCount,
          isbn10: b.isbn10,
          isbn13: b.isbn13,
          collections: b.collections,
          customMetadata: b.customMetadata,
          authors: b.authors,
          seriesName: b.seriesName,
          seriesIndex: b.seriesIndex,
          language: b.language,
          publisher: b.publisher,
          publishedYear: b.publishedYear,
          description: b.description,
          genres: b.genres,
          tags: b.tags,
          genreRefs: (b.genreRefs ?? []).map(({ id, name }) => ({ id, name })),
          tagRefs: (b.tagRefs ?? []).map(({ id, name }) => ({ id, name })),
          editionName: b.editionName ?? null,
          originalPublishedYear: b.originalPublishedYear ?? null,
          linkGroupId: b.linkGroupId ?? null,
          linkIsLead: b.linkIsLead ?? false,
          linkSelf: b.linkSelf ? shapeLinkedBook(b.linkSelf) : null,
          linkedBooks: (b.linkedBooks ?? []).map(shapeLinkedBook),
          providerIds: b.providerIds ?? {},
          providerLinks: b.providerLinks ?? {},
          files: (b.files ?? []).map((f) => ({
            fileId: f.id,
            format: f.format,
            durationSeconds: f.durationSeconds,
            mediaOverlay: f.mediaOverlay,
            role: f.role,
            sizeBytes: f.sizeBytes,
            filename: f.filename,
          })),
          hasEpub: (b.files ?? []).some((f) => f.format?.toLowerCase() === "epub"),
          hasPdf: (b.files ?? []).some((f) => f.format?.toLowerCase() === "pdf"),
        });
      }),
  );

  server.registerTool(
    "list_chapters",
    {
      annotations: READ_ONLY_ANNOTATIONS,

      title: "List chapters",
      description:
        "List a book's chapters/sections with their sizes (character and word counts) " +
        "but NO text. Extracts and caches the EPUB or PDF text on first call. Use this to see " +
        "the book's structure and pick which chapter to read with get_chapter. A PDF's outline " +
        "entries become chapters (one per page without an outline), with pageStart/pageEnd; " +
        "emptyPages lists pages with no text (scanned images that would need OCR). Other " +
        "formats are not supported.",
      inputSchema: {
        fileId: textFileId,
        bookId: z
          .number()
          .int()
          .positive()
          .describe("The book's id (from search_books)."),
        includeLocators,
      },
    },
    async ({ bookId, fileId, includeLocators }) =>
      guard(async () => {
        const parsed = await service.getParsedBook(bookId, fileId);
        const pdf = parsed.format === "pdf";
        return ok({
          bookId: parsed.bookId,
          fileId: parsed.fileId,
          format: parsed.format,

          title: parsed.title,
          author: parsed.author,
          totalChars: parsed.totalChars,
          ...(pdf
            ? { pageCount: parsed.pageCount, emptyPages: parsed.emptyPages ?? [] }
            : {}),
          chapterCount: parsed.sections.length,
          chapters: parsed.sections.map((s) => ({
            chapter: s.index,
            label: s.label,
            charCount: s.charCount,
            wordCount: s.wordCount,
            ...(pdf ? { pageStart: s.pageStart, pageEnd: s.pageEnd } : {}),
            ...(includeLocators && !pdf ? locators(s) : {}),
          })),
        });
      }),
  );

  server.registerTool(
    "get_chapter",
    {
      annotations: READ_ONLY_ANNOTATIONS,

      title: "Get chapter text",
      description:
        "Return the plain text of one chapter/section by its index (from list_chapters). " +
        "Output is capped (default ~24000 chars); if the chapter is longer, use offset " +
        "with the returned nextOffset to page through it. Read only what you need. " +
        "PDF text starts each page with a [Page N] line; pageStart/pageEnd and emptyPages " +
        "describe the chapter's pages.",
      inputSchema: {
        fileId: textFileId,
        bookId: z.number().int().positive().describe("The book's id."),
        chapter: z.number().int().min(0).describe("Chapter index from list_chapters."),
        offset: z
          .number()
          .int()
          .min(0)
          .optional()
          .describe("Start character offset (default 0)."),
        maxChars: z
          .number()
          .int()
          .min(1)
          .max(MAX_ALLOWED_CHARS)
          .optional()
          .describe(`Max characters to return (default ${DEFAULT_MAX_CHARS}).`),
        includeLocators,
      },
    },
    async ({ bookId, fileId, chapter, offset, maxChars, includeLocators }) =>
      guard(async () => {
        const {
          parsed,
          section,
          text: full,
        } = await service.getSection(bookId, chapter, fileId);
        if (!section) {
          return fail(
            `Chapter ${chapter} not found. This book has ${parsed.sections.length} ` +
              `chapters (0..${parsed.sections.length - 1}).`,
          );
        }
        const start = Math.min(offset ?? 0, full.length);
        const cap = maxChars ?? DEFAULT_MAX_CHARS;
        const text = full.slice(start, start + cap);
        const end = start + text.length;
        const hasMore = end < full.length;
        return ok({
          bookId,
          fileId: parsed.fileId,
          format: parsed.format,
          chapter,
          label: section.label,
          ...pages(parsed, section),
          ...(includeLocators && parsed.format !== "pdf" ? locators(section) : {}),
          text,
          offset: start,
          returnedChars: text.length,
          totalChars: full.length,
          hasMore,
          nextOffset: hasMore ? end : null,
        });
      }),
  );

  server.registerTool(
    "get_book_text",
    {
      annotations: READ_ONLY_ANNOTATIONS,

      title: "Get whole-book text",
      description:
        "Page through a book's entire text in reading order, for reading it all the way through. " +
        "Output is capped (default ~24000 chars); continue with offset = nextOffset until " +
        "hasMore is false, and nothing is skipped. Sections are joined with a blank line; " +
        "sections lists each chapter in the page with textOffset (where it begins in text), " +
        "chapterOffset (the get_chapter offset there) and continued (it began on an earlier " +
        "page). Offsets are this tool's own; get_chapter offsets are per chapter. For focused " +
        "reading use list_chapters and get_chapter, or search_in_book.",
      inputSchema: {
        fileId: textFileId,
        bookId: z.number().int().positive().describe("The book's id."),
        offset: z
          .number()
          .int()
          .min(0)
          .optional()
          .describe("Start character offset in the whole book (default 0)."),
        maxChars: z
          .number()
          .int()
          .min(1)
          .max(MAX_ALLOWED_CHARS)
          .optional()
          .describe(`Max characters to return (default ${DEFAULT_MAX_CHARS}).`),
      },
    },
    async ({ bookId, fileId, offset, maxChars }) =>
      guard(async () => {
        const page = await service.getBookText(
          bookId,
          offset ?? 0,
          maxChars ?? DEFAULT_MAX_CHARS,
          fileId,
        );
        return ok(page);
      }),
  );

  server.registerTool(
    "search_in_book",
    {
      annotations: READ_ONLY_ANNOTATIONS,

      title: "Search within a book",
      description:
        "Keyword search inside one book's text. Returns short snippets with the chapter " +
        "index, character offset, and approximate position (percent through the book). " +
        "Use the returned chapter + offset with get_chapter to read the surrounding text. " +
        "PDF hits also give the page they are on.",
      inputSchema: {
        fileId: textFileId,
        bookId: z.number().int().positive().describe("The book's id."),
        query: z
          .string()
          .min(1)
          .max(MAX_SEARCH_QUERY_CHARS)
          .describe(
            `Word or phrase to find (case-insensitive by default), at most ${MAX_SEARCH_QUERY_CHARS} characters.`,
          ),
        maxResults: z
          .number()
          .int()
          .min(1)
          .max(50)
          .optional()
          .describe("Max hits (default 20)."),
        caseSensitive: z
          .boolean()
          .optional()
          .describe("Match case exactly (default false)."),
        includeLocators,
      },
    },
    async ({ bookId, fileId, query, maxResults, caseSensitive, includeLocators }) =>
      guard(async () => {
        const { hits, ...file } = await service.searchInBook(
          bookId,
          query,
          maxResults ?? 20,
          caseSensitive ?? false,
          fileId,
        );
        return ok({
          bookId,
          ...file,
          query,
          hitCount: hits.length,
          hits: hits.map(({ spineHref, startAnchor, endAnchor, ...hit }) =>
            includeLocators ? { ...hit, spineHref, startAnchor, endAnchor } : hit,
          ),
        });
      }),
  );

  server.registerTool(
    "list_annotations",
    {
      title: "List annotations",
      annotations: READ_ONLY_ANNOTATIONS,
      description:
        "Search the user's live highlights and notes across the library, with 1-based pagination and optional book, text, source/style/color, date, note/review and trash filters. Location chapter indices are the reader's, not this MCP's TOC-section indices. A note on a whole comic or DjVu page has empty text and notePage, its 1-based page number. createdByMcp is true for annotations carrying this MCP's marker color (written through this MCP).",
      inputSchema: annotationHubInputShape,
    },
    async (opts) =>
      guard(async () => {
        const result = await client.listAnnotations(opts);
        return ok({
          total: result.total,
          page: result.page,
          pageSize: result.pageSize,
          stats: result.stats,
          annotations: result.items.map((a) => ({
            ...shapeAnnotation(a, markerColor),
            bookId: a.bookId,
            bookTitle: a.bookTitle,
            author: a.author,
          })),
        });
      }),
  );

  server.registerTool(
    "list_annotated_books",
    {
      title: "Find annotated books",
      annotations: READ_ONLY_ANNOTATIONS,
      description:
        "Find a bounded searchable facet list of annotated books with counts. This is not an exhaustive inventory: limit defaults to 20, maximum 50. selectedId includes the selected book even outside the search/limit. Use list_annotations for complete paginated results.",
      inputSchema: annotatedBooksInputShape,
    },
    async (opts) =>
      guard(async () => {
        const books = await client.listAnnotatedBooks(opts);
        return ok({ bookCount: books.length, limit: opts.limit, books });
      }),
  );

  server.registerTool(
    "get_annotations",
    {
      title: "Get a book's annotations",
      annotations: READ_ONLY_ANNOTATIONS,
      description:
        "Read a bounded page of the user's annotations for a book, in server position order by default. annotationCount is the total matching count; page/pageSize navigate results. Preserve CFI/file locators; chapterIndex is the BookOrbit reader index, not the MCP section index. A note on a whole comic or DjVu page has empty text and notePage, its 1-based page number. createdByMcp is true for annotations carrying this MCP's marker color (written through this MCP).",
      inputSchema: { bookId: z.number().int().positive(), ...bookAnnotationInputShape },
    },
    async ({ bookId, ...opts }) =>
      guard(async () => {
        const result = await client.getAnnotations(bookId, opts);
        return ok({
          bookId,
          annotationCount: result.total,
          page: result.page,
          pageSize: result.pageSize,
          stats: result.stats,
          annotations: result.items.map((a) => shapeAnnotation(a, markerColor)),
        });
      }),
  );

  server.registerTool(
    "get_related_books",
    {
      annotations: READ_ONLY_ANNOTATIONS,

      title: "Get related books",
      description:
        "Find books related to one book by bookId: 'similar' recommendations, other books " +
        "in the 'same_series' (with series index), or other books by the 'same_author'. " +
        "Use to suggest what to read next or to explore a series/author.",
      inputSchema: {
        bookId: z.number().int().describe("The book's id (from search_books)."),
        kind: z
          .enum(["similar", "same_series", "same_author"])
          .describe("Which relation to fetch."),
      },
    },
    async ({ bookId, kind }) =>
      guard(async () => {
        const books = await client.getRelatedBooks(bookId, kind);
        return ok({
          bookId,
          kind,
          count: books.length,
          books: books.map(shapeRelatedBook),
        });
      }),
  );

  server.registerTool(
    "suggest_metadata",
    {
      annotations: READ_ONLY_ANNOTATIONS,

      title: "Suggest metadata values (typeahead)",
      description:
        "Typeahead lookup over the library's metadata facets — use it to resolve the exact " +
        "spelling of a name before browsing/filtering (e.g. find the real author or series " +
        "name to feed elsewhere). Pick a 'kind': authors, series, publishers, languages, " +
        "narrators, story-arcs (comics), or the user's own collections (each returns { name }), or genres / tags " +
        "(which also return a filterable { id, name }). Matching is a case- and " +
        "accent-insensitive 'contains' match on 'q', capped at ~15 results (20 for " +
        "collections). 'q' is required — an empty/whitespace 'q' returns [].",
      inputSchema: {
        kind: z.enum(METADATA_FACET_KINDS).describe("Which metadata facet to search."),
        q: z
          .string()
          .min(1)
          .describe("Search term (contains-match). Required; empty returns []."),
      },
    },
    async ({ kind, q }) =>
      guard(async () => {
        const matches = await client.suggestMetadata(kind, q);
        return ok({ kind, q, matches });
      }),
  );

  server.registerTool(
    "list_series",
    {
      title: "List series",
      annotations: READ_ONLY_ANNOTATIONS,
      description:
        "Browse series with name/author/library, completion/gap filters and sorting. Public pages start at one. Resolve a series ID for get_series_books or get_next_series_book. unitCounts counts volumes (with unclassified books), chapters and issues. chapterGapPositions lists missing chapters or issues, each with the volume it belongs to (volumeIndex). volumes and gaps (missing numbers) cover volumes. In a series of only chapters or issues they describe those instead, so do not add the two gap lists together. Both gap lists stop at 8; gapCount and chapterGapPositionCount are the totals.",
      inputSchema: seriesInputShape,
    },
    async (opts) =>
      guard(async () => {
        const res = await client.listSeries(opts);
        return ok({
          total: res.total,
          bookTotal: res.bookTotal,
          page: res.page,
          size: res.size,
          facets: res.facets,
          series: res.items.map((v) => ({
            seriesId: v.id,
            name: v.name,
            bookCount: v.bookCount,
            readCount: v.readCount,
            authors: v.authors,
            lastAddedAt: v.lastAddedAt,
            readingCount: v.readingCount,
            expectedBookCount: v.expectedBookCount,
            volumes: v.volumes,
            volumesTruncated: v.volumesTruncated,
            gaps: v.gaps,
            gapCount: v.gapCount,
            nextBookId: v.nextBookId,
            nextIndex: v.nextIndex,
            nextTitle: v.nextTitle,
            nextUnit: v.nextUnit ?? undefined,
            nextVolumeIndex: v.nextVolumeIndex ?? undefined,
            unitCounts: v.unitCounts ?? undefined,
            chapterReadCount: v.chapterReadCount ?? undefined,
            chapterGapPositions: v.chapterGapPositions ?? undefined,
            chapterGapPositionCount: v.chapterGapPositionCount ?? undefined,
            workCount: v.workCount,
            ownedVolumeCount: v.ownedVolumeCount,
            readVolumeCount: v.readVolumeCount,
            readingVolumeCount: v.readingVolumeCount,
          })),
        });
      }),
  );

  server.registerTool(
    "get_series_books",
    {
      title: "Get books in a series",
      annotations: READ_ONLY_ANNOTATIONS,
      description:
        "Browse books in a series with its summary, exact string series indices, sorting and 1-based pagination. Volumes and unclassified books come before chapters and issues; seriesUnit says which a book is (absent when unclassified) and seriesVolumeIndex the volume a chapter or issue belongs to. `unit` keeps one group. In seriesInfo, possibleGaps covers missing volumes and chapterGapPositions missing chapters and issues; each stops at 50 with its total in possibleGapsCount or chapterGapPositionsCount. In a series of only chapters or issues possibleGaps describes those instead, so do not add the two together. EPUB availability refers to attached files.",
      inputSchema: { seriesId: z.number().int().positive(), ...seriesBooksInputShape },
    },
    async ({ seriesId, ...opts }) =>
      guard(async () => {
        const res = await client.getSeriesBooks(seriesId, opts);
        return ok({
          seriesId,
          total: res.total,
          bookTotal: res.bookTotal,
          page: res.page,
          size: res.size,
          seriesInfo: shapeSeriesInfo(res.seriesInfo),
          books: res.items.map(shapeBookListItem),
        });
      }),
  );

  server.registerTool(
    "list_authors",
    {
      title: "List authors",
      annotations: READ_ONLY_ANNOTATIONS,
      description:
        "Browse library authors with name/library/photo/book-count filters, sorting and 1-based pagination. Use returned IDs with get_author and get_author_books.",
      inputSchema: authorInputShape,
    },
    async (opts) =>
      guard(async () => {
        const res = await client.listAuthors(opts);
        return ok({
          total: res.total,
          bookTotal: res.bookTotal,
          page: res.page,
          size: res.size,
          authors: res.items.map((a) => ({
            authorId: a.id,
            name: a.name,
            sortName: a.sortName,
            bookCount: a.bookCount,
            workCount: a.workCount,
          })),
        });
      }),
  );

  server.registerTool(
    "get_author",
    {
      annotations: READ_ONLY_ANNOTATIONS,

      title: "Get author details",
      description:
        "Get one author by authorId (from list_authors), including their biography " +
        "(description) and book count. Use get_author_books for their books.",
      inputSchema: {
        authorId: z.number().int().describe("The author id (from list_authors)."),
      },
    },
    async ({ authorId }) =>
      guard(async () => {
        const a = await client.getAuthor(authorId);
        return ok({
          authorId: a.id,
          name: a.name,
          sortName: a.sortName,
          description: a.description,
          gender: a.gender ?? null,
          bookCount: a.bookCount,
          workCount: a.workCount,
          lastAddedAt: a.lastAddedAt,
        });
      }),
  );

  server.registerTool(
    "get_author_books",
    {
      title: "Get an author's books",
      annotations: READ_ONLY_ANNOTATIONS,
      description:
        "Browse one author's books with library/sort/series-collapse options and 1-based pagination.",
      inputSchema: { authorId: z.number().int().positive(), ...authorBooksInputShape },
    },
    async ({ authorId, ...opts }) =>
      guard(async () => {
        const res = await client.getAuthorBooks(authorId, opts);
        return ok({
          authorId,
          total: res.total,
          bookTotal: res.bookTotal,
          page: res.page,
          size: res.size,
          books: res.items.map(shapeBookListItem),
        });
      }),
  );

  server.registerTool(
    "list_collections",
    {
      annotations: READ_ONLY_ANNOTATIONS,

      title: "List collections",
      description:
        "List the user's collections (curated shelves). Use a returned collection id with " +
        "get_collection_books to read the books it contains.",
      inputSchema: {},
    },
    async () =>
      guard(async () => {
        const collections = await client.listCollections();
        return ok({ count: collections.length, collections });
      }),
  );

  server.registerTool(
    "get_collection_books",
    {
      annotations: READ_ONLY_ANNOTATIONS,

      title: "Get books in a collection",
      description:
        "List the books in one collection by collectionId (from list_collections), paginated. " +
        "Optionally filter with q or collapse series into a single entry.",
      inputSchema: {
        collectionId: z
          .number()
          .int()
          .describe("The collection id (from list_collections)."),
        page: z.number().int().min(1).optional().describe("1-based page (default 1)."),
        size: z
          .number()
          .int()
          .min(1)
          .max(MAX_BROWSE_PAGE_SIZE)
          .optional()
          .describe(`Items per page (default ${DEFAULT_BROWSE_PAGE_SIZE}).`),
        q: z.string().optional().describe("Filter within the collection."),
        collapseSeries: z
          .boolean()
          .optional()
          .describe("Collapse each series to one entry (default false)."),
      },
    },
    async ({ collectionId, page, size, q, collapseSeries }) =>
      guard(async () => {
        const res = await client.getCollectionBooks(collectionId, {
          page: page ?? 1,
          size: size ?? DEFAULT_BROWSE_PAGE_SIZE,
          q,
          collapseSeries,
        });
        return ok({
          collectionId,
          total: res.total,
          bookTotal: res.bookTotal,
          page: res.page,
          size: res.size,
          books: res.items.map(shapeBookListItem),
        });
      }),
  );

  server.registerTool(
    "list_smart_scopes",
    {
      annotations: READ_ONLY_ANNOTATIONS,

      title: "List smart scopes",
      description:
        "List the user's smart scopes (saved dynamic filters). Use a returned scope id with " +
        "get_smart_scope_books to read the books it currently matches.",
      inputSchema: {},
    },
    async () =>
      guard(async () => {
        const scopes = await client.listSmartScopes();
        return ok({ count: scopes.length, smartScopes: scopes });
      }),
  );

  server.registerTool(
    "get_smart_scope_books",
    {
      annotations: READ_ONLY_ANNOTATIONS,

      title: "Get books in a smart scope",
      description:
        "List the books matched by one smart scope by scopeId (from list_smart_scopes), with " +
        "1-based pagination. Optional q, filter and sort use the query_books grammar: the " +
        "filter is ANDed with the scope's saved filter, and an omitted or empty sort uses the " +
        "scope's saved default sort.",
      inputSchema: {
        scopeId: z
          .number()
          .int()
          .positive()
          .describe("The smart scope id (from list_smart_scopes)."),
        ...smartScopeBooksInputShape,
      },
    },
    async ({ scopeId, ...opts }) =>
      guard(async () => {
        const res = await client.getSmartScopeBooks(scopeId, opts);
        return ok({
          scopeId,
          total: res.total,
          bookTotal: res.bookTotal,
          page: res.page,
          size: res.size,
          books: res.items.map(shapeBookListItem),
        });
      }),
  );

  // --- Reading state ---------------------------------------------------------

  server.registerTool(
    "get_reading_progress",
    {
      annotations: READ_ONLY_ANNOTATIONS,

      title: "Get reading progress",
      description:
        "Get the user's reading progress for one book by bookId: per-file percentage (0-100) and " +
        "position, for files with saved progress, and audiobook progress when present. Use to " +
        "answer 'where am I in this book'; list_reading_progress adds narration and Kobo " +
        "positions for every file.",
      inputSchema: {
        bookId: z.number().int().describe("The book's id (from search_books)."),
      },
    },
    async ({ bookId }) =>
      guard(async () => {
        const rows = await client.getReadingProgress(bookId);
        const progress = rows.map((p) => ({
          fileId: p.fileId,
          percentage: p.percentage,
          pageNumber: p.pageNumber,
          cfi: p.cfi,
          koreaderProgress: p.koreaderProgress,
          updatedAt: p.updatedAt,
        }));
        let audioProgress: unknown = null;
        try {
          audioProgress = await client.getAudioProgress(bookId);
        } catch (err) {
          if (!(err instanceof BookOrbitError && err.status === 404)) throw err;
        }
        return ok({ bookId, progress, audioProgress: audioProgress ?? null });
      }),
  );

  server.registerTool(
    "list_currently_reading",
    {
      annotations: READ_ONLY_ANNOTATIONS,

      title: "List currently reading",
      description:
        "List the books the user is currently reading, each with progress. Use to answer " +
        "'what am I reading right now'.",
      inputSchema: {},
    },
    async () =>
      guard(async () => {
        const res = await client.listCurrentlyReading();
        const books = (res.books ?? []).map((b) => ({
          bookId: b.bookId,

          title: b.title,
          authors: b.authors,
          progress: b.progress,
          fileFormat: b.fileFormat,
          fileId: b.fileId,
          readFileId: b.readFileId,
          readFileFormat: b.readFileFormat,
          readAlongFileId: b.readAlongFileId,
          hasAudio: b.hasAudio,
        }));
        return ok({ count: books.length, books });
      }),
  );

  server.registerTool(
    "get_reading_sessions",
    {
      title: "Get reading sessions",
      annotations: READ_ONLY_ANNOTATIONS,
      description:
        "Read paginated session history and aggregate stats for one book with date, format and sorting filters. Session pagination remains 1-based.",
      inputSchema: { bookId: z.number().int().positive(), ...sessionInputShape },
    },
    async ({ bookId, ...opts }) =>
      guard(async () => {
        const res = await client.getReadingSessions(bookId, opts);
        return ok({
          bookId,
          total: res.total,
          page: res.page,
          pageSize: res.pageSize,
          stats: res.stats,
          sessions: res.items,
        });
      }),
  );

  server.registerTool(
    "get_library_stats",
    {
      annotations: READ_ONLY_ANNOTATIONS,

      title: "Get library statistics",
      description:
        "Get library-wide totals: books, books added this year, storage in bytes, authors, " +
        "series, publishers, and the median metadata score (0-100) with how many books score " +
        "under 50. For genres, languages or publication years use get_library_statistic. " +
        "After a break or a library change, the first answer can be up to a day old; call again " +
        "a few seconds later for fresh numbers.",
      inputSchema: {},
    },
    async () =>
      guard(async () => {
        return ok(await client.getLibraryOverview());
      }),
  );

  server.registerTool(
    "get_reading_stats",
    {
      annotations: READ_ONLY_ANNOTATIONS,

      title: "Get reading statistics",
      description:
        "Get the user's personal reading totals: tracked, started, in-progress, and " +
        "completed book counts, plus mean progress percent.",
      inputSchema: {},
    },
    async () =>
      guard(async () => {
        return ok(await client.getUserStatisticsSummary());
      }),
  );

  server.registerTool(
    "get_library_statistic",
    {
      annotations: READ_ONLY_ANNOTATIONS,

      title: "Get a library statistic",
      description:
        "Get one pre-aggregated, library-wide statistic (not the user's personal reading, " +
        "except library-read; use get_reading_statistic for that, and get_library_stats for " +
        "headline totals). Pick a 'kind':\n" +
        "- Contents: library-formats (books and bytes per format, per library), " +
        "library-genres (top 12 and which share books), genre-distribution (top 25), " +
        "library-languages, library-published (books per publication year), library-length " +
        "(page counts, and listening time in seconds).\n" +
        "- Rankings: library-authors (top 25), library-publishers (top 10), " +
        "library-narrators (top 10, with audiobook totals), library-series (top 50, with " +
        "missing numbers).\n" +
        "- Storage and growth: library-storage (bytes per format and the 50 biggest books), " +
        "library-growth (books added per month or year; byFormat follows the order of " +
        "formats, then every other format).\n" +
        "- Metadata health: library-health (missing details, score grades, how long ago " +
        "metadata was fetched, missing files), metadata-score-distribution.\n" +
        "- library-read: the user's finished, reading, paused and not-started books, per " +
        "library.\n" +
        "In library-series, missing covers the first 24 positions of a series and " +
        "missingCount is the full count. A series whose numbering restarts (comic volumes) has " +
        "missingUnknown instead: look it up with list_series.\n" +
        "For library-* kinds, after a break or a library change, the first answer can be up to a day old; call again " +
        "a few seconds later for fresh numbers.",
      // Strict, so an input from before BookOrbit v3.13 (days, range) is an error, not ignored.
      inputSchema: z
        .object({
          kind: z.enum(LIBRARY_STAT_KINDS).describe("Which library statistic to fetch."),
          libraryIds: z
            .array(z.number().int())
            .max(MAX_LIBRARY_IDS)
            .optional()
            .describe(
              "Restrict to these library ids (default: all shown in Statistics).",
            ),
          granularity: z
            .enum(["monthly", "yearly"])
            .optional()
            .describe("Only for library-growth. Default monthly."),
        })
        .strict(),
    },
    async ({ kind, libraryIds, granularity }) =>
      guard(async () => {
        if (granularity && kind !== "library-growth")
          throw new Error(`${kind} does not take granularity; only library-growth does`);
        const data = await client.getLibraryStatistic(kind, libraryIds);
        return ok({ kind, data: shapeLibraryStatistic(kind, data, granularity) });
      }),
  );

  server.registerTool(
    "get_reading_statistic",
    {
      annotations: READ_ONLY_ANNOTATIONS,

      title: "Get a reading statistic",
      description:
        "Get one pre-aggregated view of the signed-in user's personal reading, in their own " +
        "time zone except session-timeline (for library-wide analytics use get_library_statistic). Pick a 'kind':\n" +
        "- reading-year: time read against the period before, books finished, goal, streaks " +
        "and days read.\n" +
        "- Activity: reading-calendar (time per day, with totals by device, medium and " +
        "format), reading-day (one day's sessions; needs day), reading-rhythm (time by " +
        "weekday and hour, 0 = Sunday), session-length, session-timeline (one ISO week's " +
        "sessions, in UTC).\n" +
        "- Books: nightstand (books in progress now, with time left and stalled ones), " +
        "finished-books (the latest 100; get_reading_history pages through all), genre-hours " +
        "(time by genre, author and book).\n" +
        "- Giving up: where-you-stop (how many books reached 25, 50, 75% and the end, against " +
        "the period before), stopped-books (the books behind one stage; needs stage).\n" +
        "'period' is a year or last-12-months. A year is compared with the whole year before, so " +
        "the current year (the default) looks low until it ends; use last-12-months for an " +
        "even comparison. Times are in seconds.",
      // Strict, so an input from before BookOrbit v3.13 (days, range) is an error, not ignored.
      inputSchema: z
        .object({
          kind: z.enum(USER_STAT_KINDS).describe("Which reading statistic to fetch."),
          libraryIds: z
            .array(z.number().int())
            .max(MAX_LIBRARY_IDS)
            .optional()
            .describe(
              "Restrict to these library ids (default: all shown in Statistics).",
            ),
          period: z
            .string()
            .regex(/^(\d{4}|last-12-months)$/)
            .optional()
            .describe(
              "A four-digit year or last-12-months. Default the current year. Not for reading-day, nightstand or session-timeline.",
            ),
          day: z
            .string()
            .regex(/^\d{4}-\d{2}-\d{2}$/)
            .optional()
            .describe("Only for reading-day, which requires it: YYYY-MM-DD."),
          stage: z
            .enum(STOP_STAGES)
            .optional()
            .describe(
              "Only for stopped-books, which requires it: the furthest the books got, in percent.",
            ),
          medium: z
            .enum(STOP_MEDIA)
            .optional()
            .describe("Only for stopped-books. Default all."),
          year: z
            .number()
            .int()
            .min(1970)
            .max(2100)
            .optional()
            .describe(
              "Only for session-timeline: ISO week-year. Default current. Elsewhere use period.",
            ),
          week: z
            .number()
            .int()
            .min(1)
            .max(53)
            .optional()
            .describe("Only for session-timeline: ISO week number. Default current."),
        })
        .strict(),
    },
    async ({ kind, ...opts }) =>
      guard(async () => {
        const data = await client.getUserStatistic(kind, opts);
        return ok({ kind, data: shapeUserStatistic(kind, data) });
      }),
  );

  server.registerTool(
    "list_libraries",
    {
      annotations: READ_ONLY_ANNOTATIONS,

      title: "List libraries",
      description:
        "List the libraries in the BookOrbit instance with each library's book count, " +
        "total size, and per-format counts.",
      inputSchema: {},
    },
    async () =>
      guard(async () => {
        const libraries = await client.listLibraries();
        const withStats = await Promise.all(
          libraries.map(async (lib) => {
            let stats = null;
            try {
              stats = await client.getLibraryStats(lib.id);
            } catch (err) {
              if (!(err instanceof BookOrbitError && err.status === 404)) throw err;
            }
            return {
              libraryId: lib.id,
              name: lib.name,
              displayOrder: lib.displayOrder,
              stats,
            };
          }),
        );
        return ok({ count: withStats.length, libraries: withStats });
      }),
  );

  server.registerTool(
    "get_dashboard_widget",
    {
      annotations: READ_ONLY_ANNOTATIONS,

      title: "Get a dashboard widget",
      description:
        "Get one pre-computed dashboard 'headline card' — the compact, at-a-glance sibling of " +
        "the richer get_reading_statistic charts. Pick a 'kind':\n" +
        "- Goals & momentum: reading-streak, reading-goal, year-projection, monthly-challenge.\n" +
        "- Reading profile: reading-rhythm (14-day series), reading-dna, diversity-score.\n" +
        "- Nudges / recommendations: neglected-gems (highly-rated but unread; " +
        "its ratings are rounded up to whole stars, get_book has the exact one), long-wait " +
        "(longest-unread), highlight-of-the-day (one of the user's own annotations).\n" +
        "- Overview: library-overview (aggregate totals across all libraries).\n" +
        "(For the 'currently reading' card use list_currently_reading; for the user's " +
        "highlights use list_annotations.) A widget BookOrbit fails to compute is an error.",
      inputSchema: {
        kind: z.enum(DASHBOARD_WIDGET_KINDS).describe("Which dashboard widget to fetch."),
      },
    },
    async ({ kind }) =>
      guard(async () => {
        const data = await client.getDashboardWidget(kind);
        return ok({ kind, data });
      }),
  );

  server.registerTool(
    "get_book_shelf",
    {
      annotations: READ_ONLY_ANNOTATIONS,

      title: "Get a book shelf",
      description:
        "Get a curated shelf of books (full book cards) by 'type': recently-added, " +
        "continue-reading, continue-listening (audiobooks), want-to-read, up-next-in-series, " +
        "random, or smart-scope. Use this to surface reading suggestions and lists no other " +
        "browse tool reaches. 'smart-scope' requires a smartScopeId (from list_smart_scopes).",
      inputSchema: {
        type: z.enum(BOOK_SHELF_TYPES).describe("Which shelf to fetch."),
        limit: z
          .number()
          .int()
          .min(1)
          .max(50)
          .optional()
          .describe("Max books (default 20)."),
        smartScopeId: z
          .number()
          .int()
          .optional()
          .describe("Required only when type is 'smart-scope' (from list_smart_scopes)."),
      },
    },
    async ({ type, limit, smartScopeId }) =>
      guard(async () => {
        if (type === "smart-scope" && smartScopeId == null) {
          return fail(
            "get_book_shelf: type 'smart-scope' requires a smartScopeId (get one from list_smart_scopes).",
          );
        }
        const shelf = await client.getBookShelf(type, { limit, smartScopeId });
        return ok({
          type,
          count: shelf.books.length,
          total: shelf.total,
          books: shelf.books.map(shapeBookListItem),
        });
      }),
  );

  server.registerTool(
    "get_collection",
    {
      annotations: READ_ONLY_ANNOTATIONS,

      title: "Get collection detail",
      description:
        "Get one collection's detail (name, description, icon, book count) by collectionId. " +
        "Companion to get_collection_books; use list_collections to find the id.",
      inputSchema: {
        collectionId: z
          .number()
          .int()
          .describe("The collection's id (from list_collections)."),
      },
    },
    async ({ collectionId }) =>
      guard(async () => {
        return ok(await client.getCollection(collectionId));
      }),
  );

  server.registerTool(
    "search_author_metadata",
    {
      annotations: EXTERNAL_READ_ANNOTATIONS,

      title: "Search external author metadata",
      description:
        "Search external metadata providers for author-biography candidates by name. This is " +
        "EXTERNAL enrichment data (bios, images, provider ids) — NOT your library's authors " +
        "(use search_books / list_authors for those). Useful for 'tell me about this author'. " +
        "A candidate with cache came from BookOrbit's metadata cache (stale: past its TTL, " +
        "served because the provider failed); cacheHits counts them; fresh asks providers live.",
      inputSchema: {
        q: z.string().min(1).describe("Author name to search for."),
        region: z.string().optional().describe("Optional region/locale hint."),
        limit: z
          .number()
          .int()
          .min(1)
          .max(25)
          .optional()
          .describe("Max candidates (default provider-side)."),
        providers: z
          .string()
          .optional()
          .describe("Optional comma-separated provider keys (default: all)."),
        fresh: z
          .boolean()
          .optional()
          .describe(
            "Ask providers live instead of BookOrbit's saved metadata answers (cache=refresh).",
          ),
      },
    },
    async ({ q, region, limit, providers, fresh }) =>
      guard(async () => {
        const candidates = await client.searchAuthorMetadata(q, {
          region,
          limit,
          providers,
          fresh,
        });
        const cacheHits = Array.isArray(candidates)
          ? candidates.filter((c) => (c as { cache?: unknown } | null)?.cache).length
          : undefined;
        return ok({ q, cacheHits, candidates });
      }),
  );

  server.registerTool(
    "get_book_cover",
    {
      annotations: READ_ONLY_ANNOTATIONS,

      title: "Get book cover image",
      description:
        "Get a book's cover image bytes (returned as an image, not text). Use size 'thumbnail' " +
        "for a small image or 'full' for the full-size cover. Errors if the book has no cover.",
      inputSchema: {
        bookId: z.number().int().describe("The book's id (from search_books)."),
        size: z
          .enum(["full", "thumbnail"])
          .optional()
          .describe("Image size (default 'full')."),
      },
    },
    async ({ bookId, size }) =>
      guard(async () => okImage(await client.getBookCover(bookId, size ?? "full"))),
  );

  server.registerTool(
    "get_author_image",
    {
      annotations: READ_ONLY_ANNOTATIONS,

      title: "Get author image",
      description:
        "Get an author's photo bytes (returned as an image, not text). Use size 'thumbnail' " +
        "for a small image or 'full' for the full-size photo. Errors if the author has no image.",
      inputSchema: {
        authorId: z.number().int().describe("The author's id (from list_authors)."),
        size: z
          .enum(["full", "thumbnail"])
          .optional()
          .describe("Image size (default 'full')."),
      },
    },
    async ({ authorId, size }) =>
      guard(async () => okImage(await client.getAuthorImage(authorId, size ?? "full"))),
  );
  registerDiscoveryTools(server, client);
  registerReadingStateTools(server, client);
  registerBrowseTools(server, client);
  registerBookRequestTools(server, client, { writes });
  registerServerInfoTools(server, client, { writes });
  if (writes) {
    registerWriteTools(server, client);
    if (options.uploads) registerUploadTools(server, client, options.uploads);
    registerAnnotationWriteTools(
      server,
      client,
      service,
      markerColor,
      options.annotationNotes ?? new AnnotationNotes(),
    );
  }
}
