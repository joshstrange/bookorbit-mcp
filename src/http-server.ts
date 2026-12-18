import type { IncomingMessage, ServerResponse } from "node:http";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { DRAIN_AFTER_REFUSAL_MS, drainFor, sendJson } from "./http-util.js";

/** Largest accepted POST /mcp body. */
export const MAX_BODY_BYTES = 4 * 1024 * 1024;

class BodyTooLargeError extends Error {}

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

export interface McpHttpOptions {
  /**
   * Accepted `Host` values for /mcp (`host` or `host:port`, lower-case). A
   * name without a port matches any port. Undefined or empty: no Host check.
   */
  allowedHosts?: readonly string[];
  /** Serves /upload/<token>; without it the route does not exist. */
  upload?: {
    handle: (req: IncomingMessage, res: ServerResponse, token: string) => Promise<void>;
    /** MCP_PUBLIC_URL's host, accepted on /upload beside `allowedHosts`. */
    publicHost: string;
  };
}

/** Split a Host header into a lower-cased name and port; IPv6 keeps its brackets. */
function splitHost(value: string): { name: string; port: string | undefined } {
  const host = value.trim().toLowerCase();
  const match = /^(\[[^\]]*\]|[^:]*)(?::(\d*))?$/.exec(host);
  return match ? { name: match[1], port: match[2] } : { name: host, port: undefined };
}

function hostAllowed(header: string | undefined, allowed: readonly string[]): boolean {
  if (!header) return false;
  const { name, port } = splitHost(header);
  return allowed.some((entry) => {
    const want = splitHost(entry);
    return want.name === name && (want.port === undefined || want.port === port);
  });
}

/**
 * Stateless MCP Streamable HTTP handler. Every POST /mcp gets a fresh server
 * from `build()` and its own transport, both closed with the response.
 *
 * DNS-rebinding guard: a browser page can reach a private listener only by
 * sending `Origin`, which the gateway never does, so any /mcp request with
 * an Origin is refused. With `allowedHosts`, a /mcp request whose Host is
 * not listed is refused too. /health is exempt from both checks, because
 * Docker's healthcheck calls it on 127.0.0.1. /upload gets both checks, and
 * also accepts the public URL's own host.
 */
export function createMcpHttpHandler(
  build: () => McpServer,
  options: McpHttpOptions = {},
): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  const allowedHosts = options.allowedHosts?.length ? options.allowedHosts : undefined;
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

    const uploadToken = /^\/upload\/([\w-]+)$/.exec(path)?.[1];
    if (options.upload && uploadToken) {
      const hosts = allowedHosts && [...allowedHosts, options.upload.publicHost];
      if (
        req.headers.origin !== undefined ||
        (hosts && !hostAllowed(req.headers.host, hosts))
      ) {
        req.resume();
        sendJson(res, 403, { ok: false, error: "Forbidden: Origin or Host refused." });
        return;
      }
      await options.upload.handle(req, res, uploadToken);
      return;
    }

    if (path !== "/mcp") {
      sendJson(res, 404, { error: "Not found" });
      return;
    }

    if (req.headers.origin !== undefined) {
      req.resume();
      rpcError(
        res,
        403,
        -32000,
        "Forbidden: requests with an Origin header are refused.",
      );
      return;
    }
    if (allowedHosts && !hostAllowed(req.headers.host, allowedHosts)) {
      req.resume();
      rpcError(res, 403, -32000, "Forbidden: Host is not in MCP_ALLOWED_HOSTS.");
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
        await drainFor(req, DRAIN_AFTER_REFUSAL_MS);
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
