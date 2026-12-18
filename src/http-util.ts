import type { IncomingMessage, ServerResponse } from "node:http";

/** How long a refused request may keep streaming before it is answered. */
export const DRAIN_AFTER_REFUSAL_MS = 5_000;

export function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  extra = {},
): void {
  if (res.headersSent) {
    res.end();
    return;
  }
  res.writeHead(status, { "content-type": "application/json", ...extra });
  res.end(JSON.stringify(body));
}

/** Resolve when `req` has been fully read, or after `ms`, whichever is first. */
export function drainFor(req: IncomingMessage, ms: number): Promise<void> {
  if (req.readableEnded || req.destroyed) return Promise.resolve();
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
