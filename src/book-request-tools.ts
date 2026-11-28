import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { BookOrbitClient } from "./bookorbit-client.js";
import {
  searchRequestInputShape,
  requestBookInputShape,
  myBookRequestsInputShape,
  type BookRequestItem,
} from "./book-request-schema.js";
import { positiveId } from "./tool-inputs.js";
import {
  EXTERNAL_READ_ANNOTATIONS,
  READ_ONLY_ANNOTATIONS,
  guard,
  ok,
} from "./tool-utils.js";

/** One request, without cover URLs, subscriber identities, decider names or release details. */
function shapeRequest(r: BookRequestItem) {
  return {
    requestId: r.id,
    title: r.title,
    subtitle: r.subtitle ?? null,
    authors: r.authors,
    seriesName: r.seriesName ?? null,
    seriesIndex: r.seriesIndex ?? null,
    isbn10: r.isbn10 ?? null,
    isbn13: r.isbn13 ?? null,
    publishedYear: r.publishedYear ?? null,
    language: r.language ?? null,
    providerKey: r.providerKey ?? null,
    providerId: r.providerId ?? null,
    mediaKind: r.mediaKind,
    status: r.status,
    statusReason: r.statusReason ?? null,
    failureCode: r.failureCode ?? null,
    preferredFormats: r.preferredFormats ?? [],
    note: r.note ?? null,
    requesterUsername: r.requesterUsername ?? null,
    subscriberCount: r.subscribers?.length ?? 0,
    targetLibraryId: r.targetLibraryId ?? null,
    targetLibraryName: r.targetLibraryName ?? null,
    targetFolderId: r.targetFolderId ?? null,
    targetBookId: r.targetBookId ?? null,
    matchedBookId: r.matchedBookId ?? null,
    decidedAt: r.decidedAt ?? null,
    decisionNote: r.decisionNote ?? null,
    selfServe: r.selfServe ?? false,
    dismissed: r.dismissed ?? false,
    companionRequestId: r.companionRequestId ?? null,
    download: r.download
      ? {
          status: r.download.status,
          progressPercent: r.download.progressPercent ?? null,
          errorMessage: r.download.errorMessage ?? null,
        }
      : null,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

/** The beta request flow: discover choices, then submit the explicitly selected provider record. */
export function registerBookRequestTools(
  server: McpServer,
  client: BookOrbitClient,
  { writes = true }: { writes?: boolean } = {},
): void {
  server.registerTool(
    "search_requestable_books",
    {
      title: "Search books to request",
      annotations: EXTERNAL_READ_ANNOTATIONS,
      description:
        "Search external metadata providers for an EPUB ebook request. Returns bounded choices with providerKey/providerId, edition metadata, ownership/request status, provider warnings and configured destination. Each result's cache is set when BookOrbit's metadata cache answered (stale: past its TTL, served because the provider failed) and cacheHits counts them; pass fresh to ask providers live. Use the selected record's IDs with request_book. Search does not submit a request.",
      inputSchema: searchRequestInputShape,
    },
    async (input) => guard(async () => ok(await client.searchRequestableBooks(input))),
  );
  server.registerTool(
    "list_my_book_requests",
    {
      title: "List my book requests",
      annotations: READ_ONLY_ANNOTATIONS,
      description:
        "Follow up on requests: the book requests you made or subscribe to (an existing request request_book joined), newest first by default, with 1-based pagination (default 25, max 100). Filter by view, status, mediaKind or q (title/author). Each request has its requestId, status, statusReason and failureCode (open strings, so new values pass through; an import held for review as another edition, edition_mismatch in BookOrbit v3.10, shows as status needs_review), destination, matchedBookId once imported, and the latest download's status. viewCounts counts your requests per view under the same q/status/mediaKind filters. Requires the book_request_access permission.",
      inputSchema: myBookRequestsInputShape,
    },
    async (opts) =>
      guard(async () => {
        const [page, viewCounts] = await Promise.all([
          client.listMyBookRequests(opts),
          client.getBookRequestViewCounts(opts),
        ]);
        return ok({
          total: page.total,
          page: page.page,
          pageSize: page.pageSize,
          hasMore: (page.page - 1) * page.pageSize + page.items.length < page.total,
          viewCounts,
          requests: page.items.map(shapeRequest),
        });
      }),
  );
  server.registerTool(
    "get_book_request",
    {
      title: "Get a book request",
      annotations: READ_ONLY_ANNOTATIONS,
      description:
        "One book request by requestId (from request_book or list_my_book_requests): status, statusReason, failureCode, destination, matchedBookId and the latest download's status. You can read requests you made or subscribe to.",
      inputSchema: {
        requestId: positiveId.describe(
          "requestId from request_book or list_my_book_requests.",
        ),
      },
    },
    async ({ requestId }) =>
      guard(async () => ok(shapeRequest(await client.getBookRequest(requestId)))),
  );
  // The only write here; read-only mode leaves it out.
  if (!writes) return;
  server.registerTool(
    "request_book",
    {
      title: "Request a selected book",
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
      description:
        "WRITE: Create or join a BookOrbit request for the EPUB ebook selected by the user. Pass exact providerKey/providerId from search_requestable_books; metadata is looked up again before submission. Uses the normal request queue and server permissions/default destination; configured automation may download/import it. Optional language, note and destination overrides are supported. Optional targetBookId files the EPUB into an existing library book, but only one that has NO ebook-kind file (e.g. audiobook-only); a book with any ebook file is refused (400 SUBMIT_TARGET_BOOK_HAS_MEDIUM). When the target joins, its library and folder replace targetLibraryId/targetFolderId; when the target library is loose-file or does not accept ebook formats, BookOrbit drops the target (targetBookId comes back null), and since v3.10 a file the target library refuses at import goes to the default destination instead. Never retried automatically. No admin approval, self-fulfilment or manual release-grab action is performed.",
      inputSchema: requestBookInputShape,
    },
    async (input) =>
      guard(async () => {
        const result = await client.requestBook(input);
        const request = result.request;
        return ok({
          requestId: request.id,
          title: request.title,
          authors: request.authors,
          mediaKind: request.mediaKind,
          status: request.status,
          preferredFormats: request.preferredFormats,
          subscribed: result.subscribed,
          targetLibraryId: request.targetLibraryId,
          targetLibraryName: request.targetLibraryName,
          targetFolderId: request.targetFolderId,
          matchedBookId: request.matchedBookId,
          targetBookId: request.targetBookId ?? null,
          statusReason: request.statusReason,
          createdAt: request.createdAt,
          updatedAt: request.updatedAt,
        });
      }),
  );
}
