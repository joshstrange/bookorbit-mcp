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
    statusReason: z.string().nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
  }),
  subscribed: z.boolean(),
});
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
  };
}
