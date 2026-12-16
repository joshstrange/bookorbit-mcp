import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { z } from "zod";
import { BookOrbitClient } from "../src/bookorbit-client.js";
import type { BookService } from "../src/book-service.js";
import { registerTools, type ToolOptions } from "../src/tools.js";

/** Shared synthetic harness: a real client over a fake upstream, and the registered tools. */
export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

export type Recorded = { method: string; path: string; body?: unknown };
type Upstream = (path: string, init: RequestInit) => Response | Promise<Response>;

/** A client whose requests are recorded as `METHOD`, `/path?query` (without `/api/v1`) and body. */
export function recordingClient(upstream: Upstream) {
  const requests: Recorded[] = [];
  const client = new BookOrbitClient({
    baseUrl: "https://bookorbit.invalid",
    token: "synthetic-session",
    retryDelayMs: 0,
    fetchImpl: (async (input: string | URL | Request, init: RequestInit = {}) => {
      const url = new URL(String(input));
      const path = url.pathname.replace("/api/v1", "") + url.search;
      requests.push({
        method: init.method ?? "GET",
        path,
        ...(init.body ? { body: JSON.parse(String(init.body)) } : {}),
      });
      return upstream(path, init);
    }) as typeof fetch,
  });
  return { client, requests };
}

type ToolConfig = {
  description?: string;
  inputSchema: z.ZodRawShape;
  annotations?: Record<string, boolean>;
};

/** The SDK takes a raw shape or a whole zod object; validate with either. */
export const inputSchemaOf = (schema: z.ZodRawShape | z.ZodTypeAny): z.ZodTypeAny =>
  schema instanceof z.ZodType ? schema : z.object(schema);

/** Register every tool against `client`; `call` validates arguments like the MCP SDK does. */
export function tools(
  client: BookOrbitClient,
  service: BookService = {} as BookService,
  options: ToolOptions = {},
) {
  const handlers = new Map<string, (args: never) => Promise<unknown>>();
  const configs = new Map<string, ToolConfig>();
  const server = {
    registerTool(name: string, cfg: ToolConfig, fn: (args: never) => Promise<unknown>) {
      configs.set(name, cfg);
      handlers.set(name, fn);
    },
  };
  registerTools(server as never, client, service, options);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const fn = handlers.get(name);
    assert.ok(fn, `missing tool ${name}`);
    const parsed = inputSchemaOf(configs.get(name)!.inputSchema).parse(args);
    const result = (await fn(parsed as never)) as {
      isError?: boolean;
      content: Array<{ text: string }>;
    };
    return {
      result,
      text: result.content[0].text,
      data: result.isError ? null : JSON.parse(result.content[0].text),
    };
  };
  return { call, configs };
}

/** What Node's fetch throws when a pooled connection was reset under it. */
export const reset = (code = "ECONNRESET") =>
  new TypeError("fetch failed", {
    cause: Object.assign(new Error(`read ${code}`), { code }),
  });

/** Capture the client's stderr lines for one test. */
export function stderrLines(t: TestContext): () => string[] {
  const mock = t.mock.method(console, "error", () => undefined);
  return () => mock.mock.calls.map((call) => String(call.arguments[0]));
}
