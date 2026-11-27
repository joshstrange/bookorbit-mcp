import type { IncomingMessage, ServerResponse } from "node:http";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";

/** Largest accepted POST /mcp body. */
export const MAX_BODY_BYTES = 4 * 1024 * 1024;
/** How long an oversized upload may keep streaming after its 413. */
const DRAIN_AFTER_413_MS = 5_000;

class BodyTooLargeError extends Error {}

function sendJson(res: ServerResponse, status: number, body: unknown, extra = {}): void {
  if (res.headersSent) {
    res.end();
    return;
  }
  res.writeHead(status, { "content-type": "application/json", ...extra });
  res.end(JSON.stringify(body));
}

function rpcError(res: ServerResponse, status: number, code: number, message: string) {
  sendJson(res, status, { jsonrpc: "2.0", error: { code, message }, id: null });
}

function readBody(req: IncomingMessage, limit: number): Promise<string> {
  const declared = Number(req.headers["content-length"]);
  if (Number.isFinite(declared) && declared > limit) {
    req.resume();
    return Promise.reject(new BodyTooLargeError());
  }
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let tooLarge = false;
    req.on("data", (chunk: Buffer) => {
      if (tooLarge) return;
      size += chunk.length;
      if (size > limit) {
        tooLarge = true;
        chunks.length = 0;
        reject(new BodyTooLargeError());
        return; // keep draining so the client can read the 413
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (!tooLarge) resolve(Buffer.concat(chunks).toString("utf8"));
    });
    req.on("error", reject);
  });
}

/** Resolve when `req` has been fully read, or after `ms`, whichever is first. */
function drainFor(req: IncomingMessage, ms: number): Promise<void> {
  if (req.readableEnded) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref();
    const done = () => {
      clearTimeout(timer);
      resolve();
    };
    req.once("end", done);
    req.once("error", done);
    req.once("close", done);
    req.resume();
  });
}

/**
 * Stateless MCP Streamable HTTP handler. Every POST /mcp gets a fresh server
 * from `build()` and its own transport, both closed with the response.
 */
export function createMcpHttpHandler(
  build: () => McpServer,
): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  return async (req, res) => {
    const path = new URL(req.url ?? "/", "http://localhost").pathname;

    if (path === "/health") {
      if (req.method !== "GET" && req.method !== "HEAD") {
        sendJson(res, 405, { ok: false }, { allow: "GET, HEAD" });
        return;
      }
      sendJson(res, 200, { ok: true });
      return;
    }

    if (path !== "/mcp") {
      sendJson(res, 404, { error: "Not found" });
      return;
    }

    if (req.method !== "POST") {
      res.setHeader("allow", "POST");
      rpcError(res, 405, -32000, "Method not allowed.");
      return;
    }

    let parsed: unknown;
    try {
      const raw = await readBody(req, MAX_BODY_BYTES);
      parsed = JSON.parse(raw);
    } catch (error) {
      if (error instanceof BodyTooLargeError) {
        // Answer once the upload has drained (so the client can read the 413),
        // or after a deadline; then close the socket so an endless upload
        // can't hold it open.
        await drainFor(req, DRAIN_AFTER_413_MS);
        res.setHeader("connection", "close");
        res.on("finish", () => req.destroy());
        rpcError(res, 413, -32600, `Request body exceeds ${MAX_BODY_BYTES} bytes.`);
      } else if (error instanceof SyntaxError) {
        rpcError(res, 400, -32700, "Parse error: invalid JSON.");
      } else {
        rpcError(res, 400, -32600, "Could not read request body.");
      }
      return;
    }

    try {
      const server = build();
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      res.on("close", () => {
        transport.close().catch(() => {});
        server.close().catch(() => {});
      });
      await server.connect(transport);
      await transport.handleRequest(req, res, parsed);
    } catch (error) {
      console.error(`MCP HTTP request failed: ${(error as Error).message}`);
      rpcError(res, 500, -32603, "Internal server error.");
    }
  };
}
