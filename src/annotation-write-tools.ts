import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WriteNotConfirmedError, type BookOrbitClient } from "./bookorbit-client.js";
import type { AnnotationNotes } from "./annotation-notes.js";
import type { BookService } from "./book-service.js";
import {
  beforeSendText,
  errorText,
  fail,
  hasMarkerColor,
  ok,
  shapeAnnotation,
} from "./tool-utils.js";
import type { Annotation } from "./types.js";
import { writeGuard } from "./write-tools.js";
import {
  HIGHLIGHT_COLORS,
  createAnnotationInputShape,
  deleteAnnotationInputShape,
  updateAnnotationStyleInputShape,
  type CreateAnnotationBody,
  type HighlightColorName,
  type UpdateAnnotationStyleBody,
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
 * The update_annotation_style name of a stored color (BookOrbit may also hold
 * the bare name), or null for one outside its web palette.
 */
function colorName(color: string | null | undefined): HighlightColorName | null {
  const stored = color?.toUpperCase();
  const match = Object.entries(HIGHLIGHT_COLORS).find(
    ([name, hex]) => stored === hex || stored === name.toUpperCase(),
  );
  return (match?.[0] as HighlightColorName | undefined) ?? null;
}

/**
 * The AI annotation writes: create an EPUB highlight at a quoted passage,
 * recolor or restyle an existing annotation, and delete one this MCP created
 * (identified by its marker color). Never retried.
 */
export function registerAnnotationWriteTools(
  server: McpServer,
  client: BookOrbitClient,
  service: BookService,
  marker: string,
  notes: AnnotationNotes,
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
        "Pass the exact passage you read with get_chapter or get_book_text as quote, and its MCP chapter index; the server finds it in that chapter's XHTML and computes the EPUB CFI BookOrbit's reader uses, so the highlight shows in the BookOrbit reader and syncs to devices like one made there (devices show their nearest palette color). " +
        "If the quote appears more than once in the chapter, pass occurrence (1-based) or a longer quote; a missing quote is an error. " +
        `It is always stored in this MCP's marker color ${marker} (there is no color choice), so list_annotations and get_annotations flag it createdByMcp and delete_annotation can undo it. ` +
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
        return fail(
          beforeSendText(
            error,
            "the annotation create",
            "reading the book to place the quote",
          ),
        );
      }
      const color = marker.toUpperCase();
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
          // What delete_annotation compares the note with later. A failure
          // only makes that refuse once the annotation has a note.
          let unrecorded = "";
          try {
            await notes.remember(
              client.baseUrl,
              result.annotation.id,
              result.annotation.note,
            );
          } catch (error) {
            const reason =
              (error as NodeJS.ErrnoException).code ?? (error as Error).message;
            console.error(
              `bookorbit-mcp: could not record annotation ${result.annotation.id}'s note (${reason}).`,
            );
            unrecorded = result.annotation.note
              ? " The MCP could not record its note, so delete_annotation will refuse it."
              : "";
          }
          return ok({
            httpStatus: result.httpStatus,
            bookId: placement.bookId,
            fileId: placement.fileId,
            chapter: placement.chapter,
            chapterTitle: placement.label,
            occurrence: placement.occurrence,
            occurrences: placement.occurrences,
            annotation,
            note:
              (annotation.createdByMcp
                ? `Stored in this MCP's marker color ${marker}; delete_annotation can remove it until the user edits its note or stars it.`
                : `BookOrbit stored it as ${annotation.color}, not this MCP's marker color ${marker}, so delete_annotation will refuse it.`) +
              unrecorded,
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
    "update_annotation_style",
    {
      title: "Change an annotation's color or style",
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
      description:
        "WRITE: Change the color and/or style of one existing annotation, the user's own included (PATCH /books/{bookId}/annotations/{id}), for example to flag a highlight whose note needs another look. At least one of color and style is required. The note, star, text and position are never changed. Works for any book format. " +
        `color is one of BookOrbit's ten highlight colors. This MCP's marker color ${marker} cannot be set, and an annotation that has it (createdByMcp) keeps it: only its style can change. ` +
        "The result has the previous color and style; tell the user, because BookOrbit keeps no history. Devices show the change on their next sync, in their nearest color and style. Never retried automatically. Needs a write-access API key or a password login.",
      inputSchema: updateAnnotationStyleInputShape,
    },
    async ({ bookId, annotationId, color, style }) => {
      if (color === undefined && style === undefined)
        return fail("Error: Pass color, style or both; nothing was changed.");
      let found;
      try {
        const page = await client.getAnnotations(bookId, {
          annotationId,
          page: 1,
          pageSize: 1,
        });
        found = page.items.find((a) => a.id === annotationId);
      } catch (error) {
        return fail(
          beforeSendText(error, "the annotation update", "looking up the annotation"),
        );
      }
      if (!found)
        return fail(
          `Error: Book ${bookId} has no annotation ${annotationId} (wrong book, not found, or in the trash); nothing was changed. get_annotations lists the book's annotations.`,
        );
      // The marker is what lets delete_annotation remove an annotation, so this
      // tool never takes it off one, nor (the palette excludes it) puts it on.
      if (color !== undefined && hasMarkerColor(found.color, marker))
        return fail(
          `Error: Refusing to recolor annotation ${annotationId}: it has this MCP's marker color ${marker}, which identifies the annotations this MCP created. Nothing was changed. Its style can be changed.`,
        );
      const hex = color && HIGHLIGHT_COLORS[color];
      if (hex && hasMarkerColor(hex, marker))
        return fail(
          `Error: ${color} is this MCP's marker color, which only create_annotation sets; nothing was changed.`,
        );
      const body: UpdateAnnotationStyleBody = {
        ...(color !== undefined && colorName(found.color) !== color && { color: hex }),
        ...(style !== undefined && found.style !== style && { style }),
      };
      const previousName = colorName(found.color);
      const previous = {
        color: found.color,
        colorName: previousName,
        style: found.style,
      };
      if (Object.keys(body).length === 0)
        return ok({
          bookId,
          annotationId,
          changed: false,
          previous,
          annotation: shapeAnnotation(found, marker),
          note: "The annotation already looks like this, so nothing was sent.",
        });
      return writeGuard(
        async () => {
          const result = await client.updateAnnotationStyle(bookId, annotationId, body);
          return ok({
            httpStatus: result.httpStatus,
            bookId,
            annotationId,
            changed: true,
            previous,
            annotation: shapeAnnotation(result.annotation, marker),
            note:
              body.color !== undefined && previousName === null
                ? `The previous color ${found.color} is not one this tool can set, so it cannot restore it exactly.`
                : "To undo, call update_annotation_style with the previous colorName and style.",
          });
        },
        (error) =>
          error instanceof WriteNotConfirmedError
            ? `Check get_annotations for book ${bookId} before trying again. Before this call the color was ${found.color} and the style ${found.style}.`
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
        "An AI highlight the user has since changed is refused too: one they starred, or whose note differs from the one create_annotation wrote (a note this MCP has no record of counts as the user's). " +
        "BookOrbit moves it to its trash, from which the web app's Annotations page can restore it. A 404 means not found or already deleted. Never retried automatically.",
      inputSchema: deleteAnnotationInputShape,
    },
    async ({ bookId, annotationId }) => {
      let found;
      try {
        found = await findMarked(client, bookId, annotationId, marker);
      } catch (error) {
        return fail(
          beforeSendText(error, "the annotation delete", "checking its marker"),
        );
      }
      if (found === "unchecked")
        return fail(
          `Error: Refusing to delete annotation ${annotationId}: book ${bookId} has more than ${MAX_LOOKUP_PAGES * LOOKUP_PAGE_SIZE} annotations in this MCP's marker color, and annotation ${annotationId} is not among the newest of them, so its marker could not be checked.`,
        );
      if (!found)
        return fail(
          `Error: Refusing to delete annotation ${annotationId}: it is not one of book ${bookId}'s annotations in this MCP's marker color ${marker} (it may be one the user made, carry another color, or not exist). delete_annotation only deletes annotations this MCP created.`,
        );
      const refuse = (why: string) =>
        fail(
          `Error: Refusing to delete annotation ${annotationId}: ${why}, so it may now hold the user's own work. Leave it, or ask the user to remove it in BookOrbit.`,
        );
      if (found.starredAt) return refuse("the user starred it after this MCP created it");
      let note;
      try {
        note = await notes.check(client.baseUrl, annotationId, found.note);
      } catch (error) {
        return fail(errorText(error));
      }
      if (note === "changed")
        return refuse(
          "its note has changed since this MCP created it, which means the user edited it",
        );
      if (note === "unknown" && found.note?.trim())
        return refuse(
          "it has a note this MCP has no record of writing (it may have been created by another instance, or the user added the note)",
        );
      return writeGuard(
        async () => {
          const result = await client.deleteAnnotation(bookId, annotationId);
          await notes.forget(client.baseUrl, annotationId).catch(() => undefined);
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
