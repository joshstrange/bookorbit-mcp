import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { BookOrbitClient } from "./bookorbit-client.js";
import type { BookService } from "./book-service.js";
import { registerTools } from "./tools.js";
import { SERVER_NAME, SERVER_VERSION } from "./version.js";

export { SERVER_NAME, SERVER_VERSION };

/** Sent in `initialize`; keep it short (under ~600 characters). */
export const SERVER_INSTRUCTIONS =
  "BookOrbit library tools. Take every ID (bookId, fileId, seriesId, authorId, collectionId, scopeId) " +
  "from a discovery result: search_library, search_books or query_books, or the list_* tools; never guess one. " +
  "Typical read flow: get_book → list_chapters → get_chapter (follow nextOffset), or search_in_book for passages, or get_book_text to read it all. " +
  "Text tools read an EPUB or PDF file. request_book and any tool whose description starts with WRITE change server " +
  "state: call them only on the user's explicit request. get_server_info checks the connection.";

/**
 * Build a fully registered MCP server. stdio and HTTP modes both use this, so
 * the advertised tool surface is identical; the client and service (and with
 * them the login state and text cache) are shared across servers.
 */
export function buildServer(client: BookOrbitClient, service: BookService): McpServer {
  const server = new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION },
    { instructions: SERVER_INSTRUCTIONS },
  );
  registerTools(server, client, service);
  return server;
}
