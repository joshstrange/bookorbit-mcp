import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { BookOrbitClient } from "./bookorbit-client.js";
import type { BookService } from "./book-service.js";
import { registerTools, type ToolOptions } from "./tools.js";
import { SERVER_NAME, SERVER_VERSION } from "./version.js";

export { SERVER_NAME, SERVER_VERSION };

const READ_INSTRUCTIONS =
  "BookOrbit library tools. Take every ID (bookId, fileId, seriesId, authorId, collectionId, scopeId) " +
  "from a discovery result: search_library, search_books or query_books, or the list_* tools; never guess one. " +
  "Typical read flow: get_book → list_chapters → get_chapter (follow nextOffset), or search_in_book for passages, or get_book_text to read it all. " +
  "Text tools read an EPUB or PDF file. ";

/** Sent in `initialize`; keep it short (under ~600 characters). */
export const SERVER_INSTRUCTIONS =
  READ_INSTRUCTIONS +
  "request_book and any tool whose description starts with WRITE change server " +
  "state: call them only on the user's explicit request. get_server_info checks the connection.";

/** The read-only server's instructions: no write tool is registered, so none is mentioned. */
export const READ_ONLY_SERVER_INSTRUCTIONS =
  READ_INSTRUCTIONS + "get_server_info checks the connection.";

/**
 * Build a fully registered MCP server. stdio and HTTP modes both use this, so
 * the advertised tool surface is identical; the client and service (and with
 * them the login state and text cache) are shared across servers. With
 * `readOnly` (BOOKORBIT_READ_ONLY), no write tool is registered at all.
 */
export function buildServer(
  client: BookOrbitClient,
  service: BookService,
  options: ToolOptions = {},
): McpServer {
  const server = new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION },
    {
      instructions: options.readOnly
        ? READ_ONLY_SERVER_INSTRUCTIONS
        : SERVER_INSTRUCTIONS,
    },
  );
  registerTools(server, client, service, options);
  return server;
}
