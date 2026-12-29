import { z } from "zod";
import { isHeaderSafe } from "./redact.js";

const id = z.number().int().positive();
const nullableString = z.string().nullable();
const nullableNumber = z.number().nullable();
const status = z
  .object({
    status: z.string(),
    source: z.string(),
    startedAt: nullableString,
    finishedAt: nullableString,
    updatedAt: z.string(),
  })
  .passthrough();
const membership = z
  .object({
    seriesId: id,
    seriesName: z.string(),
    seriesIndex: nullableString,
    displayOrder: z.number().optional(),
    expectedBookCount: nullableNumber.optional(),
    unit: z.string().nullish(),
    volumeIndex: z.string().nullish(),
  })
  .passthrough();
const customValue = z
  .object({
    fieldId: id,
    key: z.string(),
    label: z.string(),
    type: z.string(),
    displayOrder: z.number(),
    value: z.union([z.string(), z.number(), z.boolean(), z.null()]),
  })
  .passthrough();
const collection = z.object({ id, name: z.string() }).passthrough();
export const bookFileSchema = z
  .object({
    id,
    format: nullableString,
    role: z.string(),
    sizeBytes: nullableNumber,
    filename: nullableString.optional(),
    absolutePath: z.string().optional(),
    durationSeconds: nullableNumber.optional(),
    createdAt: z.string().optional(),
    mediaOverlay: z.unknown().optional(),
    /** Per-file content hash; changes when the file is replaced in place. */
    fileHash: nullableString.optional(),
    /** The file row's updatedAt (ISO); BookOrbit's content cache key. */
    contentVersion: nullableString.optional(),
  })
  .passthrough();
export const bookDetailFileSchema = bookFileSchema.extend({
  filename: nullableString,
  absolutePath: z.string(),
  durationSeconds: nullableNumber,
  createdAt: z.string(),
});
const metadata = {
  libraryId: id.optional(),
  libraryName: z.string().optional(),
  updatedAt: nullableString.optional(),
  seriesId: id.nullable().optional(),
  seriesName: nullableString.optional(),
  seriesIndex: nullableString.optional(),
  seriesMemberships: z.array(membership).optional(),
  readStatus: status.nullable().optional(),
  rating: nullableNumber.optional(),
  /** A half-star rating; `rating` then holds it rounded up. Null for whole stars. */
  ratingExact: nullableNumber.optional(),
  seriesUnit: nullableString.optional(),
  seriesVolumeIndex: nullableString.optional(),
  pageCount: nullableNumber.optional(),
  personalNote: nullableString.optional(),
  personalNoteUpdatedAt: nullableString.optional(),
  isbn10: nullableString.optional(),
  isbn13: nullableString.optional(),
  collections: z.array(collection).optional(),
  customMetadata: z.array(customValue).optional(),
  publishedYear: nullableNumber.optional(),
  language: nullableString.optional(),
  genres: z.array(z.string()).optional(),
};
const linkedBookSchema = z
  .object({
    bookId: id,
    libraryId: id,
    libraryName: z.string(),
    title: nullableString,
    formats: z.array(z.string()),
    mediaKind: z.string(),
    status: z.string(),
    isLead: z.boolean(),
    editionName: z.string().nullish(),
    publisher: z.string().nullish(),
    publishedYear: z.number().nullish(),
    originalPublishedYear: z.number().nullish(),
    narrators: z.array(z.string()).nullish(),
    progress: z
      .object({ percentage: z.number(), finished: z.boolean() })
      .passthrough()
      .nullish(),
    lastReadAt: z.string().nullish(),
  })
  .passthrough();
export const bookCardSchema = z
  .object({
    id,
    title: nullableString,
    authors: z.array(z.string()),
    files: z.array(bookFileSchema),
    collapsedSeries: z
      .object({
        bookCount: z.number().int().nonnegative(),
        readCount: z.number().int().nonnegative(),
        firstVolumeBookId: id.nullable().optional(),
        latestVolumeBookId: id.nullable().optional(),
        firstUnreadBookId: id.nullable().optional(),
      })
      .passthrough()
      .optional(),
    editionName: z.string().nullish(),
    linked: z
      .object({
        groupId: id,
        memberCount: z.number().int().nonnegative(),
        books: z.array(
          z
            .object({
              bookId: id,
              libraryId: id,
              formats: z.array(z.string()),
              mediaKind: z.string(),
            })
            .passthrough(),
        ),
      })
      .passthrough()
      .nullish(),
    ...metadata,
  })
  .passthrough();
/** Book detail's genre/tag ids, in the same order as `genres`/`tags` (v3.9+). */
const taxonomyRef = z.object({ id, name: z.string() }).passthrough();
export const bookDetailSchema = z
  .object({
    id,
    title: nullableString,
    authors: z.array(
      z.object({ id, name: z.string(), sortName: nullableString }).passthrough(),
    ),
    files: z.array(bookDetailFileSchema),
    ...metadata,
    libraryId: id,
    updatedAt: nullableString,
    publishedYear: nullableNumber,
    language: nullableString,
    seriesName: nullableString,
    seriesIndex: nullableString,
    subtitle: nullableString,
    publisher: nullableString,
    description: nullableString,
    genres: z.array(z.string()),
    tags: z.array(z.string()),
    genreRefs: z.array(taxonomyRef).nullish(),
    tagRefs: z.array(taxonomyRef).nullish(),
    linkedBooks: z.array(linkedBookSchema).nullish(),
    linkGroupId: id.nullish(),
    linkIsLead: z.boolean().nullish(),
    linkSelf: linkedBookSchema.nullish(),
    editionName: z.string().nullish(),
    originalPublishedYear: z.number().nullish(),
    providerIds: z.record(z.string().nullable()).nullish(),
    providerLinks: z.record(z.string()).nullish(),
  })
  .passthrough();
export const bookSearchSchema = z
  .object({
    id,
    title: nullableString,
    authors: z.array(z.string()),
    seriesName: nullableString,
    libraryId: id,
    libraryName: z.string(),
    updatedAt: nullableString,
    formats: z.array(z.string()),
  })
  .passthrough();
export const userSchema = z.object({ id }).passthrough();
/** GET /auth/me fields `get_server_info` exposes (the rest is dropped). */
export const currentUserSchema = z
  .object({
    id,
    username: z.string(),
    authenticationMethod: z.string().nullish(),
    permissions: z.array(z.string()).nullish(),
  })
  .passthrough();
/** GET /app-info; `version` is APP_VERSION and is not guaranteed to be semver. */
export const appInfoSchema = z
  .object({ version: z.string(), features: z.array(z.string()).nullish() })
  .passthrough();
/** A bearer token this client will send: visible ASCII only (see `isHeaderSafe`). */
export const bearerTokenSchema = z
  .string()
  .min(1)
  .refine(
    isHeaderSafe,
    "must be visible ASCII, with no line break, space or control character",
  );
export const nativeCredentialsSchema = z
  .object({
    accessToken: bearerTokenSchema,
    refreshToken: z.string().min(1),
    accessTokenExpiresAt: z.string().datetime(),
    refreshTokenExpiresAt: z.string().datetime(),
    sessionId: id,
    user: userSchema.optional(),
  })
  .passthrough();
/** GET /app-settings/oidc/providers/public (public): enabled SSO providers. */
export const oidcProviderSchema = z
  .object({
    slug: z.string().min(1),
    displayName: z.string().nullish(),
    enabled: z.boolean(),
    clientId: z.string().min(1),
    scopes: z.string(),
  })
  .passthrough();
/** POST /auth/oidc/{slug}/state (public). */
export const oidcStateSchema = z.object({
  state: z.string().min(1),
  authorizationEndpoint: z.string(),
});
/** POST /auth/oidc/callback with clientKind "native": a login with native credentials. */
export const oidcLoginSchema = nativeCredentialsSchema.extend({
  mode: z.literal("login"),
  user: z.object({ id, username: z.string().nullish() }).passthrough(),
});
const tocSchema: z.ZodType<unknown> = z.lazy(() =>
  z
    .object({
      label: z.string(),
      href: z.string().optional(),
      children: z.array(tocSchema).optional(),
    })
    .passthrough(),
);
export const epubInfoSchema = z
  .object({
    containerPath: z.string(),
    rootPath: z.string(),
    spine: z.array(
      z
        .object({
          idref: z.string(),
          href: z.string(),
          mediaType: z.string(),
          linear: z.boolean(),
        })
        .passthrough(),
    ),
    manifest: z.array(
      z
        .object({
          id: z.string(),
          href: z.string(),
          mediaType: z.string(),
          size: z.number().optional(),
        })
        .passthrough(),
    ),
    toc: tocSchema.nullable().optional(),
    metadata: z
      .object({ title: z.string().optional(), creator: z.string().optional() })
      .passthrough(),
    coverPath: nullableString.optional(),
  })
  .passthrough();
export const seriesSchema = z
  .object({
    id,
    name: z.string(),
    bookCount: z.number(),
    readCount: z.number(),
    authors: z.array(z.string()),
    coverBookIds: z.array(id),
    lastAddedAt: nullableString,
    readingCount: z.number().optional(),
    libraryNames: z.array(z.string()).optional(),
    expectedBookCount: nullableNumber.optional(),
    volumes: z
      .array(
        z
          .object({
            index: nullableNumber,
            bookId: id.nullable(),
            title: nullableString,
            status: z.string(),
          })
          .passthrough(),
      )
      .optional(),
    volumesTruncated: z.boolean().optional(),
    gaps: z.array(z.number()).optional(),
    gapCount: z.number().optional(),
    nextBookId: id.nullable().optional(),
    nextIndex: nullableString.optional(),
    nextTitle: nullableString.optional(),
    nextUnit: z.string().nullish(),
    nextVolumeIndex: z.string().nullish(),
    unitCounts: z
      .object({ volume: z.number(), chapter: z.number(), issue: z.number() })
      .passthrough()
      .nullish(),
    chapterReadCount: z.number().nullish(),
    chapterGapPositions: z
      .array(z.object({ index: z.number(), volumeIndex: nullableString }).passthrough())
      .nullish(),
    chapterGapPositionCount: z.number().nullish(),
    workCount: z.number().nullish(),
    ownedVolumeCount: z.number().nullish(),
    readVolumeCount: z.number().nullish(),
    readingVolumeCount: z.number().nullish(),
  })
  .passthrough();
export const authorSchema = z
  .object({
    id,
    name: z.string(),
    sortName: nullableString,
    description: nullableString.optional(),
    bookCount: z.number(),
    lastAddedAt: nullableString,
    workCount: z.number().nullish(),
    gender: z.string().nullish(),
  })
  .passthrough();
export function pagedSchema(item: z.ZodTypeAny) {
  return z
    .object({
      items: z.array(item),
      total: z.number().nonnegative(),
      bookTotal: z.number().int().nonnegative().optional(),
      page: z.number().int().nonnegative(),
      size: z.number().int().positive(),
    })
    .passthrough();
}
export const shelfSchema = z
  .object({ books: z.array(bookCardSchema), total: z.number().nonnegative().nullable() })
  .passthrough();
export const annotationSchema = z
  .object({
    id,
    bookId: id,
    cfi: nullableString,
    jumpFileId: id.nullable(),
    pageno: nullableNumber,
    text: z.string(),
    color: nullableString,
    style: nullableString,
    note: nullableString,
    chapterTitle: nullableString,
    chapterIndex: nullableNumber,
    origin: nullableString,
    positionStatus: nullableString,
    highlightedAt: z.string(),
    createdAt: z.string(),
    updatedAt: nullableString.optional(),
    pdf: z.unknown().optional(),
    page: z.object({ page: z.number().int().nonnegative() }).passthrough().nullish(),
    starredAt: z.string().nullish(),
  })
  .passthrough();
const hubAnnotation = annotationSchema.extend({
  bookTitle: nullableString,
  author: nullableString,
  deletedAt: nullableString,
  jumpFileFormat: nullableString,
});
const breakdown = z.array(
  z.object({ origin: z.string(), count: z.number() }).passthrough(),
);
const hubStats = z
  .object({ books: z.number(), withNotes: z.number(), originBreakdown: breakdown })
  .passthrough();
const bookStats = z
  .object({
    totalHighlights: z.number(),
    colorBreakdown: z.array(
      z.object({ color: z.string(), count: z.number() }).passthrough(),
    ),
    originBreakdown: breakdown,
    chaptersWithHighlights: z.number(),
    highlightsWithNotes: z.number(),
    highlightsNeedingReview: z.number(),
    chapters: z.array(z.string()),
    chapterBreakdown: z.array(z.record(z.unknown())),
    activity: z.array(z.record(z.unknown())),
  })
  .passthrough();
export function annotationPageSchema(hub: boolean) {
  return z
    .object({
      items: z.array(hub ? hubAnnotation : annotationSchema),
      total: z.number().nonnegative(),
      bookTotal: z.number().int().nonnegative().optional(),
      page: id,
      pageSize: id,
      stats: hub ? hubStats : bookStats,
    })
    .passthrough();
}
export const annotatedBookSchema = z
  .object({
    bookId: id,
    bookTitle: nullableString,
    author: nullableString,
    count: z.number(),
  })
  .passthrough();
export const customFieldSchema = z
  .object({
    id,
    label: z.string(),
    type: z.enum(["text", "url", "number", "date", "boolean"]),
    displayOrder: z.number(),
    archivedAt: nullableString,
    enabledLibraryIds: z.array(id),
  })
  .passthrough();
export const bookmarkSchema = z
  .object({
    id,
    bookId: id,
    cfi: nullableString,
    title: z.string(),
    positionSeconds: nullableNumber,
    createdAt: z.string(),
  })
  .passthrough();
export const attemptsPageSchema = z
  .object({
    items: z.array(
      z
        .object({
          id,
          bookId: id,
          startedOn: nullableString,
          endedOn: nullableString,
          outcome: nullableString,
          origin: z.string(),
          externalProvider: nullableString,
          externalId: nullableString,
          rating: z.number().nullish(),
          ratingExact: z.number().nullish(),
          totalSessions: z.number(),
          totalSeconds: z.number(),
          createdAt: z.string(),
          updatedAt: z.string(),
        })
        .passthrough(),
    ),
    total: z.number(),
    page: id,
    pageSize: id,
  })
  .passthrough();
export const sessionsPageSchema = z
  .object({
    items: z.array(
      z
        .object({
          sessionType: z.string().nullish(),
          device: z
            .object({
              deviceId: z.string(),
              model: z.string().nullish(),
              name: z.string().nullish(),
            })
            .passthrough()
            .nullish(),
        })
        .passthrough(),
    ),
    total: z.number(),
    page: id,
    pageSize: id,
    stats: z
      .object({
        totalSessions: z.number(),
        totalSeconds: z.number(),
        avgDurationSeconds: z.number(),
        firstSessionAt: nullableString,
        lastSessionAt: nullableString,
        paceProgressDelta: z.number(),
        paceDurationSeconds: z.number(),
      })
      .passthrough(),
  })
  .passthrough();
const searchSection = (item: z.ZodTypeAny) =>
  z
    .object({
      items: z.array(
        z
          .object({
            item,
            matchedField: z.enum(["title", "author", "series", "narrator", "name"]),
            matchedText: nullableString,
          })
          .passthrough(),
      ),
      total: z.number(),
    })
    .passthrough();
export const globalSearchSchema = z
  .object({
    query: z.string(),
    books: searchSection(bookCardSchema),
    authors: searchSection(authorSchema),
    series: searchSection(seriesSchema),
  })
  .passthrough();
export const nextBookSchema = z
  .object({
    next: z
      .object({
        bookId: id,
        fileId: id,
        format: z.string(),
        title: nullableString,
        seriesIndex: nullableString,
        seriesUnit: z.string().nullish(),
        seriesVolumeIndex: z.string().nullish(),
      })
      .passthrough()
      .nullable(),
  })
  .passthrough();

export const progressSchema = z
  .object({
    fileId: id,
    cfi: nullableString,
    pageNumber: nullableNumber,
    percentage: nullableNumber,
    koreaderProgress: nullableString,
    updatedAt: nullableString,
  })
  .passthrough();
export const currentlyReadingSchema = z
  .object({
    books: z.array(
      z
        .object({
          bookId: id,
          title: nullableString,
          authors: z.array(z.string()),
          progress: nullableNumber,
          hasCover: z.boolean(),
          fileId: id.nullable(),
          fileFormat: nullableString,
          readFileId: id.nullable(),
          readFileFormat: nullableString,
          readAlongFileId: id.nullable(),
          hasAudio: z.boolean(),
        })
        .passthrough(),
    ),
  })
  .passthrough();

/** POST /dashboard/widgets/batch: per-widget data is validated by the caller. */
export const widgetBatchSchema = z
  .object({
    items: z.array(
      z
        .object({ type: z.string(), data: z.unknown(), failed: z.boolean() })
        .passthrough(),
    ),
  })
  .passthrough();

export const relatedBookSchema = z
  .object({
    id,
    title: nullableString,
    authors: z.array(z.string()),
    seriesIndex: nullableString.optional(),
    updatedAt: nullableString.optional(),
    hasCover: z.boolean().optional(),
    isAudiobook: z.boolean().optional(),
    isComic: z.boolean().optional(),
    readStatus: status.nullable().optional(),
  })
  .passthrough();
export const librarySchema = z
  .object({ id, name: z.string(), displayOrder: z.number() })
  .passthrough();
export const namedShelfSchema = z.object({ id, name: z.string() }).passthrough();

/** A collection as the write routes return it (`packages/types/src/collection.ts`). */
export const collectionSchema = z
  .object({
    id,
    name: z.string(),
    bookCount: z.number(),
    icon: z.string().nullable().optional(),
    description: z.string().nullable().optional(),
    isPublic: z.boolean().optional(),
    isOwner: z.boolean().optional(),
    coverAspectRatio: z.string().optional(),
    syncToKobo: z.boolean().optional(),
    displayOrder: z.number().optional(),
    createdAt: z.string().optional(),
    updatedAt: z.string().optional(),
  })
  .passthrough();
export type Collection = z.infer<typeof collectionSchema>;

/** GET /reading-history (v3.6+); `outcome` and `sources` stay open strings. */
const readingHistoryItemSchema = z
  .object({
    id,
    bookId: id.nullable(),
    title: nullableString,
    authors: z.array(z.string()),
    seriesName: nullableString.optional(),
    seriesIndex: nullableString.optional(),
    format: nullableString.optional(),
    pageCount: nullableNumber.optional(),
    startedOn: nullableString,
    endedOn: nullableString,
    outcome: z.string(),
    readNumber: nullableNumber.optional(),
    completedReads: z.number().optional(),
    progressPercent: nullableNumber.optional(),
    sessions: z.number(),
    seconds: z.number(),
    sources: z.array(z.string()).optional(),
    rating: nullableNumber.optional(),
    ratingExact: nullableNumber.optional(),
    highlightCount: z.number().optional(),
    journalCount: z.number().optional(),
    removedAt: nullableString.optional(),
  })
  .passthrough();
export const readingHistoryPageSchema = z
  .object({
    items: z.array(readingHistoryItemSchema),
    offset: z.number().int().nonnegative(),
    limit: z.number().int().positive(),
    total: z.number().nonnegative(),
    months: z.array(z.object({ month: z.string() }).passthrough()).nullish(),
  })
  .passthrough();
export type ReadingHistoryItem = z.infer<typeof readingHistoryItemSchema>;
export const readingHistorySummarySchema = z
  .object({
    year: nullableNumber,
    quarter: nullableNumber,
    reads: z.number(),
    books: z.number(),
    rereads: z.number(),
    outcomes: z.record(z.number()),
  })
  .passthrough();
export const readingHistoryMarksSchema = z
  .object({
    highlights: z.array(z.object({ id, text: z.string() }).passthrough()),
    highlightCount: z.number(),
    journal: z.array(z.object({ id, body: z.string() }).passthrough()),
    journalCount: z.number(),
  })
  .passthrough();

/** GET /reading-timeline/days (v3.14+); milestone kinds, media and devices stay open strings. */
const timelineMilestoneSchema = z
  .object({
    attemptId: id,
    kind: z.string(),
    bookId: id.nullable(),
    title: nullableString,
    startedOn: nullableString,
    endedOn: nullableString,
    days: nullableNumber,
    rating: nullableNumber,
    earlierReads: z.number(),
  })
  .passthrough();
const timelineHighlightSchema = z
  .object({ id, text: z.string(), note: nullableString, createdAt: z.string() })
  .passthrough();
const timelineSittingSchema = z
  .object({
    bookId: id,
    medium: z.string(),
    startedAt: z.string(),
    endedAt: z.string(),
    crossesMidnight: z.boolean(),
    seconds: z.number(),
    progressFrom: nullableNumber,
    progressTo: nullableNumber,
    devices: z.array(z.string()),
    formats: z.array(z.string()),
    sessions: z.array(z.unknown()),
    milestones: z.array(timelineMilestoneSchema),
    highlightCount: z.number(),
    highlights: z.array(timelineHighlightSchema),
    titleDay: z
      .object({
        seconds: z.number(),
        listeningSeconds: z.number(),
        sittings: z.number(),
        progressFrom: nullableNumber,
        progressTo: nullableNumber,
      })
      .passthrough()
      .nullable(),
  })
  .passthrough();
const timelineDaySchema = z
  .object({
    day: z.string(),
    seconds: z.number(),
    readingSeconds: z.number(),
    listeningSeconds: z.number(),
    removedSeconds: z.number(),
    sittings: z.array(timelineSittingSchema),
    more: z
      .object({
        sittings: z.number(),
        seconds: z.number(),
        ended: z.number(),
        bookIds: z.array(id),
      })
      .passthrough()
      .nullable(),
    brief: z
      .object({
        books: z.number(),
        seconds: z.number(),
        sittings: z.array(timelineSittingSchema),
      })
      .passthrough()
      .nullable(),
    milestones: z.array(timelineMilestoneSchema),
    achievements: z.array(
      z
        .object({ name: z.string(), description: z.string(), awardedAt: z.string() })
        .passthrough(),
    ),
    highlights: z.array(
      z
        .object({
          bookId: id,
          highlightCount: z.number(),
          highlights: z.array(timelineHighlightSchema),
        })
        .passthrough(),
    ),
    journal: z.array(
      z.object({ id, bookId: id, body: z.string(), createdAt: z.string() }).passthrough(),
    ),
  })
  .passthrough();
const timelineBookSchema = z
  .object({
    id,
    title: nullableString,
    authors: z.array(z.string()),
    libraryId: id,
    libraryName: z.string(),
    pageCount: nullableNumber,
  })
  .passthrough();
export const readingTimelinePageSchema = z
  .object({
    timezone: z.string(),
    days: z.array(timelineDaySchema),
    books: z.array(timelineBookSchema),
    nextCursor: nullableString,
  })
  .passthrough();
export const readingTimelineDayResponseSchema = z
  .object({
    timezone: z.string(),
    day: timelineDaySchema.nullable(),
    books: z.array(timelineBookSchema),
  })
  .passthrough();
export type ReadingTimelineDay = z.infer<typeof timelineDaySchema>;
export type ReadingTimelineBook = z.infer<typeof timelineBookSchema>;

/** GET /genres | /tags (v3.9+): one entry of the index; `totals` passes through. */
export const taxonomySummarySchema = z
  .object({
    id,
    name: z.string(),
    bookCount: z.number(),
    readCount: z.number(),
    readingCount: z.number(),
    libraryCount: z.number(),
    lastAddedAt: nullableString,
  })
  .passthrough();
export type TaxonomySummary = z.infer<typeof taxonomySummarySchema>;
const taxonomyName = z
  .object({ id, name: z.string(), bookCount: z.number() })
  .passthrough();
export const taxonomyDetailSchema = z
  .object({
    id,
    kind: z.string(),
    name: z.string(),
    bookCount: z.number(),
    libraries: z.array(taxonomyName),
  })
  .passthrough();
export const taxonomySimilarSchema = z
  .object({ items: z.array(taxonomyName) })
  .passthrough();

/** POST /libraries/{id}/books/facets (v3.5+): counts are books, never collapsed cards. */
export const libraryFacetsSchema = z
  .object({
    total: z.number().nonnegative(),
    libraryTotal: z.number().nonnegative(),
    formats: z.array(z.object({ format: z.string(), count: z.number() }).passthrough()),
  })
  .passthrough();

/** GET /reading-progress (v3.6+): one entry per file; every percentage is 0-100. */
const readingProgressEntrySchema = z
  .object({
    fileId: id,
    percentage: z.number(),
    updatedAt: nullableString,
    text: z
      .object({ cfi: nullableString, page: nullableNumber, updatedAt: nullableString })
      .passthrough(),
    narration: z
      .object({
        seconds: nullableNumber,
        fragment: nullableString,
        sectionIndex: nullableNumber,
        percentage: nullableNumber,
        updatedAt: nullableString,
      })
      .passthrough(),
    kobo: z
      .object({
        source: nullableString,
        type: nullableString,
        value: nullableString,
        contentPercent: nullableNumber,
      })
      .passthrough(),
    koreader: nullableString,
  })
  .passthrough();
export type ReadingProgressEntry = z.infer<typeof readingProgressEntrySchema>;
export const readingProgressListSchema = z
  .object({ items: z.array(readingProgressEntrySchema) })
  .passthrough();

/** GET /uploads/capabilities (`UploadCapabilitiesResponse`), the fields used here. */
export const uploadCapabilitiesSchema = z.object({
  maxFileSizeBytes: z.number().positive(),
  canUploadToLibrary: z.boolean(),
  libraries: z.array(
    z.object({
      id: z.number(),
      name: z.string(),
      allowedFormats: z.array(z.string()),
      folders: z.array(z.object({ id: z.number(), name: z.string() })),
    }),
  ),
});

/** POST /libraries/{id}/upload (`UploadResult`). */
export const uploadResultSchema = z.object({
  bookId: z.number().int().positive(),
  filename: z.string(),
  format: z.string(),
  sizeBytes: z.number(),
});
