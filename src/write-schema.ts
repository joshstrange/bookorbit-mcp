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
