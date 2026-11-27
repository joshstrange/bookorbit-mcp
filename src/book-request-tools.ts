import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { BookOrbitClient } from "./bookorbit-client.js";
import { searchRequestInputShape, requestBookInputShape } from "./book-request-schema.js";
import { EXTERNAL_READ_ANNOTATIONS, guard, ok } from "./tool-utils.js";

/** The beta request flow: discover choices, then submit the explicitly selected provider record. */
export function registerBookRequestTools(
  server: McpServer,
  client: BookOrbitClient,
): void {
  server.registerTool(
    "search_requestable_books",
    {
      title: "Search books to request",
      annotations: EXTERNAL_READ_ANNOTATIONS,
      description:
        "Search external metadata providers for an EPUB ebook request. Returns bounded choices with providerKey/providerId, edition metadata, ownership/request status, provider warnings and configured destination. Use the selected record's IDs with request_book. Search does not submit a request.",
      inputSchema: searchRequestInputShape,
    },
    async (input) => guard(async () => ok(await client.searchRequestableBooks(input))),
  );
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
        "WRITE: Create or join a BookOrbit request for the EPUB ebook selected by the user. Pass exact providerKey/providerId from search_requestable_books; metadata is looked up again before submission. Uses the normal request queue and server permissions/default destination; configured automation may download/import it. Optional language, note and destination overrides are supported. No admin approval, self-fulfilment or manual release-grab action is performed.",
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
          statusReason: request.statusReason,
          createdAt: request.createdAt,
          updatedAt: request.updatedAt,
        });
      }),
  );
}
