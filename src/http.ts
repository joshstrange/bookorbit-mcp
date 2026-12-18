#!/usr/bin/env node
import { createServer } from "node:http";
import { configNotices, loadConfig, loadHttpConfig } from "./config.js";
import { BookOrbitClient } from "./bookorbit-client.js";
import { BookCache } from "./cache.js";
import { AnnotationNotes, annotationNotesFile } from "./annotation-notes.js";
import { BookService } from "./book-service.js";
import { buildServer } from "./build-server.js";
import { createMcpHttpHandler } from "./http-server.js";
import { createUploadHandler } from "./upload-http.js";
import { UploadTickets } from "./upload-tickets.js";

/**
 * HTTP mode: stateless MCP Streamable HTTP on POST /mcp. Configuration comes
 * from the process environment only (no .env loader). One client, cache and
 * service are shared by every request, so logins and text caches are reused.
 */
function main(): void {
  const config = loadConfig();
  for (const notice of configNotices(config)) console.error(notice);
  const { host, port, allowedHosts, publicUrl } = loadHttpConfig();

  const client = new BookOrbitClient(config.client);
  const cache = new BookCache(config.cacheDir);
  const service = new BookService(client, cache, undefined, {
    extractTimeoutMs: config.pdfExtractTimeoutMs,
  });
  // Prune old cache generations in the background; it never blocks a request.
  void service.sweepCache();
  const annotationNotes = new AnnotationNotes(annotationNotesFile(config.cacheDir));
  // Uploads need an address the sender can reach, and are a write.
  const uploads =
    publicUrl && !config.readOnly ? new UploadTickets(publicUrl) : undefined;

  const handler = createMcpHttpHandler(
    () =>
      buildServer(client, service, {
        readOnly: config.readOnly,
        annotationColor: config.annotationColor,
        annotationNotes,
        uploads,
      }),
    {
      allowedHosts,
      ...(uploads
        ? {
            upload: {
              handle: createUploadHandler(client, uploads),
              publicHost: new URL(uploads.publicUrl).host,
            },
          }
        : {}),
    },
  );
  const server = createServer((req, res) => {
    handler(req, res).catch((err: unknown) => {
      console.error(`MCP HTTP handler failed: ${(err as Error).message}`);
      if (!res.headersSent) res.writeHead(500, { "content-type": "application/json" });
      res.end();
    });
  });
  server.on("error", (err) => {
    console.error(`Fatal: ${err.message}`);
    process.exit(1);
  });
  server.listen(port, host, () => {
    console.error(`bookorbit-mcp server ready (http://${host}:${port}/mcp).`);
  });

  const shutdown = () => {
    server.close(() => process.exit(0));
    server.closeAllConnections();
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

try {
  main();
} catch (err) {
  console.error(`Fatal: ${(err as Error).message}`);
  process.exit(1);
}
