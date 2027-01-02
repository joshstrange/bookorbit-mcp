import { createHash } from "node:crypto";
import { openAsBlob } from "node:fs";
import { SessionStore, type StoredSession } from "./session-store.js";
import { isHeaderSafe, redactNetworkMessage } from "./redact.js";
import { readMetadataStream } from "./metadata-stream.js";
import {
  searchRequestInputSchema,
  requestBookInputSchema,
  metadataCandidateSchema,
  availabilitySchema,
  requestDestinationsSchema,
  requestResultSchema,
  candidateTitle,
  requestPayload,
  bookRequestItemSchema,
  bookRequestPageSchema,
  myBookRequestsInputSchema,
  bookRequestViewCountsSchema,
  type BookRequestItem,
  type MyBookRequestsInput,
  type SearchRequestInput,
  type RequestBookInput,
} from "./book-request-schema.js";
import { z } from "zod";
import * as schemas from "./api-schemas.js";
import {
  parseWriteInput,
  collectionBooksInputSchema,
  createCollectionInputSchema,
  setRatingInputSchema,
  setReadStatusInputSchema,
  uniqueIds,
  updateCollectionInputSchema,
  type CollectionBooksInput,
  type CreateAnnotationBody,
  type CreateCollectionInput,
  type SetRatingInput,
  type SetReadStatusInput,
  type UpdateAnnotationStyleBody,
  type UpdateCollectionInput,
} from "./write-schema.js";
import {
  libraryFacetsInputSchema,
  queryBooksInputSchema,
  smartScopeBooksInputSchema,
  type LibraryFacetsInput,
  type QueryBooksInput,
  type SmartScopeBooksInput,
} from "./query-schema.js";
import type {
  Annotation,
  BookAnnotationsPage,
  BookShelf,
  Bookmark,
  ReadingAttemptsPage,
  GlobalSearchResponse,
  CustomMetadataField,
  AnnotatedBookSummary,
  AnnotationHubPage,
  AuthorSummary,
  BookDetail,
  BookListItem,
  BookSearchResult,
  BookShelfType,
  BatchWidgetKind,
  CurrentlyReading,
  DashboardWidgetKind,
  EpubInfo,
  Library,
  LibraryStats,
  LibraryStatKind,
  MetadataFacetKind,
  NamedShelf,
  Paged,
  ReadingProgress,
  ReadingSessionsPage,
  RelatedBook,
  SeriesSummary,
  LibraryOverview,
  UserStatisticsSummary,
  UserStatKind,
} from "./types.js";
import { userStatRequest, type UserStatOptions } from "./statistics.js";
import { UNGUARDED_WIDGET_KINDS, type ReadingTimelineDevice } from "./types.js";
import type { TaxonomySummary } from "./api-schemas.js";

/** How similar/related books are looked up (GET /books/{id}/...). */
export type RelatedKind = "similar" | "same_series" | "same_author";

/** Common page/size pagination options for the browse endpoints. */
export interface PageOpts {
  page?: number;
  size?: number;
}

export interface SeriesOpts extends PageOpts {
  q?: string;
  sort?: "relevance" | "name" | "bookCount" | "lastAddedAt" | "readProgress";
  order?: "asc" | "desc";
  libraryId?: number;
  completionStatus?: "not_started" | "in_progress" | "complete" | "has_gaps";
  author?: string;
}
export interface SeriesBooksOpts extends PageOpts {
  sort?: "seriesIndex" | "title" | "addedAt";
  order?: "asc" | "desc";
  libraryId?: number;
  unit?: "volume" | "chapter";
  collapseLinked?: boolean;
}
export interface AuthorOpts extends PageOpts {
  q?: string;
  sort?:
    "relevance" | "name" | "sortName" | "bookCount" | "lastAddedAt" | "lastEnrichedAt";
  order?: "asc" | "desc";
  libraryId?: number;
  hasPhoto?: boolean;
  hasSortName?: boolean;
  addedWithinDays?: number;
  minBookCount?: number;
}
export interface AuthorBooksOpts extends PageOpts {
  sort?: "title" | "publishedYear" | "addedAt";
  order?: "asc" | "desc";
  libraryId?: number;
  collapseSeries?: boolean;
  collapseLinked?: boolean;
}
interface AnnotationFilters {
  page?: number;
  pageSize?: number;
  search?: string;
  chapter?: string;
  colors?: string | string[];
  dateFrom?: string;
  dateTo?: string;
  hasNote?: boolean;
  needsReview?: boolean;
  sortDir?: "asc" | "desc";
}
export interface AnnotationHubOpts extends AnnotationFilters {
  bookId?: number;
  styles?: string | string[];
  origins?: string | string[];
  status?: "active" | "trashed";
  sortBy?: "createdAt" | "book" | "color" | "origin";
}
export interface BookAnnotationOpts extends AnnotationFilters {
  annotationId?: number;
  bookFileId?: number;
  sortBy?: "position" | "createdAt";
}
export interface AnnotatedBooksOpts {
  q?: string;
  limit?: number;
  status?: "active" | "trashed";
  selectedId?: number;
}
export interface ReadingSessionOpts {
  page?: number;
  pageSize?: number;
  sortBy?: "startedAt" | "durationSeconds" | "progressDelta" | "endProgress";
  sortDir?: "asc" | "desc";
  dateFrom?: string;
  dateTo?: string;
  format?: string;
}

/** Genres and tags are two route families (`/genres`, `/tags`) with identical shapes. */
export type TaxonomyKind = "genre" | "tag";
export interface TaxonomyOpts extends PageOpts {
  q?: string;
  sort?: "name" | "bookCount" | "readProgress" | "libraryCount" | "lastAddedAt";
  order?: "asc" | "desc";
  libraryId?: number;
}
/** A calendar year, optionally one of its quarters; neither means all time. */
export interface ReadingPeriod {
  year?: number;
  quarter?: number;
}
export interface ReadingHistorySummaryOpts extends ReadingPeriod {
  libraryId?: number;
}
export interface ReadingHistoryOpts extends ReadingHistorySummaryOpts {
  page?: number;
  pageSize?: number;
  /** BookOrbit's default is completed reads only. */
  outcomes?: Array<"completed" | "skimmed" | "abandoned">;
  search?: string;
  bookId?: number;
  sort?: "newest" | "oldest";
}
/** What every reading timeline request can be narrowed by. */
export interface ReadingTimelineFilter {
  libraryId?: number;
  search?: string;
  bookId?: number;
  medium?: "reading" | "listening";
  device?: ReadingTimelineDevice;
  order?: "newest" | "oldest";
}
export interface ReadingTimelineOpts extends ReadingTimelineFilter {
  /** A day, not included: the previous answer's nextCursor. */
  cursor?: string;
  /** Days with something to show, 1-31. */
  limit?: number;
}

export interface ClientConfig {
  baseUrl: string;
  /**
   * BookOrbit API key (`bok_...`). Takes precedence over `token` and the
   * password; sent only as `Authorization: Bearer`, never refreshed.
   */
  apiKey?: string;
  username?: string;
  password?: string;
  /** Static Bearer token (dev only; not auto-refreshed). */
  token?: string;
  /** A native SSO session from `bookorbit-mcp login`, refreshed and re-saved on rotation. */
  session?: StoredSession;
  /** Where `session` is persisted; required with `session` unless `sessionStore` is given. */
  sessionFile?: string;
  /** Injectable for tests; defaults to a store on `sessionFile`. */
  sessionStore?: SessionStore;
  /** Injectable for tests; defaults to global fetch. */
  fetchImpl?: typeof fetch;
  /** Injectable for tests; defaults to `RETRY_DELAY_MS`. */
  retryDelayMs?: number;
  /** How long a rejected password login (401/403/429) is not retried; default 60 s. */
  loginCooldownMs?: number;
  /** Injectable for tests; defaults to `RESPONSE_LIMITS`. */
  responseLimits?: Partial<ResponseLimits>;
}

/** Maximum bytes read from one BookOrbit response. */
export interface ResponseLimits {
  /** JSON (and every other API response). */
  json: number;
  /** EPUB spine files and cover/author images. */
  resource: number;
}
export const RESPONSE_LIMITS: Readonly<ResponseLimits> = Object.freeze({
  json: 16 * 1024 * 1024,
  resource: 32 * 1024 * 1024,
});

/** Each attempt's timeout. */
export const REQUEST_TIMEOUT_MS = 30_000;
/** The timeout for sending one book file to BookOrbit and getting its answer. */
export const UPLOAD_TIMEOUT_MS = 10 * 60_000;
/** Delay before the single retry of a read. */
export const RETRY_DELAY_MS = 300;
/** Default cooldown after BookOrbit rejects the password login. */
export const LOGIN_COOLDOWN_MS = 60_000;
const RETRY_STATUSES = new Set([502, 503, 504]);
/**
 * The only POSTs that may be retried: they read without changing state.
 * Every other non-GET request (and any future write) is never retried.
 */
const RETRYABLE_QUERY_POSTS: readonly RegExp[] = [
  /^\/books\/query$/,
  /^\/smart-scopes\/\d+\/books\/query$/,
  /^\/(?:genres|tags)\/\d+\/books\/query$/,
  /^\/dashboard\/widgets\/batch$/,
  /^\/libraries\/\d+\/books\/facets$/,
];

/** Whether a request may be retried once: GETs outside `/auth`, and the listed query POSTs. */
export function isRetryableRequest(method: string, path: string): boolean {
  const route = path.split("?")[0];
  if (route === "/auth" || route.startsWith("/auth/")) return false;
  const verb = method.toUpperCase();
  if (verb === "GET") return true;
  return verb === "POST" && RETRYABLE_QUERY_POSTS.some((pattern) => pattern.test(route));
}

/** A network failure is retried; a timeout only for a GET. */
function isTransientFailure(error: unknown, method: string): boolean {
  return error instanceof UpstreamNetworkError && (!error.timedOut || method === "GET");
}

/**
 * The code (or, without one, the message) of what made fetch fail: Node's
 * fetch throws `TypeError("fetch failed")` and puts the socket error in
 * `cause` (ECONNRESET, UND_ERR_SOCKET, ECONNREFUSED, ...), sometimes nested
 * or inside an AggregateError. Empty when there is no cause.
 */
export function networkCause(error: unknown): string {
  let cause = (error as { cause?: unknown } | null)?.cause;
  for (let depth = 0; cause && typeof cause === "object" && depth < 4; depth++) {
    const c = cause as {
      code?: unknown;
      errors?: unknown;
      cause?: unknown;
      message?: unknown;
    };
    if (typeof c.code === "string" && c.code) return c.code;
    const nested = Array.isArray(c.errors)
      ? c.errors
          .map((e) => (e as { code?: unknown } | null)?.code)
          .find((code) => typeof code === "string" && code)
      : undefined;
    if (typeof nested === "string") return nested;
    if (!c.cause && typeof c.message === "string" && c.message)
      return redactNetworkMessage(c.message).slice(0, 200);
    cause = c.cause;
  }
  return "";
}

/**
 * A request that got no response: the connection failed, was reset, or the
 * attempt timed out. `detail` is the cause code (ECONNRESET, ...); the
 * message names the method and the path without its query.
 */
export class UpstreamNetworkError extends Error {
  readonly detail: string;
  readonly timedOut: boolean;
  constructor(
    readonly method: string,
    readonly path: string,
    error: unknown,
    readonly timeoutMs = REQUEST_TIMEOUT_MS,
  ) {
    const timedOut = (error as { name?: unknown } | null)?.name === "TimeoutError";
    const detail = timedOut
      ? `timed out after ${timeoutMs / 1000} s`
      : networkCause(error);
    super(
      timedOut
        ? `No response from BookOrbit for ${method} ${path} within ${timeoutMs / 1000} s (timed out)`
        : `No response from BookOrbit for ${method} ${path}: ${redactNetworkMessage((error as Error).message)}${detail ? ` (${detail})` : ""}`,
      { cause: error },
    );
    this.name = "UpstreamNetworkError";
    this.detail = detail;
    this.timedOut = timedOut;
  }
}

/**
 * OpenSSL's certificate verification codes, and Node's host name check. Each
 * is raised during the TLS handshake, before undici writes the request.
 */
export const TLS_CERTIFICATE_CODES: ReadonlySet<string> = new Set([
  "UNABLE_TO_GET_ISSUER_CERT",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "UNABLE_TO_DECRYPT_CERT_SIGNATURE",
  "UNABLE_TO_DECODE_ISSUER_PUBLIC_KEY",
  "CERT_SIGNATURE_FAILURE",
  "CERT_NOT_YET_VALID",
  "CERT_HAS_EXPIRED",
  "ERROR_IN_CERT_NOT_BEFORE_FIELD",
  "ERROR_IN_CERT_NOT_AFTER_FIELD",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "CERT_CHAIN_TOO_LONG",
  "CERT_REVOKED",
  "INVALID_CA",
  "PATH_LENGTH_EXCEEDED",
  "INVALID_PURPOSE",
  "CERT_UNTRUSTED",
  "CERT_REJECTED",
  "HOSTNAME_MISMATCH",
  "ERR_TLS_CERT_ALTNAME_INVALID",
]);

/**
 * Cause codes that mean no byte of the request was written: nothing accepted
 * the TCP connection (refused, or undici's connect timeout), the host name did
 * not resolve, or the certificate was refused during the handshake. A reset,
 * a closed socket, EPIPE, ETIMEDOUT, an unreachable host or the 30 s timeout
 * can come after the request was written, so they never count.
 */
const NOT_CONNECTED_CODES: ReadonlySet<string> = new Set([
  "ECONNREFUSED",
  "ENOTFOUND",
  "EAI_AGAIN",
  "UND_ERR_CONNECT_TIMEOUT",
  ...TLS_CERTIFICATE_CODES,
]);

/** Whether a request that got no response certainly never left this client. */
export function neverSent(error: UpstreamNetworkError): boolean {
  return !error.timedOut && NOT_CONNECTED_CODES.has(error.detail);
}

/**
 * The not-sent wording shared by every write: the write was not sent, so it
 * is safe to repeat. `failure` is the network error behind `reason`. When it
 * is a sign-in (`/auth/*`) that may have reached BookOrbit, BookOrbit may have
 * created or rotated a session whose answer was lost, so the message does not
 * claim that nothing changed.
 */
export function notSentMessage(
  what: string,
  reason: string,
  failure?: UpstreamNetworkError,
): string {
  const subject = `${what[0].toUpperCase()}${what.slice(1)}`;
  if (failure && failure.path.startsWith("/auth/") && !neverSent(failure))
    return `${subject} was not sent: ${reason}. Signing in may have renewed the session, but the write itself was never sent, so trying again is safe.`;
  return `${subject} was not sent, so nothing changed: ${reason}. Trying again is safe.`;
}

export class BookOrbitError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly path: string,
    readonly errorCode?: string,
    readonly retryAfterSeconds?: number,
    /** BookOrbit's `errorMeta` scalars, e.g. `targetBookId` for `BOOK_MERGED`. */
    readonly errorMeta?: Record<string, string | number>,
  ) {
    super(message);
    this.name = "BookOrbitError";
  }
}

/**
 * A write that was never applied: BookOrbit refused it (401) and the
 * re-authentication failed, a network failure came before it was sent
 * (signing in, or the tool's own lookup), or its connection never opened
 * (`neverSent`). Callers must not report an uncertain outcome.
 */
export class WriteNotSentError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "WriteNotSentError";
  }
}

/** Errors raised by authentication instead of sending (or re-sending) a request. */
const authFailures = new WeakSet<object>();
/** Errors raised before a request left this process (nothing was transmitted). */
const neverSentErrors = new WeakSet<Error>();
function markNeverSent(error: Error): Error {
  neverSentErrors.add(error);
  return error;
}
function markAuthFailure(error: unknown): never {
  if (typeof error === "object" && error !== null) authFailures.add(error);
  throw error;
}
/** What went wrong with a sent write: the HTTP error, or the network failure with its cause. */
function writeFailureDetail(error: unknown): string {
  return error instanceof BookOrbitError
    ? `BookOrbit error (${error.status}) on ${error.path}: ${error.message}`
    : (error as Error).message;
}
function authFailureDetail(error: unknown): string {
  return error instanceof BookOrbitError
    ? `BookOrbit error (${error.status}) on ${error.path}: ${error.message}`
    : (error as Error).message;
}

/**
 * A write whose outcome is unknown: the request may have been sent, but the
 * response was a 5xx, a timeout or a lost connection. Writes are never
 * retried automatically.
 */
export class WriteNotConfirmedError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "WriteNotConfirmedError";
  }
}

/** A response larger than the client reads; the rest of the body is discarded. */
export class ResponseTooLargeError extends Error {
  constructor(
    readonly path: string,
    readonly limitBytes: number,
  ) {
    super(
      `BookOrbit response from ${path} is larger than the ${limitBytes}-byte limit (${formatMiB(limitBytes)}); it was not read further.`,
    );
    this.name = "ResponseTooLargeError";
  }
}

/** BookOrbit (or a proxy in front of it) answered with a redirect, which is never followed. */
export class UpstreamRedirectError extends Error {
  constructor(readonly path: string) {
    super(
      `BookOrbit redirected ${path}; set BOOKORBIT_URL to the final https URL. Redirects are not followed, so credentials are only sent to the configured address.`,
    );
    this.name = "UpstreamRedirectError";
  }
}

function formatMiB(bytes: number): string {
  return `${Math.round((bytes / 1024 / 1024) * 10) / 10} MiB`;
}

/** Node's fetch reports `redirect: "error"` as a TypeError whose cause names the redirect. */
function isRedirectFailure(error: unknown): boolean {
  const cause = (error as { cause?: { message?: unknown } })?.cause;
  return (
    error instanceof TypeError &&
    typeof cause?.message === "string" &&
    /redirect/i.test(cause.message)
  );
}

/**
 * Stream the body through a byte counter, so an oversized response fails
 * while it is read (Content-Length is checked too, but may be absent or wrong).
 * Streaming responses such as the metadata SSE stream stay incremental.
 */
function limitBody(res: Response, path: string, maxBytes: number): Response {
  const declared = Number(res.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    void res.body?.cancel().catch(() => undefined);
    throw new ResponseTooLargeError(path, maxBytes);
  }
  if (!res.body) return res;
  let bytes = 0;
  const counted = res.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        bytes += chunk.byteLength;
        if (bytes > maxBytes) controller.error(new ResponseTooLargeError(path, maxBytes));
        else controller.enqueue(chunk);
      },
    }),
  );
  return new Response(counted, {
    status: res.status,
    statusText: res.statusText,
    headers: res.headers,
  });
}

/** BOOKORBIT_URL without credentials, query, fragment or trailing slashes. */
export function normalizeBaseUrl(baseUrl: string): string {
  const url = new URL(baseUrl);
  url.username = "";
  url.password = "";
  url.search = "";
  url.hash = "";
  return url.toString().replace(/\/+$/, "");
}

/** Encode an internal EPUB path, preserving "/" separators. */
function encodePath(path: string): string {
  return path.split("/").map(encodeURIComponent).join("/");
}

export class BookOrbitClient {
  private readonly apiBase: string;
  private readonly fetchImpl: typeof fetch;
  private readonly limits: ResponseLimits;
  private accessToken: string | null;
  private refreshToken: string | null = null;
  private accessTokenExpiresAt = 0;
  private refreshTokenExpiresAt = 0;
  private sessionId: number | null = null;
  private sessionUser: { id: number } | null = null;
  private authInFlight: Promise<void> | null = null;
  private loginFailure: { error: BookOrbitError; until: number } | undefined;
  /** SSO: the session's identity fields and where it is saved. */
  private session: StoredSession | undefined;
  private readonly sessionStore: SessionStore | undefined;
  /** SSO: set once BookOrbit rejects the refresh token, so it is never presented again. */
  private sessionFailure: BookOrbitError | undefined;
  private identityInFlight: Promise<string> | null = null;
  private readonly detailReads = new Map<number, Promise<BookDetail>>();
  private readonly normalizedBaseUrl: string;
  /** Short-lived selection metadata only, never request/ownership state. */
  private requestChoices = new Map<
    string,
    { candidate: z.infer<typeof metadataCandidateSchema>; expiresAt: number }
  >();

  constructor(private readonly config: ClientConfig) {
    this.normalizedBaseUrl = normalizeBaseUrl(config.baseUrl);
    this.apiBase = `${this.normalizedBaseUrl}/api/v1`;
    this.fetchImpl = config.fetchImpl ?? fetch;
    this.limits = { ...RESPONSE_LIMITS, ...config.responseLimits };
    this.accessToken = config.apiKey ?? config.token ?? null;
    if (config.session && !config.apiKey && !config.token) {
      this.sessionStore =
        config.sessionStore ??
        (config.sessionFile ? new SessionStore(config.sessionFile) : undefined);
      if (!this.sessionStore) throw new Error("An SSO session needs a session file.");
      this.applySession(config.session);
    }
  }

  /** The normalized BOOKORBIT_URL (no credentials, query or trailing slash). */
  get baseUrl(): string {
    return this.normalizedBaseUrl;
  }

  /** Which credential this client uses (never the credential itself). */
  get authMode(): "api_key" | "token" | "sso" | "password" {
    if (this.config.apiKey) return "api_key";
    if (this.config.token) return "token";
    if (this.session) return "sso";
    return "password";
  }

  private get canReauthenticate(): boolean {
    if (this.authMode === "sso") return true;
    return (
      this.authMode === "password" &&
      Boolean(this.config.username && this.config.password)
    );
  }

  async searchBooks(query: string, limit?: number): Promise<BookSearchResult[]> {
    const params = new URLSearchParams({ q: query });
    if (limit != null) {
      assertRange(limit, 1, 20, "limit");
      params.set("limit", String(limit));
    }
    return this.getJson<BookSearchResult[]>(
      `/books/search?${params}`,
      z.array(schemas.bookSearchSchema),
    );
  }

  async getBook(id: number): Promise<BookDetail> {
    // A detail GET can initialize EPUB metadata. Let that write finish before
    // the next read of this book, including reads from metadata and annotation tools.
    // Every caller still makes its own authenticated request.
    const read = () => this.getJson<BookDetail>(`/books/${id}`, schemas.bookDetailSchema);
    const previous = this.detailReads.get(id);
    const result = previous ? previous.then(read, read) : read();
    this.detailReads.set(id, result);
    try {
      return await result;
    } finally {
      if (this.detailReads.get(id) === result) this.detailReads.delete(id);
    }
  }

  async getEpubInfo(bookId: number, fileId?: number): Promise<EpubInfo> {
    return this.getJson<EpubInfo>(
      `/epub/${bookId}/info${fileQuery(fileId)}`,
      schemas.epubInfoSchema,
    );
  }

  /** Fetch one internal EPUB file (e.g. a chapter's XHTML) as text. */
  async getEpubFile(
    bookId: number,
    internalPath: string,
    fileId?: number,
  ): Promise<string> {
    const res = await this.authFetch(
      `/epub/${bookId}/file/${encodePath(internalPath)}${fileQuery(fileId)}`,
      {},
      this.limits.resource,
    );
    return res.text();
  }

  /**
   * Download one book file's bytes through the reader route
   * (`GET /books/files/{fileId}/serve`: library access only, no download
   * permission). The caller has already checked that the file belongs to an
   * accessible book; `maxBytes` bounds the body while it is read.
   */
  async getBookFileContent(fileId: number, maxBytes: number): Promise<Uint8Array> {
    assertRange(fileId, 1, Number.MAX_SAFE_INTEGER, "fileId");
    const res = await this.authFetch(`/books/files/${fileId}/serve`, {}, maxBytes);
    return new Uint8Array(await res.arrayBuffer());
  }

  // --- SSO sign-in (public routes, used by `bookorbit-mcp login`) ----------

  /** Enabled and disabled SSO providers with their client IDs and scopes. */
  async listOidcProviders(): Promise<z.infer<typeof schemas.oidcProviderSchema>[]> {
    const path = "/app-settings/oidc/providers/public";
    return this.validate(
      await this.publicRequest(path),
      z.array(schemas.oidcProviderSchema),
      path,
    );
  }

  /** A one-use OIDC state (five minutes upstream) and the IdP authorization endpoint. */
  async createOidcState(slug: string): Promise<z.infer<typeof schemas.oidcStateSchema>> {
    const path = `/auth/oidc/${encodeURIComponent(slug)}/state`;
    return this.validate(
      await this.publicRequest(path, {}),
      schemas.oidcStateSchema,
      path,
    );
  }

  /** Exchange the authorization code for a native BookOrbit session. */
  async completeOidcLogin(body: {
    code: string;
    codeVerifier: string;
    redirectUri: string;
    nonce: string;
    state: string;
    clientKind: "native";
    deviceLabel: string;
  }): Promise<z.infer<typeof schemas.oidcLoginSchema>> {
    const path = "/auth/oidc/callback";
    return this.validate(
      await this.publicRequest(path, body),
      schemas.oidcLoginSchema,
      path,
    );
  }

  /** An unauthenticated request (a POST when `body` is given); never retried. */
  private async publicRequest(path: string, body?: unknown): Promise<unknown> {
    const res = await this.upstreamFetch(path, {
      ...(body === undefined
        ? {}
        : {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!res.ok) throw await this.extractError(res, path);
    return res.json();
  }

  async listAnnotatedBooks(opts?: AnnotatedBooksOpts): Promise<AnnotatedBookSummary[]> {
    const limit = opts?.limit ?? 20;
    assertRange(limit, 1, 50, "limit");
    return this.getJson(
      `/annotations/books${optionsQuery({ ...opts, limit })}`,
      z.array(schemas.annotatedBookSchema),
    );
  }

  async getAnnotations(
    bookId: number,
    opts?: BookAnnotationOpts,
  ): Promise<BookAnnotationsPage> {
    return this.getJson(
      `/books/${bookId}/annotations${annotationQuery(opts)}`,
      schemas.annotationPageSchema(false),
    );
  }

  async listAnnotations(opts?: AnnotationHubOpts): Promise<AnnotationHubPage> {
    return this.getJson(
      `/annotations${annotationQuery(opts)}`,
      schemas.annotationPageSchema(true),
    );
  }

  async getAnnotationOverview(opts?: AnnotationHubOpts): Promise<unknown> {
    return this.getJson(`/annotations/overview${optionsQuery(opts)}`);
  }

  async getCacheNamespace(): Promise<string> {
    if (!this.identityInFlight) {
      this.identityInFlight = (async () => {
        await this.ensureAuthentication();
        const user =
          this.sessionUser ??
          (await this.getJson<{ id: number }>("/auth/me", schemas.userSchema));
        this.sessionUser = user;
        return createHash("sha256")
          .update(JSON.stringify([this.normalizedBaseUrl, user.id]))
          .digest("hex");
      })().catch((error: unknown) => {
        this.identityInFlight = null;
        throw error;
      });
    }
    return this.identityInFlight;
  }

  async searchLibrary(
    q: string,
    opts?: { limit?: number; libraryId?: number },
  ): Promise<GlobalSearchResponse> {
    q = q.trim();
    if (q.length < 2 || q.length > 200)
      throw new Error("q must contain 2 to 200 characters");
    const limit = opts?.limit ?? 5;
    assertRange(limit, 1, 10, "limit");
    return this.getJson(
      `/search${optionsQuery({ q, limit, libraryId: opts?.libraryId })}`,
      schemas.globalSearchSchema,
    );
  }

  async queryBooks(input: QueryBooksInput): Promise<Paged<BookListItem>> {
    return this.postBookQuery("/books/query", queryBooksInputSchema.parse(input));
  }

  async listCustomMetadataFields(): Promise<CustomMetadataField[]> {
    return this.getJson(
      "/custom-metadata/fields/active",
      z.array(schemas.customFieldSchema),
    );
  }

  async getNextSeriesBook(
    seriesId: number,
    bookId: number,
  ): Promise<{
    next: {
      bookId: number;
      fileId: number;
      format: string;
      title: string | null;
      seriesIndex: string | null;
      seriesUnit?: string | null;
      seriesVolumeIndex?: string | null;
    } | null;
  }> {
    return this.getJson(
      `/series/${seriesId}/books/${bookId}/next?formatGroup=epub`,
      schemas.nextBookSchema,
    );
  }

  async getBookmarks(bookId: number): Promise<Bookmark[]> {
    return this.getJson(`/books/${bookId}/bookmarks`, z.array(schemas.bookmarkSchema));
  }

  async getReadingAttempts(
    bookId: number,
    opts?: { page?: number; pageSize?: number },
  ): Promise<ReadingAttemptsPage> {
    return this.getJson(
      `/books/${bookId}/reading-attempts${annotationQuery(opts)}`,
      schemas.attemptsPageSchema,
    );
  }

  /** Read-only beta request search; availability uses POST without creating anything. */
  async searchRequestableBooks(input: SearchRequestInput) {
    const opts = searchRequestInputSchema.parse(input);
    const defaults = (await this.getJson(
      "/book-requests/default-destinations",
      requestDestinationsSchema,
    )) as z.infer<typeof requestDestinationsSchema>;
    const params = new URLSearchParams({ title: opts.query, mediaKind: "ebook" });
    if (opts.author) params.set("author", opts.author);
    if (opts.isbn) params.set("isbn", opts.isbn);
    if (opts.providers) params.set("providers", opts.providers.join(","));
    if (opts.fresh) params.set("cache", "refresh");
    if (opts.resultsPerProvider != null)
      params.set("resultsPerProvider", String(opts.resultsPerProvider));
    const response = await this.authFetch(`/metadata-fetch/stream?${params}`, {
      headers: { Accept: "text/event-stream" },
    });
    const stream = await readMetadataStream(response, opts.limit);
    const now = Date.now();
    for (const [key, selection] of this.requestChoices)
      if (selection.expiresAt <= now) this.requestChoices.delete(key);
    for (const candidate of stream.candidates) {
      const key = JSON.stringify([candidate.provider, candidate.providerId]);
      this.requestChoices.delete(key);
      this.requestChoices.set(key, { candidate, expiresAt: now + 15 * 60 * 1000 });
    }
    while (this.requestChoices.size > 100)
      this.requestChoices.delete(this.requestChoices.keys().next().value!);
    const items = stream.candidates.map((candidate) => ({
      title: candidateTitle(candidate),
      author: candidate.authors?.[0],
      isbn13: candidate.isbn13 ?? undefined,
      providerKey: candidate.provider,
      providerId: candidate.providerId,
      mediaKind: "ebook",
    }));
    let availability: z.infer<typeof availabilitySchema>[] = [];
    if (items.length) {
      const res = await this.authFetch("/book-requests/availability", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ items }),
      });
      availability = this.validate(
        await res.json(),
        z.array(availabilitySchema),
        "/book-requests/availability",
      );
      if (availability.length !== items.length)
        throw new BookOrbitError(
          "Invalid availability response: result count does not match the candidate count",
          200,
          "/book-requests/availability",
        );
    }
    return {
      query: opts.query,
      mediaKind: "ebook",
      preferredFormats: ["epub"],
      count: stream.candidates.length,
      fresh: opts.fresh ?? false,
      cacheHits: stream.candidates.filter((candidate) => candidate.cache).length,
      destination: defaults.ebook,
      warnings: stream.warnings,
      incomplete: stream.incomplete,
      limitReached: stream.limitReached,
      results: stream.candidates.map((candidate, index) => ({
        providerKey: candidate.provider,
        providerId: candidate.providerId,
        title: candidateTitle(candidate),
        subtitle: candidate.subtitle ?? null,
        authors: candidate.authors ?? [],
        publishedYear: candidate.publishedYear ?? null,
        language: candidate.language ?? null,
        isbn10: candidate.isbn10 ?? null,
        isbn13: candidate.isbn13 ?? null,
        seriesName: candidate.seriesName ?? null,
        seriesIndex: candidate.seriesIndex ?? null,
        cache: candidate.cache
          ? { fetchedAt: candidate.cache.fetchedAt, stale: candidate.cache.stale }
          : null,
        availability: availability[index],
      })),
    };
  }

  /** Submit only the canonical record selected by its metadata-provider identity. */
  async requestBook(
    input: RequestBookInput,
  ): Promise<z.infer<typeof requestResultSchema>> {
    const opts = requestBookInputSchema.parse(input);
    const params = new URLSearchParams({
      provider: opts.providerKey,
      id: opts.providerId,
    });
    let candidate: z.infer<typeof metadataCandidateSchema> | null;
    try {
      candidate = (await this.getJson(
        `/metadata-fetch/lookup?${params}`,
        metadataCandidateSchema.nullable(),
      )) as z.infer<typeof metadataCandidateSchema> | null;
    } catch (error) {
      if (error instanceof UpstreamNetworkError)
        throw new WriteNotSentError(
          notSentMessage(
            "the book request",
            `looking up the selected record failed first (${error.message})`,
            error,
          ),
          { cause: error },
        );
      throw error;
    }
    if (!candidate)
      throw new Error(
        "Selected provider record is unavailable. Search again before requesting the book.",
      );
    if (
      candidate.provider !== opts.providerKey ||
      candidate.providerId !== opts.providerId
    )
      throw new Error(
        "Provider lookup returned a different record. Search again before requesting the book.",
      );
    const key = JSON.stringify([opts.providerKey, opts.providerId]);
    const selection = this.requestChoices.get(key);
    const selected =
      selection && selection.expiresAt > Date.now() ? selection.candidate : undefined;
    if (selection && !selected) this.requestChoices.delete(key);
    if (!selected && !candidate.authors?.length)
      throw new Error(
        "This provider's detail lookup omits author metadata. Search again before requesting to preserve your selection.",
      );
    // Work-level lookups (notably Open Library) omit edition/author fields supplied by search.
    // Fresh lookup values win; selected values only fill omissions on the same verified identity.
    const freshFields = Object.fromEntries(
      Object.entries(candidate).filter(
        ([, value]) => value != null && (!Array.isArray(value) || value.length > 0),
      ),
    );
    const complete = metadataCandidateSchema.parse({ ...selected, ...freshFields });
    const body = requestPayload(complete, opts);
    let response: Response;
    try {
      response = await this.authFetch("/book-requests", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    } catch (error) {
      if (typeof error === "object" && error !== null && authFailures.has(error))
        throw new WriteNotSentError(
          `Book request was not submitted: authentication failed before BookOrbit accepted it (${authFailureDetail(error)}). Search again or retry when BookOrbit is reachable.`,
          { cause: error },
        );
      if (error instanceof Error && neverSentErrors.has(error))
        throw new WriteNotSentError(notSentMessage("the book request", error.message), {
          cause: error,
        });
      if (error instanceof UpstreamNetworkError && neverSent(error))
        throw new WriteNotSentError(
          notSentMessage(
            "the book request",
            `BookOrbit could not be reached (${error.message})`,
          ),
          { cause: error },
        );
      if (error instanceof BookOrbitError && error.status < 500) throw error;
      throw new WriteNotConfirmedError(
        `Could not confirm the book request submission; BookOrbit may or may not have created it (${writeFailureDetail(error)}). Check BookOrbit Requests (list_my_book_requests) before retrying.`,
        { cause: error },
      );
    }
    const result = requestResultSchema.safeParse(await response.json().catch(() => null));
    if (!result.success || result.data.request.mediaKind !== "ebook")
      throw new BookOrbitError(
        "BookOrbit accepted the submission but returned an unexpected response. Check Requests before retrying.",
        response.status,
        "/book-requests",
      );
    return result.data;
  }

  /**
   * A page of the user's own and subscribed requests (GET /book-requests). Pages
   * are 1-based upstream too; the page size is BookOrbit's `limit`. Filters are
   * whitelisted, so the admin-only `requesterUserId` is never sent.
   */
  async listMyBookRequests(opts: MyBookRequestsInput = {}): Promise<{
    items: BookRequestItem[];
    total: number;
    page: number;
    pageSize: number;
  }> {
    const { page, pageSize, ...filters } = myBookRequestsInputSchema.parse(opts);
    const body = await this.getJson<z.infer<typeof bookRequestPageSchema>>(
      `/book-requests${optionsQuery({
        page,
        limit: pageSize,
        view: filters.view,
        ...requestFilters(filters),
        sortBy: filters.sortBy,
        sortDir: filters.sortDir,
      })}`,
      bookRequestPageSchema,
    );
    return { items: body.items, total: body.total, page, pageSize };
  }

  /** How many of the user's requests each list view holds under the same filters. */
  async getBookRequestViewCounts(
    opts: Pick<MyBookRequestsInput, "q" | "status" | "mediaKind"> = {},
  ): Promise<Record<string, number>> {
    return this.getJson(
      `/book-requests/view-counts${optionsQuery(requestFilters(opts))}`,
      bookRequestViewCountsSchema,
    );
  }

  /** One request the user made, follows, or may manage. */
  async getBookRequest(id: number): Promise<BookRequestItem> {
    assertRange(id, 1, Number.MAX_SAFE_INTEGER, "requestId");
    return this.getJson(`/book-requests/${id}`, bookRequestItemSchema);
  }

  // --- writes (never retried; see `isRetryableRequest`) -------------------

  /**
   * Set the user's read status (and optional dates) on explicit books via
   * POST /books/bulk-set-status. BookOrbit answers 204 with no per-book result,
   * and the write is not atomic: books are committed one by one.
   */
  async setReadStatus(
    input: SetReadStatusInput,
  ): Promise<{ httpStatus: number; bookIds: number[] }> {
    const opts = parseWriteInput(setReadStatusInputSchema, input);
    const bookIds = uniqueIds(opts.bookIds);
    const res = await this.sendWrite(
      "/books/bulk-set-status",
      "POST",
      {
        bookIds,
        status: opts.status,
        ...(opts.startedAt !== undefined && { startedAt: opts.startedAt }),
        ...(opts.finishedAt !== undefined && { finishedAt: opts.finishedAt }),
      },
      "the read status change",
    );
    await res.body?.cancel().catch(() => undefined);
    return { httpStatus: res.status, bookIds };
  }

  /**
   * Set (or, with null, clear) the user's own rating on explicit books via
   * POST /books/bulk-set-rating. `rating` is always sent: BookOrbit treats an
   * omitted rating as a clear. Atomic; books with a locked rating are skipped
   * silently, and the 204 carries no per-book result.
   */
  async setRating(
    input: SetRatingInput,
  ): Promise<{ httpStatus: number; bookIds: number[] }> {
    const opts = parseWriteInput(setRatingInputSchema, input);
    const bookIds = uniqueIds(opts.bookIds);
    const res = await this.sendWrite(
      "/books/bulk-set-rating",
      "POST",
      { bookIds, rating: opts.rating },
      "the rating change",
    );
    await res.body?.cancel().catch(() => undefined);
    return { httpStatus: res.status, bookIds };
  }

  /**
   * Create a collection owned by the user (POST /collections, 201). A second
   * create with the same name is a 409, so a replay cannot duplicate it.
   */
  async createCollection(
    input: CreateCollectionInput,
  ): Promise<{ httpStatus: number; collection: schemas.Collection }> {
    const opts = parseWriteInput(createCollectionInputSchema, input);
    return this.writeCollection("/collections", "POST", opts, "the collection create");
  }

  /** Change a collection the user owns (PATCH /collections/{id}, 200). */
  async updateCollection(
    input: UpdateCollectionInput,
  ): Promise<{ httpStatus: number; collection: schemas.Collection }> {
    const { collectionId, ...fields } = parseWriteInput(
      updateCollectionInputSchema,
      input,
    );
    return this.writeCollection(
      `/collections/${collectionId}`,
      "PATCH",
      fields,
      "the collection update",
    );
  }

  /** Delete a collection the user owns (DELETE /collections/{id}, 204); books are untouched. */
  async deleteCollection(collectionId: number): Promise<{ httpStatus: number }> {
    assertRange(collectionId, 1, Number.MAX_SAFE_INTEGER, "collectionId");
    const res = await this.sendWrite(
      `/collections/${collectionId}`,
      "DELETE",
      undefined,
      "the collection delete",
    );
    await res.body?.cancel().catch(() => undefined);
    return { httpStatus: res.status };
  }

  /** Add books to a collection (POST /collections/{id}/books, 201); present books are kept. */
  async addBooksToCollection(
    input: CollectionBooksInput,
  ): Promise<{ httpStatus: number; bookIds: number[]; collection: schemas.Collection }> {
    return this.writeCollectionBooks(input, "POST", "the book addition");
  }

  /** Remove books from a collection (DELETE /collections/{id}/books with a JSON body, 200). */
  async removeBooksFromCollection(
    input: CollectionBooksInput,
  ): Promise<{ httpStatus: number; bookIds: number[]; collection: schemas.Collection }> {
    return this.writeCollectionBooks(input, "DELETE", "the book removal");
  }

  private async writeCollectionBooks(
    input: CollectionBooksInput,
    method: "POST" | "DELETE",
    what: string,
  ) {
    const opts = parseWriteInput(collectionBooksInputSchema, input);
    const bookIds = uniqueIds(opts.bookIds);
    const result = await this.writeCollection(
      `/collections/${opts.collectionId}/books`,
      method,
      { bookIds },
      what,
    );
    return { ...result, bookIds };
  }

  /** Send a collection write and validate the collection it returns. */
  private async writeCollection(
    path: string,
    method: "POST" | "PATCH" | "DELETE",
    body: unknown,
    what: string,
  ): Promise<{ httpStatus: number; collection: schemas.Collection }> {
    const res = await this.sendWrite(path, method, body, what);
    const parsed = schemas.collectionSchema.safeParse(await res.json().catch(() => null));
    if (!parsed.success)
      throw new BookOrbitError(
        `BookOrbit accepted ${what} but returned an unexpected response; check with list_collections before retrying.`,
        res.status,
        path,
      );
    return { httpStatus: res.status, collection: parsed.data };
  }

  /**
   * Create an EPUB annotation (POST /books/{bookId}/annotations with `cfi` and
   * `text`, 201). Not idempotent: a repeat creates a second annotation.
   */
  async createAnnotation(
    bookId: number,
    body: CreateAnnotationBody,
  ): Promise<{ httpStatus: number; annotation: Annotation }> {
    assertRange(bookId, 1, Number.MAX_SAFE_INTEGER, "bookId");
    const path = `/books/${bookId}/annotations`;
    const res = await this.sendWrite(path, "POST", body, "the annotation create");
    const parsed = schemas.annotationSchema.safeParse(await res.json().catch(() => null));
    if (!parsed.success)
      throw new BookOrbitError(
        "BookOrbit accepted the annotation but returned an unexpected response; check get_annotations before retrying, so as not to create a duplicate.",
        res.status,
        path,
      );
    return { httpStatus: res.status, annotation: parsed.data as Annotation };
  }

  /**
   * Change an annotation's color and/or style (PATCH …/annotations/{id}, 200).
   * BookOrbit keeps every field the body omits.
   */
  async updateAnnotationStyle(
    bookId: number,
    annotationId: number,
    body: UpdateAnnotationStyleBody,
  ): Promise<{ httpStatus: number; annotation: Annotation }> {
    assertRange(bookId, 1, Number.MAX_SAFE_INTEGER, "bookId");
    assertRange(annotationId, 1, Number.MAX_SAFE_INTEGER, "annotationId");
    const path = `/books/${bookId}/annotations/${annotationId}`;
    const res = await this.sendWrite(path, "PATCH", body, "the annotation update");
    const parsed = schemas.annotationSchema.safeParse(await res.json().catch(() => null));
    if (!parsed.success)
      throw new BookOrbitError(
        "BookOrbit accepted the annotation update but returned an unexpected response; check get_annotations before trying again.",
        res.status,
        path,
      );
    return { httpStatus: res.status, annotation: parsed.data as Annotation };
  }

  /** Move one of the user's annotations to BookOrbit's trash (DELETE …/annotations/{id}, 204). */
  async deleteAnnotation(
    bookId: number,
    annotationId: number,
  ): Promise<{ httpStatus: number }> {
    assertRange(bookId, 1, Number.MAX_SAFE_INTEGER, "bookId");
    assertRange(annotationId, 1, Number.MAX_SAFE_INTEGER, "annotationId");
    const res = await this.sendWrite(
      `/books/${bookId}/annotations/${annotationId}`,
      "DELETE",
      undefined,
      "the annotation delete",
    );
    await res.body?.cancel().catch(() => undefined);
    return { httpStatus: res.status };
  }

  /** What the account may upload, and where (GET /uploads/capabilities). */
  async getUploadCapabilities(): Promise<
    z.infer<typeof schemas.uploadCapabilitiesSchema>
  > {
    return this.getJson(`/uploads/capabilities`, schemas.uploadCapabilitiesSchema);
  }

  /**
   * Add the file at `path` to a library (multipart POST /libraries/{id}/upload,
   * 201). BookOrbit refuses a name that already exists at the destination, but
   * the same file under another name becomes a second book.
   */
  async uploadBook(input: {
    libraryId: number;
    folderId?: number;
    filename: string;
    path: string;
  }): Promise<{ httpStatus: number; book: z.infer<typeof schemas.uploadResultSchema> }> {
    assertRange(input.libraryId, 1, Number.MAX_SAFE_INTEGER, "libraryId");
    const route = `/libraries/${input.libraryId}/upload`;
    const form = new FormData();
    form.set("file", await openAsBlob(input.path), input.filename);
    const res = await this.sendWriteRequest(
      `${route}${optionsQuery({ folderId: input.folderId })}`,
      { method: "POST", body: form },
      "the book upload",
      UPLOAD_TIMEOUT_MS,
    );
    const parsed = schemas.uploadResultSchema.safeParse(
      await res.json().catch(() => null),
    );
    if (!parsed.success)
      throw new WriteNotConfirmedError(
        "BookOrbit accepted the book upload but returned an unexpected response; look for the book with search_books before uploading it again.",
      );
    return { httpStatus: res.status, book: parsed.data };
  }

  // --- discovery / browse (live, uncached) ---------------------------------

  /** Related books for one book: similar, same-series, or same-author. */
  async getRelatedBooks(bookId: number, kind: RelatedKind): Promise<RelatedBook[]> {
    const suffix =
      kind === "same_series"
        ? "series-books"
        : kind === "same_author"
          ? "author-books"
          : "recommendations";
    return this.getJson<RelatedBook[]>(
      `/books/${bookId}/${suffix}`,
      z.array(schemas.relatedBookSchema),
    );
  }

  /** A page of the library's series. */
  async listSeries(opts?: SeriesOpts): Promise<Paged<SeriesSummary>> {
    return this.getPage<SeriesSummary>(`/series${pageQuery(opts)}`, schemas.seriesSchema);
  }

  /** A page of the books in one series. */
  async getSeriesBooks(
    seriesId: number,
    opts?: SeriesBooksOpts,
  ): Promise<Paged<BookListItem>> {
    return this.getPage<BookListItem>(
      `/series/${seriesId}/books${pageQuery(opts)}`,
      schemas.bookCardSchema,
    );
  }

  /** A page of the library's authors (each with a bio). */
  async listAuthors(opts?: AuthorOpts): Promise<Paged<AuthorSummary>> {
    return this.getPage<AuthorSummary>(
      `/authors${pageQuery(opts)}`,
      schemas.authorSchema,
    );
  }

  /** One author, including their bio. */
  async getAuthor(authorId: number): Promise<AuthorSummary> {
    return this.getJson<AuthorSummary>(`/authors/${authorId}`, schemas.authorSchema);
  }

  /** A page of the books by one author. */
  async getAuthorBooks(
    authorId: number,
    opts?: AuthorBooksOpts,
  ): Promise<Paged<BookListItem>> {
    return this.getPage<BookListItem>(
      `/authors/${authorId}/books${pageQuery(opts)}`,
      schemas.bookCardSchema,
    );
  }

  /** The user's collections (curated shelves). */
  async listCollections(): Promise<NamedShelf[]> {
    return this.getJson<NamedShelf[]>(
      `/collections?bookIds=`,
      z.array(schemas.namedShelfSchema),
    );
  }

  /** A page of the books in one collection. */
  async getCollectionBooks(
    collectionId: number,
    opts?: PageOpts & { q?: string; collapseSeries?: boolean },
  ): Promise<Paged<BookListItem>> {
    const params = pageParams(opts);
    if (opts?.q != null) params.set("q", opts.q);
    if (opts?.collapseSeries != null)
      params.set("collapseSeries", String(opts.collapseSeries));
    return this.getPage<BookListItem>(
      `/collections/${collectionId}/books?${params}`,
      schemas.bookCardSchema,
    );
  }

  /** The user's smart scopes (saved dynamic filters). */
  async listSmartScopes(): Promise<NamedShelf[]> {
    return this.getJson<NamedShelf[]>(`/smart-scopes`, z.array(schemas.namedShelfSchema));
  }

  /**
   * A page of the books matched by one smart scope. Uses the query POST because
   * GET /smart-scopes/{id}/books requires App Attest since BookOrbit v3.7. The
   * scope's filter is ANDed with `filter`; an empty sort uses the scope's default.
   */
  async getSmartScopeBooks(
    scopeId: number,
    opts: SmartScopeBooksInput = {},
  ): Promise<Paged<BookListItem>> {
    assertRange(scopeId, 1, Number.MAX_SAFE_INTEGER, "scopeId");
    const { sort = [], ...query } = smartScopeBooksInputSchema.parse(opts);
    return this.postBookQuery(`/smart-scopes/${scopeId}/books/query`, {
      ...query,
      sort,
    });
  }

  /** A page of genre or tag names with book and read counts (GET /genres | /tags). */
  async listTaxonomy(
    kind: TaxonomyKind,
    opts?: TaxonomyOpts,
  ): Promise<Paged<TaxonomySummary> & { totals?: unknown }> {
    return this.getPage<TaxonomySummary>(
      `/${taxonomySegment(kind)}${pageQuery(opts)}`,
      schemas.taxonomySummarySchema,
    );
  }

  /** One genre or tag with its per-library book counts. */
  async getTaxonomy(
    kind: TaxonomyKind,
    id: number,
  ): Promise<z.infer<typeof schemas.taxonomyDetailSchema>> {
    assertRange(id, 1, Number.MAX_SAFE_INTEGER, "id");
    return this.getJson(`/${taxonomySegment(kind)}/${id}`, schemas.taxonomyDetailSchema);
  }

  /** Up to 40 similarly named genres or tags (by name similarity, most books first). */
  async getSimilarTaxonomy(
    kind: TaxonomyKind,
    id: number,
  ): Promise<z.infer<typeof schemas.taxonomySimilarSchema>> {
    assertRange(id, 1, Number.MAX_SAFE_INTEGER, "id");
    return this.getJson(
      `/${taxonomySegment(kind)}/${id}/similar`,
      schemas.taxonomySimilarSchema,
    );
  }

  /**
   * A page of one genre's or tag's books via the read-only query POST, with the
   * query_books grammar. An unknown id returns an empty page rather than a 404.
   */
  async getTaxonomyBooks(
    kind: TaxonomyKind,
    id: number,
    input: QueryBooksInput,
    libraryId?: number,
  ): Promise<Paged<BookListItem>> {
    assertRange(id, 1, Number.MAX_SAFE_INTEGER, "id");
    if (libraryId != null)
      assertRange(libraryId, 1, Number.MAX_SAFE_INTEGER, "libraryId");
    return this.postBookQuery(
      `/${taxonomySegment(kind)}/${id}/books/query${optionsQuery({ libraryId })}`,
      queryBooksInputSchema.parse(input),
    );
  }

  // --- reading state (live, uncached) --------------------------------------

  /** Per-file reading progress for one book. */
  async getReadingProgress(bookId: number): Promise<ReadingProgress[]> {
    return this.getJson<ReadingProgress[]>(
      `/books/${bookId}/progress`,
      z.array(schemas.progressSchema),
    );
  }

  /**
   * Text, narration, Kobo and KOReader positions per file (GET /reading-progress):
   * every file of a book, including unread ones, or a single file. Exactly one of
   * bookId or fileId; BookOrbit answers both or neither with a 400.
   */
  async listReadingProgress(opts: {
    bookId?: number;
    fileId?: number;
  }): Promise<z.infer<typeof schemas.readingProgressListSchema>> {
    if ((opts.bookId == null) === (opts.fileId == null))
      throw new Error("Pass exactly one of bookId or fileId");
    if (opts.bookId != null)
      assertRange(opts.bookId, 1, Number.MAX_SAFE_INTEGER, "bookId");
    if (opts.fileId != null)
      assertRange(opts.fileId, 1, Number.MAX_SAFE_INTEGER, "fileId");
    return this.getJson(
      `/reading-progress${optionsQuery({ bookId: opts.bookId, fileId: opts.fileId })}`,
      schemas.readingProgressListSchema,
    );
  }

  /** Audiobook progress for one book (null when the book has no audio). */
  async getAudioProgress(bookId: number): Promise<unknown> {
    return this.getJson<unknown>(`/books/${bookId}/audio-progress`);
  }

  /** The books the user is currently reading, with progress (via the widget batch). */
  async listCurrentlyReading(): Promise<CurrentlyReading> {
    const data = await this.getBatchWidget("currently-reading");
    return this.validate<CurrentlyReading>(
      data,
      schemas.currentlyReadingSchema,
      "/dashboard/widgets/batch",
    );
  }

  /** A page of reading sessions for one book, plus aggregate stats. */
  async getReadingSessions(
    bookId: number,
    opts?: ReadingSessionOpts,
  ): Promise<ReadingSessionsPage> {
    return this.getJson(
      `/books/${bookId}/sessions${annotationQuery(opts)}`,
      schemas.sessionsPageSchema,
    );
  }

  /**
   * A page of the user's finished reads (GET /reading-history). BookOrbit pages by
   * offset/limit; the MCP's 1-based page and pageSize are translated both ways.
   */
  async getReadingHistory(opts: ReadingHistoryOpts = {}): Promise<
    z.infer<typeof schemas.readingHistoryPageSchema> & {
      page: number;
      pageSize: number;
    }
  > {
    const { page = 1, pageSize = 25, outcomes } = opts;
    assertRange(page, 1, Number.MAX_SAFE_INTEGER, "page");
    assertRange(pageSize, 1, 100, "pageSize");
    assertPeriod(opts);
    const body = await this.getJson<z.infer<typeof schemas.readingHistoryPageSchema>>(
      `/reading-history${optionsQuery({
        year: opts.year,
        quarter: opts.quarter,
        outcomes: outcomes?.length ? outcomes.join(",") : undefined,
        search: opts.search,
        libraryId: opts.libraryId,
        bookId: opts.bookId,
        sort: opts.sort,
        offset: (page - 1) * pageSize,
        limit: pageSize,
      })}`,
      schemas.readingHistoryPageSchema,
    );
    return {
      ...body,
      page: Math.floor(body.offset / body.limit) + 1,
      pageSize: body.limit,
    };
  }

  /** Totals, records and goal for a year, a quarter of it, or all time, in one library or all. */
  async getReadingHistorySummary(opts: ReadingHistorySummaryOpts = {}): Promise<unknown> {
    assertPeriod(opts);
    return this.getJson(
      `/reading-history/summary${optionsQuery({ year: opts.year, quarter: opts.quarter, libraryId: opts.libraryId })}`,
      schemas.readingHistorySummarySchema,
    );
  }

  /** A preview of one read's highlights (at most 3) and journal entries (at most 2). */
  async getReadingHistoryMarks(
    attemptId: number,
  ): Promise<z.infer<typeof schemas.readingHistoryMarksSchema>> {
    assertRange(attemptId, 1, Number.MAX_SAFE_INTEGER, "attemptId");
    return this.getJson(
      `/reading-history/${attemptId}/marks`,
      schemas.readingHistoryMarksSchema,
    );
  }

  /** Whole days of reading, in the order asked for; days with nothing are left out. */
  async getReadingTimeline(
    opts: ReadingTimelineOpts = {},
  ): Promise<z.infer<typeof schemas.readingTimelinePageSchema>> {
    const { limit = 7 } = opts;
    assertRange(limit, 1, 31, "limit");
    return this.getJson(
      `/reading-timeline/days${optionsQuery({
        ...timelineFilterParams(opts),
        cursor: opts.cursor,
        limit,
      })}`,
      schemas.readingTimelinePageSchema,
    );
  }

  /** One day (YYYY-MM-DD) with every sitting; `day` is null when nothing was recorded. */
  async getReadingTimelineDay(
    day: string,
    opts: ReadingTimelineFilter = {},
  ): Promise<z.infer<typeof schemas.readingTimelineDayResponseSchema>> {
    return this.getJson(
      `/reading-timeline/days/${encodeURIComponent(day)}${optionsQuery(timelineFilterParams(opts))}`,
      schemas.readingTimelineDayResponseSchema,
    );
  }

  // --- statistics & libraries (live, uncached) -----------------------------

  /** Library-wide totals. */
  async getLibraryOverview(): Promise<LibraryOverview> {
    return this.getJson<LibraryOverview>(`/statistics/library-overview`);
  }

  /** The user's personal reading totals. */
  async getUserStatisticsSummary(): Promise<UserStatisticsSummary> {
    return this.getJson<UserStatisticsSummary>(`/user-statistics/summary`);
  }

  /**
   * A metadata typeahead facet (authors/series/genres/…). `q` is a case- and
   * accent-insensitive "contains" match; an empty/whitespace `q` returns `[]`.
   * Body is passed through as-is (a bare `{ name }[]` or `{ id, name }[]` array).
   */
  async suggestMetadata(kind: MetadataFacetKind, q: string): Promise<unknown> {
    const params = new URLSearchParams({ q });
    return this.getJson<unknown>(`/metadata/${kind}?${params}`);
  }

  /** One library-wide statistic, optionally scoped to `libraryIds`. */
  async getLibraryStatistic(
    kind: LibraryStatKind,
    libraryIds?: number[],
  ): Promise<unknown> {
    const qs = statsParams(libraryIds).toString();
    return this.getJson<unknown>(`/statistics/${kind}${qs ? `?${qs}` : ""}`);
  }

  /** One personal reading statistic; `userStatRequest` refuses an input the kind does not take. */
  async getUserStatistic(
    kind: UserStatKind,
    { libraryIds, ...opts }: UserStatOptions & { libraryIds?: number[] } = {},
  ): Promise<unknown> {
    const { path, params } = userStatRequest(kind, opts);
    const query = statsParams(libraryIds);
    for (const [key, value] of params) query.set(key, value);
    const qs = query.toString();
    return this.getJson<unknown>(`/user-statistics/${path}${qs ? `?${qs}` : ""}`);
  }

  /**
   * One dashboard "headline card" widget (streak, goal, projection, …). Kinds whose
   * GET requires App Attest (since BookOrbit v3.7) go through the widget batch.
   */
  async getDashboardWidget(kind: DashboardWidgetKind): Promise<unknown> {
    if ((UNGUARDED_WIDGET_KINDS as readonly string[]).includes(kind))
      return this.getJson<unknown>(`/dashboard/widgets/${kind}`);
    return this.getBatchWidget(kind);
  }

  /** POST /dashboard/widgets/batch for one widget; a `failed` item is an error. */
  private async getBatchWidget(kind: BatchWidgetKind): Promise<unknown> {
    const path = "/dashboard/widgets/batch";
    const res = await this.authFetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ widgets: [kind] }),
    });
    const body = this.validate<z.infer<typeof schemas.widgetBatchSchema>>(
      await res.json(),
      schemas.widgetBatchSchema,
      path,
    );
    const item = body.items.find((entry) => entry.type === kind);
    if (!item)
      throw new BookOrbitError(
        `Invalid BookOrbit response from ${path}: no ${kind} item`,
        200,
        path,
      );
    if (item.failed)
      throw new BookOrbitError(
        `BookOrbit could not load the ${kind} widget (the batch item failed); try again later`,
        200,
        path,
      );
    return item.data;
  }

  /**
   * One curated dashboard book shelf (recently-added, want-to-read, up-next-in-
   * series, …). `smart-scope` requires `smartScopeId`. Returns a bare book-card array.
   */
  async getBookShelf(
    type: BookShelfType,
    opts?: { limit?: number; smartScopeId?: number },
  ): Promise<BookShelf> {
    const params = new URLSearchParams();
    if (opts?.limit != null) params.set("limit", String(opts.limit));
    if (opts?.smartScopeId != null) params.set("smartScopeId", String(opts.smartScopeId));
    const qs = params.toString();
    return this.getJson<BookShelf>(
      `/dashboard/scrollers/${type}${qs ? `?${qs}` : ""}`,
      schemas.shelfSchema,
    );
  }

  /** One collection's detail (companion to getCollectionBooks). */
  async getCollection(id: number): Promise<unknown> {
    return this.getJson<unknown>(`/collections/${id}`);
  }

  /** Search external providers for author-metadata candidates (bio enrichment). */
  async searchAuthorMetadata(
    q: string,
    opts?: { region?: string; limit?: number; providers?: string; fresh?: boolean },
  ): Promise<unknown> {
    const params = new URLSearchParams({ q });
    if (opts?.region != null) params.set("region", opts.region);
    if (opts?.limit != null) params.set("limit", String(opts.limit));
    if (opts?.providers != null) params.set("providers", opts.providers);
    if (opts?.fresh) params.set("cache", "refresh");
    return this.getJson<unknown>(`/authors/metadata/search?${params}`);
  }

  /** Fetch a raw image (cover/thumbnail) as bytes plus its content type. */
  async getImage(path: string): Promise<{ data: Buffer; contentType: string }> {
    const res = await this.authFetch(path, {}, this.limits.resource);
    return {
      data: Buffer.from(await res.arrayBuffer()),
      contentType: res.headers.get("content-type") ?? "application/octet-stream",
    };
  }

  /** A book's cover image (full-size or thumbnail). */
  async getBookCover(
    bookId: number,
    size: "full" | "thumbnail",
  ): Promise<{ data: Buffer; contentType: string }> {
    return this.getImage(
      `/books/${bookId}/${size === "thumbnail" ? "thumbnail" : "cover"}`,
    );
  }

  /** An author's image (full-size or thumbnail). */
  async getAuthorImage(
    authorId: number,
    size: "full" | "thumbnail",
  ): Promise<{ data: Buffer; contentType: string }> {
    return this.getImage(
      `/authors/${authorId}/${size === "thumbnail" ? "thumbnail" : "image"}`,
    );
  }

  /** All libraries (the raw per-library config blob). */
  async listLibraries(): Promise<Library[]> {
    return this.getJson<Library[]>(`/libraries`, z.array(schemas.librarySchema));
  }

  /** Book/size/format stats for one library. */
  async getLibraryStats(libraryId: number): Promise<LibraryStats> {
    return this.getJson<LibraryStats>(`/libraries/${libraryId}/stats`);
  }

  /**
   * Book and per-format counts for one library under an optional q/filter
   * (read-only POST /libraries/{id}/books/facets). Per-format counts ignore
   * root-level format rules; a book counts under every format it holds.
   */
  async getLibraryFacets(
    libraryId: number,
    input: LibraryFacetsInput = {},
  ): Promise<z.infer<typeof schemas.libraryFacetsSchema>> {
    assertRange(libraryId, 1, Number.MAX_SAFE_INTEGER, "libraryId");
    const body = libraryFacetsInputSchema.parse(input);
    const path = `/libraries/${libraryId}/books/facets`;
    const res = await this.authFetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return this.validate(await res.json(), schemas.libraryFacetsSchema, path);
  }

  // --- server info (live, uncached) ---------------------------------------

  /** BookOrbit version and capability flags (authenticated GET /app-info). */
  async getAppInfo(): Promise<{ version: string; features: string[] }> {
    const info = await this.getJson<z.infer<typeof schemas.appInfoSchema>>(
      "/app-info",
      schemas.appInfoSchema,
    );
    return { version: info.version, features: info.features ?? [] };
  }

  /** The authenticated user (for a key, its owner and the key's permissions). */
  async getCurrentUser(): Promise<{
    id: number;
    username: string;
    authenticationMethod: string | null;
    permissions: string[] | null;
  }> {
    const user = await this.getJson<z.infer<typeof schemas.currentUserSchema>>(
      "/auth/me",
      schemas.currentUserSchema,
    );
    return {
      id: user.id,
      username: user.username,
      authenticationMethod: user.authenticationMethod ?? null,
      permissions: user.permissions ?? null,
    };
  }

  /** Public GET /health, sent without credentials; a network failure throws. */
  async getHealth(): Promise<{ status: "up" } | { status: "down"; httpStatus: number }> {
    const res = await this.upstreamFetch("/health", {
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const body = (await res.json().catch(() => null)) as { status?: unknown } | null;
    return res.ok && body?.status === "ok"
      ? { status: "up" }
      : { status: "down", httpStatus: res.status };
  }

  // --- internals -----------------------------------------------------------

  private validate<T>(body: unknown, schema: z.ZodTypeAny, path: string): T {
    const result = schema.safeParse(body);
    if (!result.success) {
      const issues = result.error.issues
        .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
        .join("; ");
      throw new BookOrbitError(
        `Invalid BookOrbit response from ${path}: ${issues}`,
        200,
        path,
      );
    }
    return result.data as T;
  }

  private async getJson<T>(path: string, schema?: z.ZodTypeAny): Promise<T> {
    const res = await this.authFetch(path);
    const body: unknown = await res.json();
    return schema ? this.validate<T>(body, schema, path) : (body as T);
  }

  /** POST a validated BookQuery; MCP pages are 1-based, BookOrbit's are 0-based. */
  private async postBookQuery(
    path: string,
    opts: { page: number; size: number } & Record<string, unknown>,
  ): Promise<Paged<BookListItem>> {
    const { page, size, ...query } = opts;
    const res = await this.authFetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...query, pagination: { page: page - 1, size } }),
    });
    const body = this.validate<Paged<BookListItem>>(
      await res.json(),
      schemas.pagedSchema(schemas.bookCardSchema),
      path,
    );
    return { ...body, page: body.page + 1 };
  }

  private async getPage<T>(path: string, item: z.ZodTypeAny): Promise<Paged<T>> {
    const body = await this.getJson<Paged<T>>(path, schemas.pagedSchema(item));
    return { ...body, page: body.page + 1 };
  }

  private async ensureAuthentication(): Promise<void> {
    if (this.authMode === "api_key" || this.authMode === "token") return;
    if (!this.canReauthenticate)
      throw new BookOrbitError(
        "Configure BOOKORBIT_API_KEY, BOOKORBIT_USERNAME and BOOKORBIT_PASSWORD, or BOOKORBIT_TOKEN.",
        401,
        "/auth/login",
      );
    if (!this.accessToken || this.accessTokenExpiresAt <= Date.now()) {
      await this.authenticate();
      if (this.accessTokenExpiresAt <= Date.now()) await this.authenticate();
    }
  }

  /** One shared authentication operation protects rotating refresh tokens. */
  private authenticate(failedToken?: string | null): Promise<void> {
    if (failedToken && this.accessToken !== failedToken) return Promise.resolve();
    if (!this.authInFlight) {
      this.authInFlight = (async () => {
        if (this.authMode === "sso") return this.refreshSession();
        if (this.refreshToken) {
          try {
            await this.refresh();
            return;
          } catch (error) {
            if (!(error instanceof BookOrbitError) || error.status !== 401) throw error;
          }
        }
        await this.login();
      })().finally(() => {
        this.authInFlight = null;
      });
    }
    return this.authInFlight;
  }

  private async authFetch(
    path: string,
    init: RequestInit = {},
    maxBytes = this.limits.json,
    timeoutMs = REQUEST_TIMEOUT_MS,
  ): Promise<Response> {
    await this.ensureAuthentication().catch(markAuthFailure);
    const token = this.accessToken;
    let res = await this.send(path, init, maxBytes, timeoutMs);
    if (res.status === 401 && this.canReauthenticate) {
      await this.authenticate(token).catch(markAuthFailure);
      res = await this.send(path, init, maxBytes, timeoutMs);
    }
    if (!res.ok) {
      const error = await this.extractError(res, path);
      if (res.status === 401 && this.authMode === "api_key")
        throw this.apiKeyError(error);
      if (res.status === 401 && this.authMode === "sso")
        throw new BookOrbitError(
          `${error.message}. BookOrbit did not accept the SSO session; run bookorbit-mcp login again.`,
          error.status,
          path,
          error.errorCode,
          error.retryAfterSeconds,
        );
      if (res.status === 401 && this.authMode === "token")
        throw new BookOrbitError(
          `${error.message}. Replace BOOKORBIT_TOKEN or configure BOOKORBIT_USERNAME and BOOKORBIT_PASSWORD for automatic refresh.`,
          error.status,
          path,
          error.errorCode,
          error.retryAfterSeconds,
        );
      throw error;
    }
    return res;
  }

  /**
   * Send one write. Authentication happens first, so a login failure is not
   * mistaken for a sent write. A 4xx means BookOrbit refused the request, and a
   * connection that never opened (`neverSent`) means it was not sent; a 5xx, a
   * timeout or any other network failure leaves the outcome unknown. Never retried.
   */
  private sendWrite(
    path: string,
    method: "POST" | "PATCH" | "DELETE",
    body: unknown,
    what: string,
  ): Promise<Response> {
    return this.sendWriteRequest(
      path,
      body === undefined
        ? { method }
        : {
            method,
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          },
      what,
    );
  }

  private async sendWriteRequest(
    path: string,
    init: RequestInit,
    what: string,
    timeoutMs = REQUEST_TIMEOUT_MS,
  ): Promise<Response> {
    try {
      await this.ensureAuthentication();
    } catch (error) {
      if (error instanceof UpstreamNetworkError)
        throw new WriteNotSentError(
          notSentMessage(
            what,
            `signing in to BookOrbit failed first (${error.message})`,
            error,
          ),
          { cause: error },
        );
      throw error;
    }
    try {
      return await this.authFetch(path, init, this.limits.json, timeoutMs);
    } catch (error) {
      if (typeof error === "object" && error !== null && authFailures.has(error))
        throw new WriteNotSentError(
          `${what[0].toUpperCase()}${what.slice(1)} was not applied: authentication failed before BookOrbit accepted it (${authFailureDetail(error)}).`,
          { cause: error },
        );
      if (error instanceof Error && neverSentErrors.has(error))
        throw new WriteNotSentError(notSentMessage(what, error.message), {
          cause: error,
        });
      // A 401 then a re-sign-in may come first, but BookOrbit refused that attempt.
      if (error instanceof UpstreamNetworkError && neverSent(error))
        throw new WriteNotSentError(
          notSentMessage(what, `BookOrbit could not be reached (${error.message})`),
          { cause: error },
        );
      if (error instanceof BookOrbitError && error.status < 500) throw error;
      throw new WriteNotConfirmedError(
        `Could not confirm ${what}; BookOrbit may or may not have applied it (${writeFailureDetail(error)}).`,
        { cause: error },
      );
    }
  }

  /**
   * One request, retried once after a short delay on 502/503/504 or a network
   * error when `isRetryableRequest` allows it. Each attempt has its own timeout.
   */
  private async send(
    path: string,
    init: RequestInit,
    maxBytes: number,
    timeoutMs: number,
  ): Promise<Response> {
    const method = (init.method ?? "GET").toUpperCase();
    if (!isRetryableRequest(method, path))
      return this.rawFetch(path, init, maxBytes, timeoutMs);
    try {
      const res = await this.rawFetch(path, init, maxBytes, timeoutMs);
      if (!RETRY_STATUSES.has(res.status)) return res;
      await res.body?.cancel().catch(() => undefined);
    } catch (error) {
      if (!isTransientFailure(error, method)) throw error;
    }
    await new Promise((resolve) =>
      setTimeout(resolve, this.config.retryDelayMs ?? RETRY_DELAY_MS),
    );
    return this.rawFetch(path, init, maxBytes, timeoutMs);
  }

  private rawFetch(
    path: string,
    init: RequestInit,
    maxBytes: number,
    timeoutMs: number,
  ): Promise<Response> {
    const headers = new Headers(init.headers);
    if (this.accessToken) {
      // Headers.set would throw an error that quotes the whole value, token included.
      if (!isHeaderSafe(this.accessToken))
        return Promise.reject(
          markNeverSent(
            new Error(
              "The BookOrbit credential cannot be sent in an HTTP header (it holds a line break, " +
                "space, control character or non-ASCII character), so nothing was sent; " +
                "check BOOKORBIT_TOKEN or BOOKORBIT_API_KEY.",
            ),
          ),
        );
      headers.set("Authorization", `Bearer ${this.accessToken}`);
    }
    return this.upstreamFetch(
      path,
      { ...init, headers, signal: AbortSignal.timeout(timeoutMs) },
      maxBytes,
      timeoutMs,
    );
  }

  /**
   * Every request to BookOrbit goes through here: redirects are refused (so a
   * bearer token or password never follows a Location header) and the body
   * is size-limited while it is read.
   */
  private async upstreamFetch(
    path: string,
    init: RequestInit,
    maxBytes = this.limits.json,
    timeoutMs = REQUEST_TIMEOUT_MS,
  ): Promise<Response> {
    const route = path.split("?")[0];
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.apiBase}${path}`, {
        ...init,
        redirect: "error",
      });
    } catch (error) {
      if (isRedirectFailure(error)) throw new UpstreamRedirectError(route);
      if (
        error instanceof TypeError ||
        (error as { name?: unknown } | null)?.name === "TimeoutError"
      ) {
        const failure = new UpstreamNetworkError(
          (init.method ?? "GET").toUpperCase(),
          route,
          error,
          timeoutMs,
        );
        // One line per failed attempt; never headers, bodies or the query.
        console.error(
          `bookorbit-mcp: ${failure.method} ${route} got no response from BookOrbit (${failure.detail || redactNetworkMessage((error as Error).message)}).`,
        );
        throw failure;
      }
      throw error;
    }
    if (res.status >= 300 && res.status < 400 && res.status !== 304) {
      await res.body?.cancel().catch(() => undefined);
      throw new UpstreamRedirectError(route);
    }
    return limitBody(res, route, maxBytes);
  }

  private async authRequest(path: string, body: unknown): Promise<void> {
    const res = await this.upstreamFetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!res.ok) {
      const error = await this.extractError(res, path);
      if (path === "/auth/login" && error.errorCode === "password_auth_disabled") {
        throw this.loginDisabledError(error);
      }
      if (path === "/auth/login" && res.status === 403) {
        const options = await this.upstreamFetch("/auth/login-options", {
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        if (options.ok) {
          const parsed = z
            .object({ passwordLoginEnabled: z.boolean() })
            .passthrough()
            .safeParse(await options.json());
          if (parsed.success && !parsed.data.passwordLoginEnabled)
            throw this.loginDisabledError(error);
        }
      }
      throw error;
    }
    const credentials = this.validate<z.infer<typeof schemas.nativeCredentialsSchema>>(
      await res.json(),
      schemas.nativeCredentialsSchema,
      path,
    );
    if (path === "/auth/login" && !credentials.user)
      throw new BookOrbitError(
        "Invalid BookOrbit response from /auth/login: user is required",
        200,
        path,
      );
    this.accessToken = credentials.accessToken;
    this.refreshToken = credentials.refreshToken;
    this.accessTokenExpiresAt = Date.parse(credentials.accessTokenExpiresAt);
    this.refreshTokenExpiresAt = Date.parse(credentials.refreshTokenExpiresAt);
    this.sessionId = credentials.sessionId;
    if (credentials.user) this.sessionUser = credentials.user;
  }

  /** A key is never re-authenticated: a 401 means the key itself must change. */
  private apiKeyError(error: BookOrbitError): BookOrbitError {
    const remedy =
      error.errorCode === "API_KEYS_DISABLED"
        ? "API keys are turned off on this BookOrbit server; ask an admin to allow them, or configure BOOKORBIT_USERNAME and BOOKORBIT_PASSWORD."
        : "The API key is invalid, expired or revoked (or its owner lost the api_keys permission); create a new key in BookOrbit and replace BOOKORBIT_API_KEY.";
    return new BookOrbitError(
      `${error.message}. ${remedy}`,
      error.status,
      error.path,
      error.errorCode,
      error.retryAfterSeconds,
    );
  }

  private loginDisabledError(error: BookOrbitError): BookOrbitError {
    return new BookOrbitError(
      `${error.message}. Password login is disabled on this server; enable password login, configure a BookOrbit API key with BOOKORBIT_API_KEY, or configure an existing native session token with BOOKORBIT_TOKEN.`,
      error.status,
      error.path,
      error.errorCode,
      error.retryAfterSeconds,
    );
  }

  /**
   * Password login. A rejected login (401/403/429) is remembered for a cooldown
   * (Retry-After for a 429, otherwise ~60 s) and fails fast until then, so
   * repeated tool calls with a bad password can't trip BookOrbit's account lockout.
   */
  private async login(): Promise<void> {
    const failure = this.loginFailure;
    if (failure && Date.now() < failure.until) {
      const seconds = Math.ceil((failure.until - Date.now()) / 1000);
      throw new BookOrbitError(
        `${failure.error.message}. Not retrying the login for ${seconds} s, to avoid locking the BookOrbit account; check BOOKORBIT_USERNAME and BOOKORBIT_PASSWORD (or use BOOKORBIT_API_KEY)`,
        failure.error.status,
        "/auth/login",
        failure.error.errorCode,
        failure.error.retryAfterSeconds,
      );
    }
    try {
      await this.authRequest("/auth/login", {
        username: this.config.username,
        password: this.config.password,
        clientKind: "native",
        deviceLabel: "bookorbit-mcp",
      });
      this.loginFailure = undefined;
    } catch (error) {
      if (error instanceof BookOrbitError && [401, 403, 429].includes(error.status)) {
        const cooldownMs =
          error.status === 429 && error.retryAfterSeconds
            ? error.retryAfterSeconds * 1000
            : (this.config.loginCooldownMs ?? LOGIN_COOLDOWN_MS);
        this.loginFailure = { error, until: Date.now() + cooldownMs };
      }
      throw error;
    }
  }

  private refresh(): Promise<void> {
    return this.authRequest("/auth/refresh", { refreshToken: this.refreshToken });
  }

  /** Load a stored SSO session's tokens and identity. */
  private applySession(session: StoredSession): void {
    if (this.session && this.session.userId !== session.userId)
      this.identityInFlight = null;
    this.session = session;
    this.accessToken = session.accessToken;
    this.accessTokenExpiresAt = Date.parse(session.accessTokenExpiresAt);
    this.refreshToken = session.refreshToken;
    this.refreshTokenExpiresAt = Date.parse(session.refreshTokenExpiresAt);
    this.sessionId = session.sessionId;
    this.sessionUser = { id: session.userId };
    this.sessionFailure = undefined;
  }

  /**
   * Adopt the session file when it holds a newer session than ours: a
   * rotation saved by another process using the same file, or a new
   * `bookorbit-mcp login`. BookOrbit revokes the whole session when a rotated
   * refresh token is reused after its grace period, so a stale token must
   * never be presented when a newer one is on disk.
   */
  private async adoptStoredSession(): Promise<boolean> {
    const state = await this.sessionStore!.read();
    if (state.status !== "ok") return false;
    const stored = state.session;
    if (
      stored.rejectedAt ||
      stored.baseUrl !== this.normalizedBaseUrl ||
      stored.refreshToken === this.refreshToken ||
      Date.parse(stored.savedAt) <= Date.parse(this.session!.savedAt)
    )
      return false;
    this.applySession(stored);
    return true;
  }

  /**
   * SSO refresh, inside the shared authentication operation: adopt a newer
   * session from disk, otherwise rotate the refresh token and save the result
   * before any caller uses it. A refresh token that BookOrbit rejected (401)
   * or that has expired is remembered and never sent again; only a new
   * session on disk (`bookorbit-mcp login`) clears that. With a username and
   * password configured, either one falls back to the password instead. Any
   * other refusal, such as a 403 from a proxy in front of BookOrbit, is
   * returned as is: the session may still be valid, so it is kept and tried
   * again on the next call.
   */
  private async refreshSession(): Promise<void> {
    if ((await this.adoptStoredSession()) && this.accessTokenExpiresAt > Date.now())
      return;
    if (this.sessionFailure) throw this.sessionFailure;
    const canFallBack = Boolean(this.config.username && this.config.password);
    if (this.refreshTokenExpiresAt <= Date.now()) {
      this.sessionFailure = this.sessionError("its refresh token has expired");
      if (canFallBack) return this.fallBackToPassword("expired");
      throw this.sessionFailure;
    }
    try {
      await this.refresh();
    } catch (error) {
      if (error instanceof BookOrbitError && error.status === 401) {
        this.sessionFailure = this.sessionError(
          `BookOrbit rejected its refresh token: ${error.message}`,
        );
        if (canFallBack) return this.fallBackToPassword("rejected");
        throw this.sessionFailure;
      }
      throw error;
    }
    await this.saveSession();
  }

  /**
   * The SSO session is unusable (BookOrbit rejected its refresh token, or the
   * token expired) and a username and password are configured: drop the
   * session and log in with the password (cooldown included) for the rest of
   * this process. The file is kept. A rejected one is marked so a restart
   * prefers the password too; an expired one needs no mark, because startup
   * already skips it. One stderr line names its path, never its contents.
   */
  private async fallBackToPassword(reason: "rejected" | "expired"): Promise<void> {
    const rejected = this.refreshToken;
    const path = this.sessionStore!.path;
    this.session = undefined;
    this.accessToken = null;
    this.refreshToken = null;
    this.accessTokenExpiresAt = 0;
    this.refreshTokenExpiresAt = 0;
    this.sessionId = null;
    // The password may belong to another account: re-resolve the cache namespace.
    this.sessionUser = null;
    this.identityInFlight = null;
    if (reason === "rejected") await this.markSessionRejected(rejected);
    console.error(
      (reason === "rejected"
        ? `bookorbit-mcp: BookOrbit rejected the SSO session in ${path}; using `
        : `bookorbit-mcp: the SSO session in ${path} has expired; using `) +
        "BOOKORBIT_USERNAME and BOOKORBIT_PASSWORD instead, now and after restarts. " +
        "To use SSO again, run bookorbit-mcp login again or remove the file.",
    );
    await this.login();
  }

  /** Mark the file rejected, unless it now holds another session (a new login). */
  private async markSessionRejected(refreshToken: string | null): Promise<void> {
    try {
      const state = await this.sessionStore!.read();
      if (state.status !== "ok" || state.session.refreshToken !== refreshToken) return;
      await this.sessionStore!.save({
        ...state.session,
        rejectedAt: new Date().toISOString(),
      });
    } catch {
      // Best effort: without the mark, a restart tries the session once more.
    }
  }

  private sessionError(detail: string): BookOrbitError {
    return new BookOrbitError(
      `The SSO session was revoked or expired (${detail}). Run bookorbit-mcp login again; ` +
        "in the container: docker exec -it <container> node dist/login.js.",
      401,
      "/auth/refresh",
    );
  }

  /** Persist the rotated tokens; a failed write is reported, never with a secret. */
  private async saveSession(): Promise<void> {
    const previous = this.session!;
    const savedAt = new Date(
      Math.max(Date.now(), Date.parse(previous.savedAt) + 1),
    ).toISOString();
    const session: StoredSession = {
      ...previous,
      sessionId: this.sessionId ?? previous.sessionId,
      accessToken: this.accessToken!,
      accessTokenExpiresAt: new Date(this.accessTokenExpiresAt).toISOString(),
      refreshToken: this.refreshToken!,
      refreshTokenExpiresAt: new Date(this.refreshTokenExpiresAt).toISOString(),
      savedAt,
    };
    this.session = session;
    try {
      await this.sessionStore!.save(session);
    } catch (error) {
      console.error(
        `bookorbit-mcp: could not save the rotated SSO session to ${this.sessionStore!.path} ` +
          `(${(error as NodeJS.ErrnoException).code ?? (error as Error).message}); ` +
          "it stays valid in memory, but after a restart run bookorbit-mcp login again.",
      );
    }
  }

  private async extractError(res: Response, path: string): Promise<BookOrbitError> {
    let message = `${res.status} ${res.statusText}`;
    let errorCode: string | undefined;
    let retryAfterSeconds: number | undefined;
    let errorMeta: Record<string, string | number> | undefined;
    const raw = await res.text();
    try {
      const parsed = z
        .object({
          message: z.union([z.string(), z.array(z.string())]).optional(),
          errorCode: z.string().optional(),
          retryAfterSeconds: z.number().optional(),
          errorMeta: z
            .record(z.union([z.string(), z.number()]))
            .optional()
            .catch(undefined),
        })
        .passthrough()
        .parse(JSON.parse(raw));
      if (parsed.message)
        message = Array.isArray(parsed.message)
          ? parsed.message.join("; ")
          : parsed.message;
      errorCode = parsed.errorCode;
      retryAfterSeconds = parsed.retryAfterSeconds;
      errorMeta = parsed.errorMeta;
    } catch {
      /* Non-JSON HTTP errors still retain status and path. */
    }
    if (retryAfterSeconds == null) {
      const header = Number(res.headers.get("retry-after"));
      if (Number.isInteger(header) && header > 0) retryAfterSeconds = header;
    }
    if (errorCode) message += ` (${errorCode})`;
    if (retryAfterSeconds != null)
      message += `; retry after ${retryAfterSeconds} seconds`;
    return new BookOrbitError(
      message,
      res.status,
      path,
      errorCode,
      retryAfterSeconds,
      errorMeta,
    );
  }
}

/** The request filters shared by the list and its view counts. */
function requestFilters(opts: Pick<MyBookRequestsInput, "q" | "status" | "mediaKind">) {
  return { q: opts.q, status: opts.status, mediaKind: opts.mediaKind };
}

function taxonomySegment(kind: TaxonomyKind): "genres" | "tags" {
  return kind === "genre" ? "genres" : "tags";
}

function assertRange(value: number, min: number, max: number, name: string): void {
  if (!Number.isInteger(value) || value < min || value > max)
    throw new Error(`${name} must be an integer from ${min} to ${max}`);
}

/** The query parameters both reading timeline routes take. */
const timelineFilterParams = (opts: ReadingTimelineFilter) => ({
  libraryId: opts.libraryId,
  search: opts.search,
  bookId: opts.bookId,
  medium: opts.medium,
  device: opts.device,
  order: opts.order,
});

/** BookOrbit answers a quarter without a year with a 400; refuse it before sending. */
function assertPeriod(period: ReadingPeriod): void {
  if (period.quarter != null && period.year == null)
    throw new Error("quarter requires year");
}

function optionsQuery(opts?: object): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(opts ?? {}))
    if (value != null) params.set(key, String(value));
  const qs = params.toString();
  return qs ? `?${qs}` : "";
}

function annotationQuery(opts?: object & { page?: number; pageSize?: number }): string {
  const page = opts?.page ?? 1;
  const pageSize = opts?.pageSize ?? 25;
  assertRange(page, 1, Number.MAX_SAFE_INTEGER, "page");
  assertRange(pageSize, 1, 100, "pageSize");
  return optionsQuery(Object.assign({ page, pageSize }, opts, { page, pageSize }));
}

function fileQuery(fileId?: number): string {
  if (fileId == null) return "";
  assertRange(fileId, 1, Number.MAX_SAFE_INTEGER, "fileId");
  return `?fileId=${fileId}`;
}

function pageParams(opts?: PageOpts): URLSearchParams {
  const page = opts?.page ?? 1;
  assertRange(page, 1, Number.MAX_SAFE_INTEGER, "page");
  if (opts?.size != null) assertRange(opts.size, 1, 100, "size");
  const params = new URLSearchParams({ page: String(page - 1) });
  for (const [key, value] of Object.entries(opts ?? {}))
    if (key !== "page" && value != null) params.set(key, String(value));
  return params;
}

function pageQuery(opts?: PageOpts): string {
  return `?${pageParams(opts)}`;
}

function statsParams(libraryIds?: number[]): URLSearchParams {
  const params = new URLSearchParams();
  for (const id of libraryIds ?? []) params.append("libraryIds", String(id));
  return params;
}
