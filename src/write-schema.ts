import { z } from "zod";
import { isDateKey } from "./query-schema.js";

/**
 * Write tool inputs, audited against BookOrbit v3.12.0 DTOs. Every bulk write
 * sends explicit `bookIds` only (never a `query` selection), de-duplicated.
 */

/** Upstream has no cap and processes bulk status writes in batches of 50. */
export const MAX_WRITE_BOOK_IDS = 50;

export const writeBookIds = z
  .array(z.number().int().positive())
  .min(1)
  .max(MAX_WRITE_BOOK_IDS)
  .describe(
    `Book IDs (from search_books, search_library or query_books), 1-${MAX_WRITE_BOOK_IDS}; duplicates are dropped.`,
  );

/** Distinct ids in first-seen order: BookOrbit fails (or races) on duplicates. */
export function uniqueIds(ids: readonly number[]): number[] {
  return [...new Set(ids)];
}

/** Parse write input, reporting every issue as one readable line. */
export function parseWriteInput<T extends z.ZodTypeAny>(
  schema: T,
  input: unknown,
): z.output<T> {
  const parsed = schema.safeParse(input);
  if (!parsed.success)
    throw new Error(
      parsed.error.issues
        .map((issue) =>
          issue.path.length ? `${issue.path.join(".")}: ${issue.message}` : issue.message,
        )
        .join("; "),
    );
  return parsed.data;
}

/** `READ_STATUSES` in `user-book-status.constants.ts`. */
export const READ_STATUSES = [
  "unread",
  "want_to_read",
  "reading",
  "on_hold",
  "rereading",
  "read",
  "skimmed",
  "abandoned",
] as const;
const ACTIVE_STATUSES: ReadonlySet<string> = new Set(["reading", "rereading", "on_hold"]);
const CLEARING_STATUSES: ReadonlySet<string> = new Set(["unread", "want_to_read"]);

const readingDate = (meaning: string) =>
  z
    .string()
    .refine(isDateKey, "Use a valid YYYY-MM-DD calendar date")
    .nullable()
    .optional()
    .describe(
      `${meaning}, as YYYY-MM-DD (not after today in the user's BookOrbit timezone); null clears it, omit leaves it unchanged.`,
    );

export const setReadStatusInputShape = {
  bookIds: writeBookIds,
  status: z
    .enum(READ_STATUSES)
    .describe(
      "The new read status. reading on a book already read becomes rereading upstream.",
    ),
  startedAt: readingDate("When reading started"),
  finishedAt: readingDate(
    "When the read finished or stopped; only with read, skimmed or abandoned",
  ),
};

/** The DTO plus the checks BookOrbit would fail on (identically for every book). */
export const setReadStatusInputSchema = z
  .object(setReadStatusInputShape)
  .superRefine((value, ctx) => {
    if (value.startedAt && value.finishedAt && value.startedAt > value.finishedAt)
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "startedAt must not be after finishedAt",
      });
    if (ACTIVE_STATUSES.has(value.status) && value.finishedAt)
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `finishedAt is only allowed with read, skimmed or abandoned, not ${value.status}`,
      });
    if (CLEARING_STATUSES.has(value.status) && (value.startedAt || value.finishedAt))
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `${value.status} takes no dates; omit startedAt and finishedAt`,
      });
  });
export type SetReadStatusInput = z.input<typeof setReadStatusInputSchema>;

export const setRatingInputShape = {
  bookIds: writeBookIds,
  rating: z
    .number()
    .min(0.5)
    .max(5)
    .multipleOf(0.5)
    .nullable()
    .describe("Stars 0.5-5 in half-star steps, or null to clear the rating. Required."),
};
export const setRatingInputSchema = z.object(setRatingInputShape);
export type SetRatingInput = z.input<typeof setRatingInputSchema>;

/** BookOrbit's custom icon reference (`icon-value.utils.ts`); other names are not checked upstream. */
const CUSTOM_ICON = /^custom:[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** The icon the BookOrbit web client's own tests create collections with. */
export const DEFAULT_COLLECTION_ICON = "FolderOpen";

export const collectionId = z
  .number()
  .int()
  .positive()
  .describe("A collection you own, from list_collections.");
const collectionName = z
  .string()
  .trim()
  .min(1)
  .max(255)
  .describe(
    "Collection name, at most 255 characters; trimmed. Unique among your collections (exact, case-sensitive).",
  );
const collectionIcon = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .refine(
    (icon) => !icon.startsWith("custom:") || CUSTOM_ICON.test(icon),
    "A custom icon must look like custom:my-icon (lowercase letters, digits and single hyphens)",
  );
const collectionDescription = z.string().max(1000);
const collectionVisibility = z
  .boolean()
  .describe("true lets other users see (but not change) the collection.");

export const createCollectionInputShape = {
  name: collectionName,
  description: collectionDescription
    .optional()
    .describe("Optional description, at most 1000 characters."),
  icon: collectionIcon
    .default(DEFAULT_COLLECTION_ICON)
    .describe(
      `A Lucide icon name as the BookOrbit web picker emits it (PascalCase, e.g. BookOpen), or custom:<slug>. Default ${DEFAULT_COLLECTION_ICON}.`,
    ),
  isPublic: collectionVisibility.optional(),
};
export const createCollectionInputSchema = z.object(createCollectionInputShape);
export type CreateCollectionInput = z.input<typeof createCollectionInputSchema>;

export const updateCollectionInputShape = {
  collectionId,
  name: collectionName.optional(),
  description: collectionDescription
    .nullable()
    .optional()
    .describe("New description, at most 1000 characters; null clears it."),
  icon: collectionIcon
    .optional()
    .describe("A Lucide icon name (PascalCase, e.g. BookOpen) or custom:<slug>."),
  isPublic: collectionVisibility.optional(),
};
export const updateCollectionInputSchema = z
  .object(updateCollectionInputShape)
  .refine(
    ({ collectionId: _id, ...fields }) =>
      Object.values(fields).some((value) => value !== undefined),
    "Pass at least one of name, description, icon or isPublic",
  );
export type UpdateCollectionInput = z.input<typeof updateCollectionInputSchema>;

export const collectionBooksInputShape = { collectionId, bookIds: writeBookIds };
export const collectionBooksInputSchema = z.object(collectionBooksInputShape);
export type CollectionBooksInput = z.input<typeof collectionBooksInputSchema>;

/** `ANNOTATION_STYLES` in `annotation.constants.ts`. */
export const ANNOTATION_STYLES = [
  "highlight",
  "underline",
  "strikethrough",
  "squiggly",
  "invert",
] as const;
/** A passage, not a chapter: KOReader's own sidecar truncates highlights at 10,000. */
export const MAX_QUOTE_CHARS = 5000;
export const MAX_NOTE_CHARS = 10_000;

export const createAnnotationInputShape = {
  bookId: z
    .number()
    .int()
    .positive()
    .describe("The book, from search_books or get_book."),
  chapter: z
    .number()
    .int()
    .min(0)
    .describe(
      "The MCP chapter (section) index the quote is in, as list_chapters, get_chapter and get_book_text's sections number it.",
    ),
  quote: z
    .string()
    .min(1)
    .max(MAX_QUOTE_CHARS)
    .describe(
      `The exact passage to highlight, copied from get_chapter or get_book_text text, at most ${MAX_QUOTE_CHARS} characters. Whitespace, curly vs straight quotes and soft hyphens may differ; everything else must match (case-sensitive).`,
    ),
  note: z
    .string()
    .max(MAX_NOTE_CHARS)
    .optional()
    .describe(`An optional note on the highlight, at most ${MAX_NOTE_CHARS} characters.`),
  style: z
    .enum(ANNOTATION_STYLES)
    .optional()
    .describe("How the reader draws it. Default highlight."),
  occurrence: z
    .number()
    .int()
    .positive()
    .optional()
    .describe(
      "Which match to use (1-based) when the quote appears more than once in the chapter; required then.",
    ),
  fileId: z
    .number()
    .int()
    .positive()
    .optional()
    .describe(
      "An EPUB file from get_book. Default: the primary EPUB, else the sole EPUB. PDF files are refused.",
    ),
};
export const createAnnotationInputSchema = z.object(createAnnotationInputShape);
export type CreateAnnotationInput = z.input<typeof createAnnotationInputSchema>;

export const deleteAnnotationInputShape = {
  bookId: z.number().int().positive().describe("The annotation's book."),
  annotationId: z
    .number()
    .int()
    .positive()
    .describe(
      "The annotation id, from create_annotation, get_annotations or list_annotations.",
    ),
};

/** BookOrbit's ten web highlight colors (`ANNOTATION_HIGHLIGHT_COLORS` in `annotation.ts`). */
export const HIGHLIGHT_COLORS = {
  yellow: "#FACC15",
  green: "#4ADE80",
  blue: "#38BDF8",
  pink: "#F472B6",
  orange: "#FB923C",
  red: "#F87171",
  olive: "#84CC16",
  cyan: "#22D3EE",
  purple: "#C084FC",
  gray: "#9CA3AF",
} as const;
export type HighlightColorName = keyof typeof HIGHLIGHT_COLORS;
const HIGHLIGHT_COLOR_NAMES = Object.keys(HIGHLIGHT_COLORS) as [
  HighlightColorName,
  ...HighlightColorName[],
];

export const updateAnnotationStyleInputShape = {
  bookId: z.number().int().positive().describe("The annotation's book."),
  annotationId: z
    .number()
    .int()
    .positive()
    // BookOrbit's annotationId filter refuses more.
    .max(2_147_483_647)
    .describe("The annotation id, from get_annotations or list_annotations."),
  color: z
    .enum(HIGHLIGHT_COLOR_NAMES)
    .optional()
    .describe("The new color, one of BookOrbit's highlight colors. Omit to keep it."),
  style: z
    .enum(ANNOTATION_STYLES)
    .optional()
    .describe("How the reader draws it. Omit to keep it."),
};

/** The part of `UpdateAnnotationDto` this MCP sends; never `note` or `starred`. */
export interface UpdateAnnotationStyleBody {
  color?: string;
  style?: (typeof ANNOTATION_STYLES)[number];
}

/** The `CreateAnnotationDto` body for an EPUB (`cfi` + `text`) annotation. */
export interface CreateAnnotationBody {
  cfi: string;
  text: string;
  bookFileId: number;
  color: string;
  style: (typeof ANNOTATION_STYLES)[number];
  note?: string;
  chapterTitle: string;
}
