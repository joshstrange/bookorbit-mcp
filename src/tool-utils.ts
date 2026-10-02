import { BookOrbitError } from "./bookorbit-client.js";
import type { Annotation, BookListItem, RelatedBook } from "./types.js";

export const READ_ONLY_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
} as const;

/** True when any of a book's files is an EPUB. */
export function hasEpubFile(files?: BookListItem["files"]): boolean {
  return (files ?? []).some((f) => f.format?.toLowerCase() === "epub");
}

/** Trim a rich browse-book item to the model-friendly fields. */
export function shapeBookListItem(b: BookListItem) {
  return {
    bookId: b.id,
    title: b.title,
    authors: b.authors,
    seriesId: b.seriesId ?? null,
    collapsedSeries: b.collapsedSeries
      ? {
          bookCount: b.collapsedSeries.bookCount,
          readCount: b.collapsedSeries.readCount,
          firstVolumeBookId: b.collapsedSeries.firstVolumeBookId,
          latestVolumeBookId: b.collapsedSeries.latestVolumeBookId,
          firstUnreadBookId: b.collapsedSeries.firstUnreadBookId,
        }
      : undefined,
    seriesName: b.seriesName ?? null,
    seriesIndex: b.seriesIndex ?? null,
    publishedYear: b.publishedYear ?? null,
    genres: b.genres ?? [],
    hasEpub: hasEpubFile(b.files),
  };
}

/** Trim a lighter related-book item. */
export function shapeRelatedBook(b: RelatedBook) {
  return {
    bookId: b.id,
    title: b.title,
    authors: b.authors,
    seriesIndex: b.seriesIndex ?? null,
    isAudiobook: b.isAudiobook ?? false,
    isComic: b.isComic ?? false,
  };
}

/** Shape one annotation into the trimmed, model-friendly object the tools return. */
export function shapeAnnotation(a: Annotation) {
  return {
    id: a.id,
    text: a.text,
    note: a.note,
    chapterTitle: a.chapterTitle,
    chapterIndex: a.chapterIndex,
    color: a.color,
    style: a.style,
    origin: a.origin,
    pageno: a.pageno,
    createdAt: a.createdAt,
    highlightedAt: a.highlightedAt,
    updatedAt: a.updatedAt,
    cfi: a.cfi,
    jumpFileId: a.jumpFileId,
    jumpFileFormat: a.jumpFileFormat,
    positionStatus: a.positionStatus,
    pdf: a.pdf,
  };
}

export type ToolResult = {
  content: Array<
    { type: "text"; text: string } | { type: "image"; data: string; mimeType: string }
  >;
  isError?: boolean;
};

export function ok(data: unknown): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
}

/** Wrap raw image bytes as an MCP image content block (base64). */
export function okImage(img: { data: Buffer; contentType: string }): ToolResult {
  return {
    content: [
      { type: "image", data: img.data.toString("base64"), mimeType: img.contentType },
    ],
  };
}

export function fail(message: string): ToolResult {
  return { content: [{ type: "text", text: message }], isError: true };
}

/** Run a handler, converting API/errors into readable tool errors. */
export async function guard(fn: () => Promise<ToolResult>): Promise<ToolResult> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof BookOrbitError) {
      return fail(`BookOrbit error (${err.status}) on ${err.path}: ${err.message}`);
    }
    return fail(`Error: ${(err as Error).message}`);
  }
}
