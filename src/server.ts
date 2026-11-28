#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { configNotices, loadConfig } from "./config.js";
import { BookOrbitClient } from "./bookorbit-client.js";
import { BookCache } from "./cache.js";
import { AnnotationNotes, annotationNotesFile } from "./annotation-notes.js";
import { BookService } from "./book-service.js";
import { buildServer } from "./build-server.js";
import { loadDotEnv } from "./env-file.js";

async function main(): Promise<void> {
  loadDotEnv();
  // `bookorbit-mcp login`: SSO sign-in instead of serving.
  if (process.argv[2] === "login") {
    const { runLoginCli } = await import("./sso-login.js");
    process.exitCode = await runLoginCli(process.argv.slice(3));
    return;
  }
  const config = loadConfig();
  for (const notice of configNotices(config)) console.error(notice);

  const client = new BookOrbitClient(config.client);
  const cache = new BookCache(config.cacheDir);
  const service = new BookService(client, cache, undefined, {
    extractTimeoutMs: config.pdfExtractTimeoutMs,
  });
  // Prune old cache generations in the background; it never blocks a request.
  void service.sweepCache();
  const annotationNotes = new AnnotationNotes(annotationNotesFile(config.cacheDir));

  const server = buildServer(client, service, {
    readOnly: config.readOnly,
    annotationColor: config.annotationColor,
    annotationNotes,
  });

  const transport = new StdioServerTransport();
  await server.connect(transport);
  // stderr is safe for logs; stdout is reserved for the MCP protocol.
  console.error("bookorbit-mcp server ready (stdio).");
}

main().catch((err) => {
  console.error(`Fatal: ${(err as Error).message}`);
  process.exit(1);
});
