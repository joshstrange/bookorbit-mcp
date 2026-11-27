import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  BookOrbitError,
  WriteNotConfirmedError,
  type BookOrbitClient,
} from "./bookorbit-client.js";
import {
  MAX_WRITE_BOOK_IDS,
  setRatingInputShape,
  setReadStatusInputShape,
} from "./write-schema.js";
import { errorText, fail, ok, type ToolResult } from "./tool-utils.js";

/** A write that replaces existing state; repeating it converges. */
const OVERWRITE_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: true,
  openWorldHint: false,
} as const;

/**
 * Run a write handler. When the request reached BookOrbit (an HTTP error or an
 * unconfirmed outcome), `afterSend` adds what the caller should check before
 * trying again. Errors found before sending carry no such note.
 */
async function writeGuard(
  fn: () => Promise<ToolResult>,
  afterSend: (error: BookOrbitError | WriteNotConfirmedError) => string | undefined,
): Promise<ToolResult> {
  try {
    return await fn();
  } catch (error) {
    const sent =
      error instanceof BookOrbitError || error instanceof WriteNotConfirmedError;
    const note = sent ? afterSend(error) : undefined;
    return fail(errorText(error) + (note ? `\n${note}` : ""));
  }
}

const STATUS_PARTIAL_NOTE =
  "BookOrbit's bulk status write is not atomic: some books may already have changed. Check them with get_book or get_reading_attempts instead of retrying blindly.";
/** Refusals BookOrbit makes for the whole request before writing any book (v3.10.0). */
const STATUS_PRE_WRITE_CODES: ReadonlySet<string> = new Set([
  "READING_DATE_STARTED_IN_FUTURE",
  "READING_DATE_FINISHED_IN_FUTURE",
  "READING_DATES_STATUS_CONFLICT",
]);

function statusNote(error: BookOrbitError | WriteNotConfirmedError): string {
  const refusedFirst =
    error instanceof BookOrbitError &&
    ([401, 403, 404, 429].includes(error.status) ||
      STATUS_PRE_WRITE_CODES.has(error.errorCode ?? ""));
  return refusedFirst
    ? "BookOrbit refuses this before writing, so no book should have changed."
    : STATUS_PARTIAL_NOTE;
}

/** Writes to the user's own reading state and collections. Never retried. */
export function registerWriteTools(server: McpServer, client: BookOrbitClient): void {
  server.registerTool(
    "set_read_status",
    {
      title: "Set read status",
      annotations: OVERWRITE_ANNOTATIONS,
      description:
        `WRITE: Set the user's own read status on 1-${MAX_WRITE_BOOK_IDS} books (POST /books/bulk-set-status), optionally with startedAt/finishedAt (YYYY-MM-DD). ` +
        "Side effects: unread or want_to_read on an in-progress book closes its active reading attempt as abandoned (history is kept); read, skimmed or abandoned closes an active attempt with that outcome; read on a book already read rewrites that read's dates instead of adding a reread; reading or on_hold starts an attempt. " +
        "No reading sessions are created. BookOrbit may settle on a different status (reading on a finished book becomes rereading) and returns no per-book result, so confirm with get_book. " +
        "The write is not atomic: after an error some books may already have changed; check them rather than retrying. Never retried automatically. Needs a write-access API key or a password login.",
      inputSchema: setReadStatusInputShape,
    },
    async (input) =>
      writeGuard(async () => {
        const result = await client.setReadStatus(input);
        return ok({
          httpStatus: result.httpStatus,
          status: input.status,
          bookIds: result.bookIds,
          startedAt: input.startedAt,
          finishedAt: input.finishedAt,
          note: "BookOrbit returns no per-book result, and the stored status can differ from the one requested; read it back with get_book or get_reading_attempts.",
        });
      }, statusNote),
  );
  server.registerTool(
    "set_rating",
    {
      title: "Set rating",
      annotations: OVERWRITE_ANNOTATIONS,
      description:
        `WRITE: Set the user's own star rating on 1-${MAX_WRITE_BOOK_IDS} books (POST /books/bulk-set-rating): whole stars 1-5, or null clears it. ` +
        "The rating is personal (per-user; other users' ratings are untouched) and is also stored on the user's latest completed read of each book. " +
        "BookOrbit still requires the library_edit_metadata permission (an API key must be a write key granted it). " +
        "Books whose rating field is locked by an editor are skipped silently; BookOrbit does not report which, so confirm with get_book. " +
        "Atomic: on a refusal nothing changes. Never retried automatically.",
      inputSchema: setRatingInputShape,
    },
    async (input) =>
      writeGuard(
        async () => {
          const result = await client.setRating(input);
          return ok({
            httpStatus: result.httpStatus,
            rating: input.rating,
            bookIds: result.bookIds,
            note: "BookOrbit returns no per-book result and silently skips books whose rating is locked; read ratings back with get_book.",
          });
        },
        (error) =>
          error instanceof WriteNotConfirmedError
            ? "The rating write is atomic: either every unlocked book changed or none did. Check with get_book before retrying."
            : "The rating write is atomic, so no rating changed.",
      ),
  );
}
