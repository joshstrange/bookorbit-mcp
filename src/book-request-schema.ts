import { z } from "zod";
import {
  PROVIDER_KEY_DESCRIPTION,
  metadataProviderKeySchema as provider,
} from "./metadata-providers.js";

/** Request DTO bounds audited against BookOrbit v3.10.0. */
const id = z.number().int().positive();
export const searchRequestInputShape = {
  query: z
    .string()
    .trim()
    .min(1)
    .max(500)
    .describe("Book title to search in external metadata providers."),
  author: z.string().trim().min(1).max(255).optional(),
  isbn: z.string().trim().min(1).max(30).optional(),
  providers: z
    .array(provider)
    .min(1)
    .max(20)
    .optional()
    .describe(`Limit the search to these provider keys. ${PROVIDER_KEY_DESCRIPTION}`),
  limit: z.number().int().min(1).max(20).default(5),
  fresh: z
    .boolean()
    .optional()
    .describe(
      "Ask every provider live instead of BookOrbit's saved metadata answers (cache=refresh); a failed provider may still fall back to the cache.",
    ),
  resultsPerProvider: z
    .number()
    .int()
    .min(1)
    .max(20)
    .optional()
    .describe(
      "Candidates each provider returns (BookOrbit default 5). limit still caps the total; raise this with a single provider to get more than 5.",
    ),
};
export const searchRequestInputSchema = z.object(searchRequestInputShape);
export type SearchRequestInput = z.input<typeof searchRequestInputSchema>;
export const requestBookInputShape = {
  providerKey: provider.describe(
    `providerKey from the selected search_requestable_books result. ${PROVIDER_KEY_DESCRIPTION}`,
  ),
  // Lookup accepts external IDs up to 512 characters, but the create and availability DTOs
  // (and the provider_id column) cap them at 255, so a longer ID could never be requested.
  providerId: z
    .string()
    .trim()
    .min(1)
    .max(255)
    .describe("Exact providerId from the selected search result; not a library book ID."),
  language: z
    .string()
    .trim()
    .min(1)
    .max(20)
    .optional()
    .describe("Requested language, e.g. en. Omitted means no language restriction."),
  note: z.string().max(2000).optional(),
  targetLibraryId: id
    .optional()
    .describe(
      "Optional destination override; omit to use BookOrbit's configured destination.",
    ),
  targetFolderId: id.optional(),
  targetBookId: id
    .optional()
    .describe(
      "Optional library bookId the arriving EPUB should join, for a book with NO ebook-kind file (for example an audiobook-only book). A book that already has any ebook file (EPUB, MOBI, AZW, FB2, PDF, DjVu or a comic) is refused with SUBMIT_TARGET_BOOK_HAS_MEDIUM.",
    ),
};
export const requestBookInputSchema = z.object(requestBookInputShape);
export type RequestBookInput = z.input<typeof requestBookInputSchema>;

export const metadataCandidateSchema = z
  .object({
    provider,
    providerId: z.string().min(1).max(255),
    title: z.string().max(500).nullish(),
    displayTitle: z.string().max(500).nullish(),
    subtitle: z.string().max(500).nullish(),
    authors: z.array(z.string().max(255)).max(50).nullish(),
    seriesName: z.string().max(500).nullish(),
    seriesIndex: z.string().max(20).nullish(),
    isbn10: z.string().max(20).nullish(),
    isbn13: z.string().max(20).nullish(),
    publishedYear: z.number().int().min(0).max(9999).nullish(),
    language: z.string().max(100).nullish(),
    coverUrl: z.string().nullish(),
    /** Present when BookOrbit's metadata cache answered; `stale` means past TTL, served on provider failure. */
    cache: z
      .object({ fetchedAt: z.string(), stale: z.boolean() })
      .passthrough()
      .nullish()
      .catch(undefined),
  })
  .refine(
    (candidate) => Boolean((candidate.displayTitle || candidate.title)?.trim()),
    "Provider record has no requestable title",
  );
export type RequestMetadataCandidate = z.infer<typeof metadataCandidateSchema>;
export const availabilitySchema = z.object({
  ownedBookId: id.nullable(),
  existingRequestId: id.nullable(),
  existingRequestStatus: z.string().nullable(),
  alreadySubscribed: z.boolean(),
});
const destination = z.object({
  libraryId: id.nullable(),
  libraryName: z.string().nullable(),
  folderId: id.nullable(),
});
export const requestDestinationsSchema = z.object({
  ebook: destination,
  audiobook: destination,
  comic: destination,
});
export const requestResultSchema = z.object({
  request: z.object({
    id,
    title: z.string(),
    authors: z.array(z.string()),
    mediaKind: z.enum(["ebook", "audiobook", "comic"]),
    status: z.string(),
    preferredFormats: z.array(z.string()),
    targetLibraryId: id.nullable(),
    targetLibraryName: z.string().nullable(),
    targetFolderId: id.nullable(),
    matchedBookId: id.nullable(),
    targetBookId: id.nullish(),
    statusReason: z.string().nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
  }),
  subscribed: z.boolean(),
});
/** Request list filters (GET /book-requests); `requesterUserId` is admin-only and never sent. */
export const BOOK_REQUEST_STATUSES = [
  "pending",
  "approved",
  "rejected",
  "cancelled",
  "searching",
  "grabbed",
  "downloading",
  "importing",
  "needs_review",
  "available",
  "failed",
] as const;
export const myBookRequestsInputShape = {
  view: z
    .enum(["needs_action", "in_progress", "finished", "closed", "hidden"])
    .optional()
    .describe(
      "needs_action: pending, approved, needs_review, failed; in_progress: searching to importing; finished: available; closed: rejected, cancelled; hidden: requests you dismissed. Omitted: every request you have not dismissed.",
    ),
  q: z.string().trim().max(200).optional().describe("Title or author fragment."),
  status: z.enum(BOOK_REQUEST_STATUSES).optional(),
  mediaKind: z.enum(["ebook", "audiobook"]).optional(),
  sortBy: z.enum(["createdAt", "title", "mediaKind", "requester", "status"]).optional(),
  sortDir: z.enum(["asc", "desc"]).optional(),
  page: z.number().int().positive().default(1),
  pageSize: z.number().int().min(1).max(100).default(25),
};
export const myBookRequestsInputSchema = z.object(myBookRequestsInputShape);
export type MyBookRequestsInput = z.input<typeof myBookRequestsInputSchema>;

/** One request. Status, reason and media values stay open strings so new ones parse. */
const nullableText = z.string().nullish();
const nullableId = id.nullish();
export const bookRequestItemSchema = z
  .object({
    id,
    title: z.string(),
    subtitle: nullableText,
    authors: z.array(z.string()),
    seriesName: nullableText,
    seriesIndex: z.union([z.number(), z.string()]).nullish(),
    isbn10: nullableText,
    isbn13: nullableText,
    publishedYear: z.number().nullish(),
    language: nullableText,
    providerKey: nullableText,
    providerId: nullableText,
    requesterUsername: nullableText,
    mediaKind: z.string(),
    status: z.string(),
    statusReason: nullableText,
    failureCode: nullableText,
    preferredFormats: z.array(z.string()).nullish(),
    note: nullableText,
    targetLibraryId: nullableId,
    targetLibraryName: nullableText,
    targetFolderId: nullableId,
    targetBookId: nullableId,
    matchedBookId: nullableId,
    decidedAt: nullableText,
    decisionNote: nullableText,
    selfServe: z.boolean().nullish(),
    dismissed: z.boolean().nullish(),
    companionRequestId: nullableId,
    subscribers: z.array(z.unknown()).nullish(),
    download: z
      .object({
        status: z.string(),
        progressPercent: z.number().nullish(),
        errorMessage: nullableText,
      })
      .passthrough()
      .nullish(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .passthrough();
export type BookRequestItem = z.infer<typeof bookRequestItemSchema>;
export const bookRequestPageSchema = z
  .object({ items: z.array(bookRequestItemSchema), total: z.number().nonnegative() })
  .passthrough();
/** Grouped-row counts per list view, for the caller's own and subscribed requests. */
export const bookRequestViewCountsSchema = z.record(z.number());

export type CreateBookRequestPayload = {
  title: string;
  mediaKind: "ebook";
  preferredFormats: string[];
  providerKey: string;
  providerId: string;
  subtitle?: string;
  authors: string[];
  seriesName?: string;
  seriesIndex?: number;
  isbn10?: string;
  isbn13?: string;
  publishedYear?: number;
  coverUrl?: string;
  language?: string;
  note?: string;
  targetLibraryId?: number;
  targetFolderId?: number;
  targetBookId?: number;
};

export function candidateTitle(candidate: RequestMetadataCandidate): string {
  return (candidate.displayTitle || candidate.title)!.trim();
}
export function requestPayload(
  candidate: RequestMetadataCandidate,
  input: RequestBookInput,
): CreateBookRequestPayload {
  const seriesIndex = candidate.seriesIndex?.trim();
  // The beta request DTO only accepts integers; preserve fractional labels via title/provider identity rather than truncating them.
  const index =
    seriesIndex && /^\d+$/.test(seriesIndex) && Number.isSafeInteger(Number(seriesIndex))
      ? Number(seriesIndex)
      : undefined;
  let coverUrl: string | undefined;
  try {
    const url = new URL(candidate.coverUrl ?? "");
    if (["http:", "https:"].includes(url.protocol) && url.href.length <= 2048)
      coverUrl = candidate.coverUrl!;
  } catch {
    /* Providers may omit or supply unusable artwork. */
  }
  return {
    title: candidateTitle(candidate),
    subtitle: candidate.subtitle ?? undefined,
    authors: candidate.authors ?? [],
    seriesName: candidate.seriesName ?? undefined,
    seriesIndex: index,
    isbn10: candidate.isbn10 ?? undefined,
    isbn13: candidate.isbn13 ?? undefined,
    publishedYear: candidate.publishedYear ?? undefined,
    coverUrl,
    providerKey: input.providerKey,
    providerId: input.providerId,
    mediaKind: "ebook",
    preferredFormats: ["epub"],
    language: input.language,
    note: input.note,
    targetLibraryId: input.targetLibraryId,
    targetFolderId: input.targetFolderId,
    targetBookId: input.targetBookId,
  };
}
