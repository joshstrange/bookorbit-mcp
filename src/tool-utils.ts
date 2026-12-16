import {
  BookOrbitError,
  UpstreamNetworkError,
  WriteNotSentError,
  networkCause,
  notSentMessage,
} from "./bookorbit-client.js";
import { networkHint, remediationHint } from "./error-hints.js";
import { redactCredentials } from "./redact.js";
import type {
  Annotation,
  BookListItem,
  LinkedBookSummary,
  RelatedBook,
} from "./types.js";

/** Reads that touch only the configured BookOrbit server. */
export const READ_ONLY_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

/** Reads that make BookOrbit query external metadata providers. */
export const EXTERNAL_READ_ANNOTATIONS = {
  ...READ_ONLY_ANNOTATIONS,
  openWorldHint: true,
} as const;

/** True when any of a book's files is an EPUB. */
export function hasEpubFile(files?: BookListItem["files"]): boolean {
  return (files ?? []).some((f) => f.format?.toLowerCase() === "epub");
}

/**
 * A personal rating in half stars. BookOrbit sends a fractional rating as
 * `ratingExact`, with `rating` rounded up to a whole star.
 */
export function exactRating(r: {
  rating?: number | null;
  ratingExact?: number | null;
}): number | null {
  return r.ratingExact ?? r.rating ?? null;
}

/** Missing numbers named per list in a series' detail; the count gives the total. */
const SERIES_GAP_LIMIT = 50;

/**
 * Bound a series' detail: BookOrbit lists every missing number, up to
 * thousands. Drops `chapterGaps`, which repeats `chapterGapPositions`.
 */
export function shapeSeriesInfo(info: unknown): unknown {
  if (!info || typeof info !== "object") return info;
  const shaped: Record<string, unknown> = { ...info };
  delete shaped.chapterGaps;
  for (const key of ["possibleGaps", "chapterGapPositions"]) {
    const gaps = shaped[key];
    if (!Array.isArray(gaps)) continue;
    shaped[key] = gaps.slice(0, SERIES_GAP_LIMIT);
    shaped[`${key}Count`] = gaps.length;
  }
  return shaped;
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
    seriesUnit: b.seriesUnit ?? undefined,
    seriesVolumeIndex: b.seriesVolumeIndex ?? undefined,
    publishedYear: b.publishedYear ?? null,
    genres: b.genres ?? [],
    editionName: b.editionName ?? null,
    linked: b.linked ?? undefined,
    hasEpub: hasEpubFile(b.files),
  };
}

/** Trim one linked edition (drops cover cache keys); a group holds at most 10. */
export function shapeLinkedBook(m: LinkedBookSummary) {
  return {
    bookId: m.bookId,
    libraryId: m.libraryId,
    libraryName: m.libraryName,
    title: m.title,
    formats: m.formats,
    hasEpub: m.formats.some((f) => f.toLowerCase() === "epub"),
    mediaKind: m.mediaKind,
    status: m.status,
    isLead: m.isLead,
    editionName: m.editionName ?? null,
    publisher: m.publisher ?? null,
    publishedYear: m.publishedYear ?? null,
    originalPublishedYear: m.originalPublishedYear ?? null,
    narrators: m.narrators ?? [],
    progress: m.progress ?? null,
    lastReadAt: m.lastReadAt ?? null,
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
/** Whether an annotation carries the MCP's marker color (compared case-insensitively). */
export function hasMarkerColor(
  color: string | null | undefined,
  markerColor: string,
): boolean {
  return color?.toUpperCase() === markerColor.toUpperCase();
}

/**
 * One annotation for tool output. `createdByMcp` is true when its color is
 * the MCP's marker (BOOKORBIT_AI_ANNOTATION_COLOR): what create_annotation
 * stores and delete_annotation requires.
 */
export function shapeAnnotation(a: Annotation, markerColor: string) {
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
    /** 1-based, like the other page numbers the tools return. */
    notePage: a.page ? a.page.page + 1 : undefined,
    starredAt: a.starredAt,
    createdByMcp: hasMarkerColor(a.color, markerColor),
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

/** A readable error, with a "Hint: ..." line for known BookOrbit failures. */
export function errorText(err: unknown): string {
  if (err instanceof BookOrbitError) {
    const hint = remediationHint(err);
    return (
      `BookOrbit error (${err.status}) on ${err.path}: ${err.message}` +
      (hint ? `\nHint: ${hint}` : "")
    );
  }
  // Messages built here can quote a fetch error; never let one carry a credential.
  const message = redactCredentials((err as Error).message);
  const network = findNetworkError(err);
  if (network) return `Error: ${message}\nHint: ${networkHint(network)}`;
  // e.g. a body cut off mid-read ("terminated"): still name the socket error.
  const cause = err instanceof TypeError ? networkCause(err) : "";
  return `Error: ${message}${cause && !message.includes(cause) ? ` (${cause})` : ""}`;
}

/** The request failure behind an error, through at most a few `cause` links. */
function findNetworkError(err: unknown): UpstreamNetworkError | undefined {
  let current = err;
  for (let depth = 0; current && depth < 5; depth++) {
    if (current instanceof UpstreamNetworkError) return current;
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}

/**
 * A write tool's failure before its write was sent (a lookup or check):
 * a network failure says the write was not sent (see `notSentMessage`).
 */
export function beforeSendText(err: unknown, what: string, step: string): string {
  const network = findNetworkError(err);
  if (!network) return errorText(err);
  return errorText(
    new WriteNotSentError(
      notSentMessage(what, `${step} failed first (${(err as Error).message})`, network),
      { cause: err },
    ),
  );
}

/**
 * Run a handler, converting API/errors into readable tool errors. Known
 * BookOrbit failures get a second "Hint: ..." line with the remediation.
 */
export async function guard(fn: () => Promise<ToolResult>): Promise<ToolResult> {
  try {
    return await fn();
  } catch (err) {
    return fail(errorText(err));
  }
}
