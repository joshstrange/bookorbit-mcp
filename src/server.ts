#!/usr/bin/env node
import { existsSync } from "node:fs";
import { join } from "node:path";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { authNotice, loadConfig } from "./config.js";
import { BookOrbitClient } from "./bookorbit-client.js";
import { BookCache } from "./cache.js";
import { BookService } from "./book-service.js";
import { buildServer } from "./build-server.js";

/** Load a local .env for convenience when running directly (best-effort). */
function loadDotEnv(): void {
  const path = join(process.cwd(), ".env");
  if (!existsSync(path)) return;
  try {
    (process as NodeJS.Process & { loadEnvFile?: (p: string) => void }).loadEnvFile?.(
      path,
    );
  } catch {
    // ignore malformed/absent .env
  }
}

async function main(): Promise<void> {
  loadDotEnv();
  const config = loadConfig();
  const notice = authNotice(config);
  if (notice) console.error(notice);

  const client = new BookOrbitClient(config.client);
  const cache = new BookCache(config.cacheDir);
  const service = new BookService(client, cache);

  const server = buildServer(client, service);

  const transport = new StdioServerTransport();
  await server.connect(transport);
  // stderr is safe for logs; stdout is reserved for the MCP protocol.
  console.error("bookorbit-mcp server ready (stdio).");
}

main().catch((err) => {
  console.error(`Fatal: ${(err as Error).message}`);
  process.exit(1);
});
