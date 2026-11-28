import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { BookOrbitClient } from "./bookorbit-client.js";
import { BookOrbitError } from "./bookorbit-client.js";
import { READ_ONLY_ANNOTATIONS, errorText, guard, ok } from "./tool-utils.js";
import { SERVER_NAME, SERVER_VERSION } from "./version.js";

/** Settle one probe into its value or a readable `{ error }` (never a credential). */
async function probe<T>(
  run: () => Promise<T>,
  describe: (err: unknown) => string = errorText,
): Promise<T | { error: string }> {
  try {
    return await run();
  } catch (err) {
    return { error: describe(err) };
  }
}

/** A connectivity and identity check: tells "server down" from "bad credentials". */
export function registerServerInfoTools(
  server: McpServer,
  client: BookOrbitClient,
  { writes = true }: { writes?: boolean } = {},
): void {
  server.registerTool(
    "get_server_info",
    {
      title: "Get server info",
      annotations: READ_ONLY_ANNOTATIONS,
      description:
        "Check the connection: the MCP server name/version, which auth mode is configured (api_key, token, sso or password; never the secret), whether this server's write tools are enabled or disabled (BOOKORBIT_READ_ONLY), BookOrbit health, the BookOrbit version and feature flags, and the authenticated user (id, username, authenticationMethod, permissions). Each part reports its own error, so a failed health check means the server is down and a 401 on the user means bad credentials.",
      inputSchema: {},
    },
    async () =>
      guard(async () => {
        const [health, bookorbit, user] = await Promise.all([
          probe(
            () => client.getHealth(),
            (err) =>
              err instanceof BookOrbitError
                ? errorText(err)
                : `BookOrbit is unreachable: ${(err as Error).message}`,
          ),
          probe(() => client.getAppInfo()),
          probe(() => client.getCurrentUser()),
        ]);
        return ok({
          mcp: { name: SERVER_NAME, version: SERVER_VERSION },
          authMode: client.authMode,
          writes: writes ? "enabled" : "disabled",
          health,
          bookorbit,
          user,
        });
      }),
  );
}
