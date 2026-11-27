import { z } from "zod";
import { isDateKey } from "./query-schema.js";

/**
 * Write tool inputs, audited against BookOrbit v3.10.0 DTOs. Every bulk write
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
    .int()
    .min(1)
    .max(5)
    .nullable()
    .describe("Whole stars 1-5, or null to clear the rating. Required."),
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
