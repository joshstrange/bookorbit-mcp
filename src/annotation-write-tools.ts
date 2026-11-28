import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WriteNotConfirmedError, type BookOrbitClient } from "./bookorbit-client.js";
import type { BookService } from "./book-service.js";
import { errorText, fail, hasMarkerColor, ok, shapeAnnotation } from "./tool-utils.js";
import type { Annotation } from "./types.js";
import { writeGuard } from "./write-tools.js";
import {
  createAnnotationInputShape,
  deleteAnnotationInputShape,
  type CreateAnnotationBody,
} from "./write-schema.js";

/** The marker check pages through at most this many of a book's marker-colored annotations. */
const LOOKUP_PAGE_SIZE = 100;
const MAX_LOOKUP_PAGES = 20;

/** Both spellings, since BookOrbit's color filter matches the stored string exactly. */
const markerColors = (marker: string) => [
  ...new Set([marker.toUpperCase(), marker.toLowerCase()]),
];

/**
 * The book's annotation `annotationId` among those carrying the marker color,
 * newest first; undefined when it is not one of them.
 */
async function findMarked(
  client: BookOrbitClient,
  bookId: number,
  annotationId: number,
  marker: string,
): Promise<Annotation | undefined | "unchecked"> {
  for (let page = 1; page <= MAX_LOOKUP_PAGES; page++) {
    const result = await client.getAnnotations(bookId, {
      page,
      pageSize: LOOKUP_PAGE_SIZE,
      colors: markerColors(marker),
      sortBy: "createdAt",
      sortDir: "desc",
    });
    const found = result.items.find((a) => a.id === annotationId);
    if (found) return hasMarkerColor(found.color, marker) ? found : undefined;
    if (result.items.length === 0 || page * LOOKUP_PAGE_SIZE >= result.total)
      return undefined;
  }
  return "unchecked";
}

/**
 * The AI annotation writes: create an EPUB highlight at a quoted passage, and
 * delete one this MCP created (identified by its marker color). Never retried.
 */
export function registerAnnotationWriteTools(
  server: McpServer,
  client: BookOrbitClient,
  service: BookService,
  marker: string,
): void {
  server.registerTool(
    "create_annotation",
    {
      title: "Create an annotation",
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      description:
        "WRITE: Highlight a passage in an EPUB, with an optional note, as the user's own annotation (POST /books/{bookId}/annotations). EPUB only for now; PDFs are refused. " +
        "Pass the exact passage you read with get_chapter or get_book_text as quote, and its MCP chapter index; the server finds it in that chapter's XHTML and computes the EPUB CFI BookOrbit's reader uses, so the highlight shows in the BookOrbit reader and syncs like one made there. " +
        "If the quote appears more than once in the chapter, pass occurrence (1-based) or a longer quote; a missing quote is an error. " +
        `It is stored in this MCP's marker color ${marker} unless you pass color, so list_annotations and get_annotations flag it createdByMcp and delete_annotation can undo it. ` +
        "Not idempotent: a repeat creates a second annotation. Never retried automatically; after an unconfirmed outcome check get_annotations before trying again. Needs a write-access API key or a password login.",
      inputSchema: createAnnotationInputShape,
    },
    async (input) => {
      let placement;
      try {
        placement = await service.placeQuote(input.bookId, input.chapter, input.quote, {
          occurrence: input.occurrence,
          fileId: input.fileId,
        });
      } catch (error) {
        // Found before anything is sent: nothing was created.
        return fail(errorText(error));
      }
      const color = (input.color ?? marker).toUpperCase();
      const body: CreateAnnotationBody = {
        cfi: placement.cfi,
        text: placement.text,
        bookFileId: placement.fileId,
        color,
        style: input.style ?? "highlight",
        ...(input.note !== undefined && { note: input.note }),
        chapterTitle: placement.label,
      };
      return writeGuard(
        async () => {
          const result = await client.createAnnotation(input.bookId, body);
          const annotation = shapeAnnotation(result.annotation, marker);
          return ok({
            httpStatus: result.httpStatus,
            bookId: placement.bookId,
            fileId: placement.fileId,
            chapter: placement.chapter,
            chapterTitle: placement.label,
            occurrence: placement.occurrence,
            occurrences: placement.occurrences,
            annotation,
            note: annotation.createdByMcp
              ? `Stored in this MCP's marker color ${marker}; delete_annotation can remove it.`
              : `Stored in ${color}, not this MCP's marker color ${marker}, so it is an ordinary annotation: delete_annotation will refuse it.`,
          });
        },
        (error) =>
          error instanceof WriteNotConfirmedError
            ? `Check get_annotations for book ${input.bookId} (colors ["${color}"]) before trying again: a repeat create would add a duplicate.`
            : error.status >= 400
              ? "BookOrbit refused it, so no annotation was created."
              : undefined,
      );
    },
  );
  server.registerTool(
    "delete_annotation",
    {
      title: "Delete an MCP annotation",
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
      description:
        `WRITE: Delete an annotation this MCP created (DELETE /books/{bookId}/annotations/{id}). Only annotations carrying this MCP's marker color ${marker} (createdByMcp in get_annotations) are deleted; any other annotation, including every one the user made, is refused before anything is sent. ` +
        "BookOrbit moves it to its trash, from which the web app's Annotations page can restore it. A 404 means not found or already deleted. Never retried automatically.",
      inputSchema: deleteAnnotationInputShape,
    },
    async ({ bookId, annotationId }) => {
      let found;
      try {
        found = await findMarked(client, bookId, annotationId, marker);
      } catch (error) {
        return fail(errorText(error));
      }
      if (found === "unchecked")
        return fail(
          `Error: Refusing to delete annotation ${annotationId}: book ${bookId} has more than ${MAX_LOOKUP_PAGES * LOOKUP_PAGE_SIZE} annotations in this MCP's marker color, and annotation ${annotationId} is not among the newest of them, so its marker could not be checked.`,
        );
      if (!found)
        return fail(
          `Error: Refusing to delete annotation ${annotationId}: it is not one of book ${bookId}'s annotations in this MCP's marker color ${marker} (it may be one the user made, carry another color, or not exist). delete_annotation only deletes annotations this MCP created.`,
        );
      return writeGuard(
        async () => {
          const result = await client.deleteAnnotation(bookId, annotationId);
          return ok({
            httpStatus: result.httpStatus,
            bookId,
            annotationId,
            deleted: true,
            text: found.text,
            chapterTitle: found.chapterTitle,
            note: "BookOrbit moved it to its trash; list_annotations with status trashed shows it, and the web app's Annotations page can restore it.",
          });
        },
        (error) =>
          error instanceof WriteNotConfirmedError
            ? `Check get_annotations for book ${bookId} before trying again; a repeat delete returns 404 if the first one succeeded.`
            : undefined,
      );
    },
  );
}
