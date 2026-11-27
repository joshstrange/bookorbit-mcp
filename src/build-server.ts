import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { BookOrbitClient } from "./bookorbit-client.js";
import type { BookService } from "./book-service.js";
import { registerTools } from "./tools.js";

export const SERVER_NAME = "bookorbit-mcp";
export const SERVER_VERSION = "0.3.0";

/**
 * Build a fully registered MCP server. stdio and HTTP modes both use this, so
 * the advertised tool surface is identical; the client and service (and with
 * them the login state and text cache) are shared across servers.
 */
export function buildServer(client: BookOrbitClient, service: BookService): McpServer {
  const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION });
  registerTools(server, client, service);
  return server;
}
