import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  BookOrbitError,
  WriteNotConfirmedError,
  type BookOrbitClient,
} from "./bookorbit-client.js";
import type { Collection } from "./api-schemas.js";
import {
  MAX_WRITE_BOOK_IDS,
  collectionBooksInputShape,
  collectionId,
  createCollectionInputShape,
  setRatingInputShape,
  setReadStatusInputShape,
  updateCollectionInputShape,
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
export async function writeGuard(
  fn: () => Promise<ToolResult>,
  afterSend: (error: BookOrbitError | WriteNotConfirmedError) => string | undefined,
): Promise<ToolResult> {
  try {
    return await fn();
  } catch (error) {
    // A failed login/refresh happens before the write is sent: nothing changed.
    const sent =
      (error instanceof BookOrbitError && !error.path.startsWith("/auth/")) ||
      error instanceof WriteNotConfirmedError;
    const note = sent ? afterSend(error) : undefined;
    return fail(errorText(error) + (note ? `\n${note}` : ""));
  }
}

/** One collection, without the owner's user id. */
function shapeCollection(c: Collection) {
  return {
    collectionId: c.id,
    name: c.name,
    icon: c.icon ?? null,
    description: c.description ?? null,
    isPublic: c.isPublic ?? null,
    isOwner: c.isOwner ?? null,
    bookCount: c.bookCount,
    coverAspectRatio: c.coverAspectRatio ?? null,
    syncToKobo: c.syncToKobo ?? null,
    displayOrder: c.displayOrder ?? null,
    createdAt: c.createdAt ?? null,
    updatedAt: c.updatedAt ?? null,
  };
}

/** Only an unconfirmed collection write needs a note; refusals change nothing. */
const unconfirmed =
  (check: string) =>
  (error: BookOrbitError | WriteNotConfirmedError): string | undefined =>
    error instanceof WriteNotConfirmedError ? check : undefined;

const OWNER_RULE =
  "Only the collection's owner (or a superuser) can change it; another user's public collection is read-only.";
const BOOKS_NOTE =
  "BookOrbit does not say which books were new or removed; bookCount counts only books you can currently see. List them with get_collection_books.";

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
      // DTO validation 400s carry no errorCode and are refused before any write.
      (error.status === 400 && !error.errorCode) ||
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
  server.registerTool(
    "create_collection",
    {
      title: "Create a collection",
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      description:
        "WRITE: Create a collection (a curated shelf) owned by the user (POST /collections) and return it with its collectionId. " +
        "The name must be unique among the user's collections (exact, case-sensitive): a duplicate is a 409, which after an unconfirmed create means the first one succeeded. " +
        "icon defaults to FolderOpen; isPublic lets other users see it, but only the owner (or a superuser) can change it. Never retried automatically.",
      inputSchema: createCollectionInputShape,
    },
    async (input) =>
      writeGuard(async () => {
        const result = await client.createCollection(input);
        return ok({
          httpStatus: result.httpStatus,
          collection: shapeCollection(result.collection),
        });
      }, unconfirmed("Check list_collections before trying again; a repeat create with the same name returns 409 if the first one succeeded.")),
  );
  server.registerTool(
    "update_collection",
    {
      title: "Update a collection",
      annotations: OVERWRITE_ANNOTATIONS,
      description:
        "WRITE: Change a collection's name, description (null clears it), icon or isPublic (PATCH /collections/{id}); omitted fields are unchanged, and at least one is required. " +
        `${OWNER_RULE} A name another of your collections uses is a 409. Returns the updated collection. Never retried automatically.`,
      inputSchema: updateCollectionInputShape,
    },
    async (input) =>
      writeGuard(async () => {
        const result = await client.updateCollection(input);
        return ok({
          httpStatus: result.httpStatus,
          collection: shapeCollection(result.collection),
        });
      }, unconfirmed("Check the collection with get_collection before trying again.")),
  );
  server.registerTool(
    "delete_collection",
    {
      title: "Delete a collection",
      annotations: OVERWRITE_ANNOTATIONS,
      description:
        "WRITE: Permanently delete a collection (DELETE /collections/{id}). Its book memberships go with it; the books themselves are untouched. " +
        `${OWNER_RULE} A 404 means the collection was not found or already deleted. Never retried automatically.`,
      inputSchema: { collectionId },
    },
    async ({ collectionId: id }) =>
      writeGuard(
        async () => {
          const result = await client.deleteCollection(id);
          return ok({ httpStatus: result.httpStatus, collectionId: id, deleted: true });
        },
        (error) =>
          error instanceof WriteNotConfirmedError
            ? "Check list_collections before trying again; a repeat delete returns 404 if the first one succeeded."
            : error.status === 404
              ? "The collection was not found or already deleted."
              : undefined,
      ),
  );
  server.registerTool(
    "add_books_to_collection",
    {
      title: "Add books to a collection",
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      description:
        `WRITE: Add 1-${MAX_WRITE_BOOK_IDS} books to a collection (POST /collections/{id}/books); books already in it are kept where they are. ` +
        `${OWNER_RULE} Atomic: an unknown bookId (404) or a book in a library you cannot reach (403) changes nothing. Returns the updated collection; BookOrbit does not say which books were new. Never retried automatically.`,
      inputSchema: collectionBooksInputShape,
    },
    async (input) =>
      writeGuard(async () => {
        const result = await client.addBooksToCollection(input);
        return ok({
          httpStatus: result.httpStatus,
          bookIds: result.bookIds,
          collection: shapeCollection(result.collection),
          note: BOOKS_NOTE,
        });
      }, unconfirmed("Check the collection with get_collection_books before trying again; repeating the add is harmless.")),
  );
  server.registerTool(
    "remove_books_from_collection",
    {
      title: "Remove books from a collection",
      annotations: OVERWRITE_ANNOTATIONS,
      description:
        `WRITE: Remove 1-${MAX_WRITE_BOOK_IDS} books from a collection (DELETE /collections/{id}/books); books not in it are ignored, and the books themselves are untouched. ` +
        `${OWNER_RULE} Atomic. Returns the updated collection; BookOrbit does not say which books were removed. Never retried automatically.`,
      inputSchema: collectionBooksInputShape,
    },
    async (input) =>
      writeGuard(async () => {
        const result = await client.removeBooksFromCollection(input);
        return ok({
          httpStatus: result.httpStatus,
          bookIds: result.bookIds,
          collection: shapeCollection(result.collection),
          note: BOOKS_NOTE,
        });
      }, unconfirmed("Check the collection with get_collection_books before trying again; repeating the removal is harmless.")),
  );
}
