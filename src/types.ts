/** Shared types for the BookOrbit MCP server. */

/** A book as returned by GET /books/search. */
export interface BookSearchResult {
  id: number;
  title: string | null;
  seriesName: string | null;
  authors: string[];
  libraryId: number;
  libraryName: string;
  updatedAt: string | null;
  formats: string[];
}

/** One file attached to a book (from GET /books/{id}). */
export interface BookFile {
  id: number;
  createdAt?: string;
  mediaOverlay?: unknown;
  format: string | null;
  role: string | null;
  sizeBytes: number | null;
  filename: string | null;
  absolutePath: string | null;
  durationSeconds: number | null;
  /** Content hash of the file, when BookOrbit has one. */
  fileHash?: string | null;
  /** When the file's content last changed (the file row's updatedAt). */
  contentVersion?: string | null;
}

/** Full book detail (GET /books/{id}) — only the fields we use are typed. */
export interface BookDetail {
  id: number;
  libraryId: number;
  libraryName?: string;
  updatedAt: string | null;
  addedAt?: string;
  seriesId?: number | null;
  seriesMemberships?: SeriesMembership[];
  readStatus?: ReadStatus | null;
  rating?: number | null;
  ratingExact?: number | null;
  personalNote?: string | null;
  personalNoteUpdatedAt?: string | null;
  pageCount?: number | null;
  isbn10?: string | null;
  isbn13?: string | null;
  collections?: Array<{ id: number; name: string }>;
  customMetadata?: CustomMetadataValue[];
  title: string | null;
  subtitle: string | null;
  authors: Array<{ id: number; name: string; sortName: string | null }>;
  seriesName: string | null;
  seriesIndex: string | null;
  language: string | null;
  publisher: string | null;
  publishedYear: number | null;
  description: string | null;
  genres: string[];
  tags: string[];
  /** Genre/tag ids in `genres`/`tags` order (v3.9+); cards carry names only. */
  genreRefs?: Array<{ id: number; name: string }> | null;
  tagRefs?: Array<{ id: number; name: string }> | null;
  files: BookFile[];
  /** Other visible members of this book's linked-edition group; [] when not linked. */
  linkedBooks?: LinkedBookSummary[] | null;
  linkGroupId?: number | null;
  linkIsLead?: boolean | null;
  /** This book drawn like a group member; null when not linked. */
  linkSelf?: LinkedBookSummary | null;
  editionName?: string | null;
  originalPublishedYear?: number | null;
  /** Built-in and external provider IDs, keyed by provider key. */
  providerIds?: Record<string, string | null> | null;
  /** Record URLs for external providers' IDs only. */
  providerLinks?: Record<string, string> | null;
}

/** One edition in a linked group (BookOrbit `LinkedBookSummary`). */
export interface LinkedBookSummary {
  bookId: number;
  libraryId: number;
  libraryName: string;
  title: string | null;
  formats: string[];
  mediaKind: string;
  status: string;
  isLead: boolean;
  editionName?: string | null;
  publisher?: string | null;
  publishedYear?: number | null;
  originalPublishedYear?: number | null;
  narrators?: string[] | null;
  progress?: { percentage: number; finished: boolean } | null;
  lastReadAt?: string | null;
}

/** A spine item from GET /epub/{bookId}/info. */
export interface SpineItem {
  idref: string;
  href: string;
  mediaType: string;
  linear: boolean;
}

/** A nested TOC node from GET /epub/{bookId}/info. */
export interface TocNode {
  label: string;
  href?: string;
  children?: TocNode[];
}

/** The EPUB structure returned by GET /epub/{bookId}/info. */
export interface EpubInfo {
  containerPath: string;
  rootPath: string;
  spine: SpineItem[];
  manifest: Array<{ id: string; href: string; mediaType: string; size?: number }>;
  optionalFiles?: unknown;
  toc?: TocNode | null;
  metadata: {
    title?: string;
    creator?: string;
    language?: string;
    publisher?: string;
    description?: string;
    [k: string]: unknown;
  };
  coverPath?: string | null;
}

/**
 * One of the user's annotations (a highlight and/or note) on a book, from
 * GET /books/{bookId}/annotations. Only the fields we surface are documented;
 * `note` is null for a plain highlight.
 */
export interface Annotation {
  id: number;
  highlightedAt: string;
  updatedAt?: string | null;
  jumpFileFormat?: string | null;
  pdf?: unknown;
  /** A note on a whole comic or DjVu page (zero-based); such a note has no text. */
  page?: { page: number } | null;
  bookId: number;
  cfi: string | null;
  jumpFileId: number | null;
  pageno: number | null;
  /** The highlighted passage. */
  text: string;
  color: string | null;
  /** e.g. "highlight". */
  style: string | null;
  /** The user's own comment; null for a plain highlight. */
  note: string | null;
  /** BookOrbit's own chapter name — NOT a list_chapters label. */
  chapterTitle: string | null;
  /** BookOrbit's own chapter index — NOT a get_chapter index. */
  chapterIndex: number | null;
  /** Where the annotation came from, e.g. "koreader". */
  origin: string | null;
  positionStatus: string | null;
  createdAt: string;
  /** When the reader starred it; null when not starred. */
  starredAt?: string | null;
}

/** An annotation as returned by the cross-library hub (GET /annotations). */
export interface HubAnnotation extends Annotation {
  bookTitle: string | null;
  author: string | null;
  deletedAt: string | null;
}

/** One row of GET /annotations/books — a book with annotations, and its count. */
export interface AnnotatedBookSummary {
  bookId: number;
  bookTitle: string | null;
  author: string | null;
  count: number;
}

/** A page of the cross-library annotation hub (GET /annotations). */
export interface AnnotationHubPage {
  items: HubAnnotation[];
  total: number;
  page: number;
  pageSize: number;
  stats: {
    books: number;
    withNotes: number;
    originBreakdown: Array<{ origin: string; count: number }>;
  };
}

// --- Discovery, browse, and reading state (live passthroughs, not cached) -----

/**
 * A generic paginated page as returned by the browse endpoints that use
 * page/size query params (GET /series, /authors, /{...}/books).
 */
export interface Paged<T> {
  bookTotal?: number;
  items: T[];
  total: number;
  page: number;
  size: number;
  [key: string]: unknown;
}

/**
 * A lighter related-book item from GET /books/{id}/recommendations,
 * /books/{id}/series-books, and /books/{id}/author-books.
 */
export interface RelatedBook {
  id: number;
  title: string | null;
  authors: string[];
  seriesIndex?: string | null;
  hasCover?: boolean;
  isAudiobook?: boolean;
  isComic?: boolean;
  updatedAt?: string | null;
}

/**
 * A rich book item shared by the browse-by-{series,author,collection,scope}
 * "/books" endpoints. Only the fields we surface are typed.
 */
export interface BookListItem {
  collapsedSeries?: {
    bookCount: number;
    readCount: number;
    firstVolumeBookId?: number | null;
    latestVolumeBookId?: number | null;
    firstUnreadBookId?: number | null;
  };
  id: number;
  libraryId?: number;
  libraryName?: string;
  updatedAt?: string | null;
  readStatus?: ReadStatus | null;
  rating?: number | null;
  readingProgress?: number | null;
  pageCount?: number | null;
  seriesMemberships?: SeriesMembership[];
  collections?: Array<{ id: number; name: string }>;
  customMetadata?: CustomMetadataValue[];
  status?: string | null;
  title: string | null;
  seriesId?: number | null;
  seriesName?: string | null;
  seriesIndex?: string | null;
  /** volume, chapter or issue; null when unclassified. */
  seriesUnit?: string | null;
  /** The volume (run) a chapter or issue belongs to. */
  seriesVolumeIndex?: string | null;
  authors: string[];
  files?: Array<{
    id: number;
    format: string | null;
    role: string | null;
    sizeBytes: number | null;
  }>;
  publishedYear?: number | null;
  language?: string | null;
  genres?: string[];
  editionName?: string | null;
  /** Other present members of the card's linked-edition group, when there are any. */
  linked?: {
    groupId: number;
    memberCount: number;
    books: Array<{
      bookId: number;
      libraryId: number;
      formats: string[];
      mediaKind: string;
    }>;
  } | null;
}

/** One series from GET /series. */
export interface SeriesSummary {
  id: number;
  readingCount?: number;
  libraryNames?: string[];
  expectedBookCount?: number | null;
  volumes?: Array<{
    index: number | null;
    bookId: number | null;
    title: string | null;
    status: string;
  }>;
  volumesTruncated?: boolean;
  gaps?: number[];
  gapCount?: number;
  nextBookId?: number | null;
  nextIndex?: string | null;
  nextTitle?: string | null;
  nextUnit?: string | null;
  nextVolumeIndex?: string | null;
  unitCounts?: { volume: number; chapter: number; issue: number } | null;
  chapterReadCount?: number | null;
  /**
   * Missing chapters or issues with their run. `gaps` covers volumes, or repeats
   * these in a series that has only chapters or issues.
   */
  chapterGapPositions?: Array<{ index: number; volumeIndex: string | null }> | null;
  chapterGapPositionCount?: number | null;
  name: string;
  bookCount: number;
  readCount: number;
  authors: string[];
  coverBookIds: number[];
  lastAddedAt: string | null;
  workCount?: number | null;
  ownedVolumeCount?: number | null;
  readVolumeCount?: number | null;
  readingVolumeCount?: number | null;
}

/** One author from GET /authors and GET /authors/{id} (description is a bio). */
export interface AuthorSummary {
  id: number;
  name: string;
  sortName: string | null;
  description?: string | null;
  bookCount: number;
  lastAddedAt: string | null;
  /** Books counted once per work (linked editions count as one). */
  workCount?: number | null;
  /** Detail only: female, male or non_binary; null when unknown. */
  gender?: string | null;
}

/**
 * A user collection (GET /collections) or smart scope (GET /smart-scopes).
 * Shape is loosely typed — the endpoints are live but empty on the dev instance.
 */
export interface NamedShelf {
  id: number;
  name: string;
  [k: string]: unknown;
}

/** One row of GET /books/{id}/progress (kobo-specific fields dropped). */
export interface ReadingProgress {
  fileId: number;
  cfi: string | null;
  pageNumber: number | null;
  percentage: number | null;
  koreaderProgress: string | null;
  updatedAt: string | null;
}

/** The currently-reading widget, from POST /dashboard/widgets/batch. */
export interface CurrentlyReading {
  books: Array<{
    bookId: number;
    title: string | null;
    authors: string[];
    progress: number | null;
    fileFormat: string | null;
    hasCover: boolean;
    fileId: number | null;
    readFileId: number | null;
    readFileFormat: string | null;
    readAlongFileId: number | null;
    hasAudio: boolean;
  }>;
}

/** GET /books/{bookId}/sessions — reading-session history plus aggregate stats. */
export interface ReadingSessionsPage {
  items: Array<Record<string, unknown>>;
  total: number;
  page: number;
  pageSize: number;
  stats: {
    totalSessions: number;
    totalSeconds: number;
    avgDurationSeconds: number;
    firstSessionAt: string | null;
    lastSessionAt: string | null;
    paceProgressDelta: number;
    paceDurationSeconds: number;
    [k: string]: unknown;
  };
}

/** GET /statistics/library-overview — library-wide totals. */
export interface LibraryOverview {
  /** The libraries counted. */
  libraryIds: number[];
  books: number;
  addedThisYear: number;
  storageBytes: number;
  authors: number;
  series: number;
  publishers: number;
  /** Median metadata score, 0-100; null when no book has one. */
  medianScore: number | null;
  /** Books with a metadata score under 50. */
  lowScoreCount: number;
}

/** GET /user-statistics/summary — the user's personal reading totals. */
export interface UserStatisticsSummary {
  trackedBooks: number;
  startedBooks: number;
  inProgressBooks: number;
  completedBooks: number;
  meanProgressPercent: number;
}

/**
 * Metadata typeahead facets (GET /metadata/{facet}?q=). The value doubles as the
 * URL path segment. Empty/whitespace `q` returns `[]` (no "list everything" mode);
 * `genres`/`tags` items also carry an `id`, the rest are `{ name }` only.
 */
export const METADATA_FACET_KINDS = [
  "authors",
  "series",
  "genres",
  "tags",
  "publishers",
  "languages",
  "narrators",
  "story-arcs",
  "collections",
] as const;
export type MetadataFacetKind = (typeof METADATA_FACET_KINDS)[number];

/**
 * Library-wide statistics (GET /statistics/{kind}). The value doubles as the URL
 * path segment. `library-overview` is excluded — it has its own `get_library_stats`
 * tool. `genre-distribution` and `metadata-score-distribution` predate the v3.13 cards.
 */
export const LIBRARY_STAT_KINDS = [
  "library-health",
  "library-formats",
  "library-storage",
  "library-genres",
  "library-series",
  "library-published",
  "library-length",
  "library-languages",
  "library-narrators",
  "library-read",
  "library-authors",
  "library-publishers",
  "library-growth",
  "genre-distribution",
  "metadata-score-distribution",
] as const;
export type LibraryStatKind = (typeof LIBRARY_STAT_KINDS)[number];

/**
 * Personal reading statistics (GET /user-statistics/…). `statistics.ts` maps each
 * to its route and inputs. `summary` is excluded — it has its own
 * `get_reading_stats` tool.
 */
export const USER_STAT_KINDS = [
  "reading-year",
  "reading-calendar",
  "reading-day",
  "reading-rhythm",
  "nightstand",
  "finished-books",
  "genre-hours",
  "where-you-stop",
  "stopped-books",
  "session-length",
  "session-timeline",
] as const;
export type UserStatKind = (typeof USER_STAT_KINDS)[number];
/** How far into a book the reader got, for `stopped-books`. */
export const STOP_STAGES = ["before-25", "25-to-50", "50-to-75", "after-75"] as const;
export const STOP_MEDIA = ["all", "reading", "listening"] as const;

/**
 * Dashboard "headline card" widgets. The value doubles as the BookOrbit widget
 * type. `currently-reading` is excluded — it has its own `list_currently_reading`
 * tool. `highlights` was dropped: POST /dashboard/widgets/batch does not offer it
 * and its GET requires App Attest (use `list_annotations`). These are the compact,
 * pre-computed siblings of the richer `get_reading_statistic` charts.
 */
export const DASHBOARD_WIDGET_KINDS = [
  "reading-streak",
  "reading-goal",
  "monthly-challenge",
  "reading-rhythm",
  "reading-dna",
  "diversity-score",
  "year-projection",
  "library-overview",
  "highlight-of-the-day",
  "long-wait",
  "neglected-gems",
] as const;
/**
 * Widgets whose own GET /dashboard/widgets/{kind} has no App Attest guard in
 * BookOrbit v3.13. The rest are only reachable through the widget batch.
 */
export const UNGUARDED_WIDGET_KINDS = [
  "library-overview",
  "neglected-gems",
  "reading-dna",
  "long-wait",
  "diversity-score",
] as const;
export type DashboardWidgetKind = (typeof DASHBOARD_WIDGET_KINDS)[number];
/** A widget type accepted by POST /dashboard/widgets/batch. */
export type BatchWidgetKind = DashboardWidgetKind | "currently-reading";

/**
 * Curated dashboard book shelves (GET /dashboard/scrollers/{type}). The value
 * doubles as the URL path segment. `smart-scope` additionally requires a
 * `smartScopeId`; the rest take no required params.
 */
export const BOOK_SHELF_TYPES = [
  "recently-added",
  "continue-reading",
  "continue-listening",
  "want-to-read",
  "up-next-in-series",
  "random",
  "smart-scope",
] as const;
export type BookShelfType = (typeof BOOK_SHELF_TYPES)[number];

/** GET /libraries — the per-library config blob (only a few fields are surfaced). */
export interface Library {
  id: number;
  name: string;
  displayOrder: number;
  [k: string]: unknown;
}

/** GET /libraries/{id}/stats. */
export interface LibraryStats {
  totalBooks: number;
  totalSizeBytes: number;
  formatCounts: Record<string, number>;
}

/**
 * A resolved reading section — the human-meaningful unit the tools expose as a
 * "chapter". Text lives in `spineHref`, optionally sliced to the anchor range
 * [startAnchor, endAnchor).
 */
export interface Section {
  index: number;
  label: string;
  spineHref: string;
  /** Element id where this section starts; null = start of the spine file. */
  startAnchor: string | null;
  /** Element id where this section ends (exclusive); null = end of the file. */
  endAnchor: string | null;
}

/** A section enriched with extracted-text size metadata (cached). */
export interface SectionWithSize extends Section {
  charCount: number;
  wordCount: number;
  /** PDF only: the 1-based pages this section covers. */
  pageStart?: number;
  pageEnd?: number;
}

/** The file formats the text tools can read. */
export type TextFormat = "epub" | "pdf";

/** Parsed + measured book, as persisted in the cache. */
export interface ParsedBook {
  bookId: number;
  fileId: number;
  format: TextFormat;
  title: string;
  author: string;
  sections: SectionWithSize[];
  totalChars: number;
  /** PDF only: page count and the 1-based pages with no extractable text. */
  pageCount?: number;
  emptyPages?: number[];
}

/** Read-only metadata shapes carried by current BookOrbit responses. */
export interface ReadStatus {
  status: string;
  source: string;
  startedAt: string | null;
  finishedAt: string | null;
  updatedAt: string;
}
export interface SeriesMembership {
  seriesId: number;
  seriesName: string;
  seriesIndex: string | null;
  unit?: string | null;
  volumeIndex?: string | null;
  [key: string]: unknown;
}
export interface CustomMetadataValue {
  fieldId: number;
  key: string;
  label: string;
  type: string;
  displayOrder: number;
  value: string | number | boolean | null;
}
export interface BookAnnotationsPage {
  items: Annotation[];
  total: number;
  page: number;
  pageSize: number;
  stats: Record<string, unknown>;
}
export interface BookShelf {
  books: BookListItem[];
  total: number | null;
}
export interface GlobalSearchHit<T> {
  item: T;
  matchedField: "title" | "author" | "series" | "narrator" | "name";
  matchedText: string | null;
}
export interface GlobalSearchResponse {
  query: string;
  books: { items: GlobalSearchHit<BookListItem>[]; total: number };
  authors: { items: GlobalSearchHit<AuthorSummary>[]; total: number };
  series: { items: GlobalSearchHit<SeriesSummary>[]; total: number };
}
export interface CustomMetadataField {
  id: number;
  label: string;
  type: "text" | "url" | "number" | "date" | "boolean";
  displayOrder: number;
  archivedAt: string | null;
  enabledLibraryIds: number[];
}
export interface Bookmark {
  id: number;
  bookId: number;
  cfi: string | null;
  title: string;
  positionSeconds: number | null;
  createdAt: string;
}
export interface ReadingAttemptsPage {
  items: Array<{
    id: number;
    bookId: number;
    startedOn: string | null;
    endedOn: string | null;
    outcome: string | null;
    origin: string;
    externalProvider: string | null;
    externalId: string | null;
    /** This read's own stars; null when unrated. */
    rating?: number | null;
    ratingExact?: number | null;
    totalSessions: number;
    totalSeconds: number;
    createdAt: string;
    updatedAt: string;
  }>;
  total: number;
  page: number;
  pageSize: number;
}

/** Where a reading session was recorded (`READING_SESSION_SOURCES` plus `unknown`). */
export const READING_TIMELINE_DEVICES = [
  "web",
  "ios",
  "watchos",
  "android",
  "koreader",
  "manual",
  "kobo",
  "unknown",
] as const;
export type ReadingTimelineDevice = (typeof READING_TIMELINE_DEVICES)[number];
