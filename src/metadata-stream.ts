import { z } from "zod";
import {
  metadataCandidateSchema,
  type RequestMetadataCandidate,
} from "./book-request-schema.js";
import { metadataProviderKeySchema } from "./metadata-providers.js";

/** Read a bounded metadata SSE stream, including UTF-8/chunk boundaries and provider status events. */
export async function readMetadataStream(response: Response, limit: number) {
  if (
    !response.body ||
    !response.headers.get("content-type")?.toLowerCase().startsWith("text/event-stream")
  )
    throw new Error("BookOrbit metadata search did not return an SSE stream.");
  const statusSchema = z.object({
    provider: metadataProviderKeySchema,
    outcome: z.enum(["timeout", "throttled", "failed"]),
  });
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const candidates: RequestMetadataCandidate[] = [];
  const warnings: string[] = [];
  const seen = new Set<string>();
  let buffer = "",
    event = "message",
    lines: string[] = [],
    bytes = 0;
  let limitReached = false,
    interrupted = false;
  function dispatch() {
    if (!lines.length) {
      event = "message";
      return;
    }
    const raw = lines.join("\n");
    lines = [];
    try {
      const parsed: unknown = JSON.parse(raw);
      if (event === "provider-status") {
        const status = statusSchema.safeParse(parsed);
        if (status.success)
          warnings.push(`${status.data.provider}: ${status.data.outcome}`);
        else warnings.push("An unrecognized provider status was skipped.");
      } else if (event === "message") {
        const candidate = metadataCandidateSchema.safeParse(parsed);
        if (!candidate.success)
          warnings.push("A provider returned an unusable candidate; it was skipped.");
        else {
          const key = `${candidate.data.provider}\0${candidate.data.providerId}`;
          if (!seen.has(key)) {
            seen.add(key);
            candidates.push(candidate.data);
            limitReached = candidates.length >= limit;
          }
        }
      }
    } catch {
      warnings.push("A malformed metadata event was skipped.");
    }
    event = "message";
  }
  function line(value: string) {
    if (!value) {
      dispatch();
      return;
    }
    if (value.startsWith(":")) return;
    const colon = value.indexOf(":");
    const field = colon < 0 ? value : value.slice(0, colon);
    let content = colon < 0 ? "" : value.slice(colon + 1);
    if (content.startsWith(" ")) content = content.slice(1);
    if (field === "data") lines.push(content);
    if (field === "event") event = content || "message";
  }
  function drain(final = false) {
    while (!limitReached) {
      const match = /[\r\n]/.exec(buffer);
      if (!match) break;
      const index = match.index;
      if (buffer[index] === "\r" && index === buffer.length - 1 && !final) break;
      const length = buffer[index] === "\r" && buffer[index + 1] === "\n" ? 2 : 1;
      const value = buffer.slice(0, index);
      buffer = buffer.slice(index + length);
      line(value);
    }
    if (final && !limitReached) {
      if (buffer) line(buffer);
      buffer = "";
      dispatch();
    }
  }
  try {
    while (!limitReached) {
      const { value, done } = await reader.read();
      if (done) {
        buffer += decoder.decode();
        drain(true);
        break;
      }
      bytes += value.byteLength;
      if (bytes > 2 * 1024 * 1024) {
        interrupted = true;
        warnings.push("Metadata response limit reached; search is incomplete.");
        break;
      }
      buffer += decoder.decode(value, { stream: true });
      drain();
    }
  } catch (error) {
    if (!candidates.length) throw error;
    interrupted = true;
    warnings.push("Metadata search was interrupted; returned results are incomplete.");
  } finally {
    try {
      await reader.cancel();
    } catch {
      /* A failed or already closed stream has nothing to cancel. */
    }
    reader.releaseLock();
  }
  return {
    candidates,
    warnings: [...new Set(warnings)].slice(0, 20),
    limitReached,
    incomplete: interrupted || limitReached || warnings.length > 0,
  };
}
