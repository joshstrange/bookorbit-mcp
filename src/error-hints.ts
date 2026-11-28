import {
  TLS_CERTIFICATE_CODES,
  type BookOrbitError,
  type UpstreamNetworkError,
} from "./bookorbit-client.js";

const APP_ATTEST_HINT =
  "This BookOrbit route requires App Attest, which only the iOS/Android apps can provide; no MCP credential can call it, so use the BookOrbit app for this data.";

/** One-line remediation per BookOrbit `errorCode` (strings checked against v3.10.0). */
const CODE_HINTS: Record<string, string> = {
  APP_ATTEST_REQUIRED: APP_ATTEST_HINT,
  APP_ATTEST_INVALID: APP_ATTEST_HINT,
  APP_ATTEST_KEY_UNKNOWN: APP_ATTEST_HINT,
  API_KEY_ROUTE_FORBIDDEN:
    "API keys cannot call this route (it needs a signed-in session or App Attest); configure BOOKORBIT_USERNAME and BOOKORBIT_PASSWORD instead of BOOKORBIT_API_KEY to use this tool.",
  API_KEY_READ_ONLY:
    "BOOKORBIT_API_KEY is a read-only key and this tool calls a BookOrbit write route (or a POST not marked read-safe); create a key with write access, or use password login.",
  SUBMIT_DESTINATION_REQUIRED:
    "Pass targetLibraryId (a library from list_libraries) because the request has no default destination.",
  SUBMIT_LIBRARY_FORBIDDEN:
    "Pass a targetLibraryId you can reach; list_libraries shows the accessible libraries.",
  SUBMIT_TARGET_BOOK_HAS_MEDIUM:
    "That book already has an ebook file (any EPUB, MOBI, AZW, FB2, PDF, DjVu or comic counts), so targetBookId cannot add one; omit targetBookId to request a separate book.",
  SUBMIT_TARGET_BOOK_NOT_FOUND:
    "targetBookId must be a present book in a library you can reach; check it with get_book, or omit it.",
  READING_DATES_INVALID_ORDER:
    "The finish date fell before the start date (possibly an existing read's startedAt); pass both startedAt and finishedAt, after checking get_reading_attempts.",
  READING_DATE_STARTED_IN_FUTURE:
    "startedAt cannot be after today in the user's BookOrbit timezone; pass an earlier date or omit it.",
  READING_DATE_FINISHED_IN_FUTURE:
    "finishedAt cannot be after today in the user's BookOrbit timezone; pass an earlier date or omit it.",
  READING_DATES_STATUS_CONFLICT:
    "finishedAt goes only with read, skimmed or abandoned, and unread or want_to_read take no dates.",
  SUBMIT_DEFAULT_LIBRARY_UNREACHABLE:
    "The default destination is not reachable for this account; pass targetLibraryId from list_libraries.",
};

/** Credential remedies; skipped when the client already appended one to the message. */
const API_KEYS_DISABLED_HINT =
  "API keys are turned off on this BookOrbit server; ask an admin to allow them, or configure BOOKORBIT_USERNAME and BOOKORBIT_PASSWORD.";
const INVALID_KEY_HINT =
  "The API key is invalid, expired or revoked; create a new key in BookOrbit and replace BOOKORBIT_API_KEY.";

/** 404 on a path whose leading segment and numeric id identify the resource. */
const NOT_FOUND_HINTS: Array<[RegExp, string]> = [
  [
    /^\/epub\/\d+/,
    "Use get_book to check the bookId and its EPUB fileId values; search_books, search_library or query_books find valid book IDs.",
  ],
  [
    /^\/books\/\d+/,
    "Use search_books, search_library or query_books to find valid book IDs.",
  ],
  [
    /^\/collections\/\d+/,
    "The collection was not found or already deleted; list_collections lists valid collection IDs.",
  ],
  [/^\/smart-scopes\/\d+/, "Use list_smart_scopes to find valid smart scope IDs."],
  [/^\/series\/\d+/, "Use list_series or search_library to find valid series IDs."],
  [/^\/authors\/\d+/, "Use list_authors or search_library to find valid author IDs."],
  [/^\/libraries\/\d+/, "Use list_libraries to find valid library IDs."],
  [
    /^\/genres\/\d+/,
    "Use list_genres (kind genre) or get_book's genreRefs to find valid genre IDs.",
  ],
  [
    /^\/tags\/\d+/,
    "Use list_genres (kind tag) or get_book's tagRefs to find valid tag IDs.",
  ],
  [/^\/book-requests\/\d+/, "Use list_my_book_requests to find your request IDs."],
  [
    /^\/reading-progress$/,
    "Check the bookId with search_books, or take a fileId from get_book.",
  ],
  [/^\/reading-history\/\d+/, "Use get_reading_history to find valid attemptId values."],
];

/** A one-line, actionable hint for a known BookOrbit failure, or undefined. */
export function remediationHint(error: BookOrbitError): string | undefined {
  const path = error.path.split("?")[0];
  const alreadyExplained = error.message.includes("BOOKORBIT_");

  if (error.errorCode === "BOOK_MERGED") {
    const target = error.errorMeta?.targetBookId;
    return target != null
      ? `This book was merged into another; use bookId ${target} instead.`
      : "This book was merged into another; find the surviving book with search_books.";
  }
  if (error.errorCode === "API_KEYS_DISABLED")
    return alreadyExplained ? undefined : API_KEYS_DISABLED_HINT;
  if (error.errorCode && CODE_HINTS[error.errorCode]) return CODE_HINTS[error.errorCode];

  if (error.status === 429 && /invalid API keys/i.test(error.message))
    return "Too many rejected API keys from this address; fix BOOKORBIT_API_KEY and wait a minute before retrying.";
  if (error.status === 401 && /Invalid API key/i.test(error.message))
    return alreadyExplained ? undefined : INVALID_KEY_HINT;

  if (error.status === 403) {
    const permission = /Missing permission: ([a-z_]+(?: or [a-z_]+)*)/.exec(
      error.message,
    )?.[1];
    if (permission === "library_edit_metadata" && path === "/books/bulk-set-rating")
      return "BookOrbit requires the library_edit_metadata permission to set ratings, even though a rating is personal (per-user); ask an admin to grant it (an API key must also be granted it).";
    if (permission)
      return `The account lacks the BookOrbit permission ${permission}; ask an admin to grant it (an API key must also be granted it).`;
    if (/Cannot modify this collection/i.test(error.message))
      return "Only the collection's owner (or a superuser) can change it; another user's public collection is read-only. list_collections lists the collections you own.";
    if (/No access to this collection/i.test(error.message))
      return "That collection is private to another user; list_collections lists yours.";
    if (/Demo-restricted account/i.test(error.message))
      return "This BookOrbit account is demo-restricted and cannot make bulk edits; use a regular account.";
    if (/No (library access|access to this library)/i.test(error.message))
      return "This account or API key cannot reach that library; list_libraries shows the accessible ones.";
  }

  if (
    error.status === 409 &&
    /collection with this name already exists/i.test(error.message)
  )
    return "You already have a collection with exactly this name (names are case-sensitive); list_collections shows it, or choose another name. After an unconfirmed create, this means the first create succeeded.";
  if (error.status === 404 && /One or more books were not found/i.test(error.message))
    return "At least one bookId does not exist; check the IDs with get_book, search_books or query_books.";
  if (
    error.status === 404 &&
    /^\/books\/\d+\/annotations\/\d+$/.test(path) &&
    /Annotation \d+ not found/i.test(error.message)
  )
    return "The annotation was not found or already deleted (deleted annotations sit in BookOrbit's trash); get_annotations lists the book's annotations.";
  if (error.status === 404)
    return NOT_FOUND_HINTS.find(([pattern]) => pattern.test(path))?.[1];
  return undefined;
}

const DROPPED =
  "The connection to BookOrbit was closed before a response arrived: either BookOrbit restarted or crashed while handling the request (during an update, say), or an idle connection had already been dropped by BookOrbit or a network hop (NAT, proxy, Docker networking).";
const UNREACHABLE =
  "BookOrbit's host did not answer the connection; check that it is up and reachable from where this server runs (firewall, VPN, Docker network).";
const NETWORK_HINTS: Record<string, string> = {
  ECONNRESET: DROPPED,
  EPIPE: DROPPED,
  ECONNABORTED: DROPPED,
  UND_ERR_SOCKET: DROPPED,
  UND_ERR_CLOSED: DROPPED,
  ECONNREFUSED:
    "Nothing accepted the connection at BOOKORBIT_URL: BookOrbit is not running there, or is restarting (during an update, say); check that it is up and that the host and port are right.",
  ENOTFOUND:
    "The host name in BOOKORBIT_URL did not resolve; check the name and this machine's DNS.",
  EAI_AGAIN:
    "The host name in BOOKORBIT_URL did not resolve (DNS lookup failed); check this machine's DNS.",
  ETIMEDOUT: UNREACHABLE,
  UND_ERR_CONNECT_TIMEOUT: UNREACHABLE,
  EHOSTUNREACH: UNREACHABLE,
  ENETUNREACH: UNREACHABLE,
  EHOSTDOWN: UNREACHABLE,
};

/** A one-line hint for a request that got no response, by its cause code. */
export function networkHint(error: UpstreamNetworkError): string {
  if (error.timedOut)
    return "BookOrbit did not answer within 30 s; check that it is running and not overloaded.";
  const hint = NETWORK_HINTS[error.detail];
  if (hint) return hint;
  if (TLS_CERTIFICATE_CODES.has(error.detail) || /CERT|SSL|TLS/.test(error.detail))
    return "BookOrbit's TLS certificate was not accepted; check the host name in BOOKORBIT_URL, or let Node trust the certificate (NODE_EXTRA_CA_CERTS).";
  return "Check that BookOrbit is reachable at BOOKORBIT_URL from where this server runs.";
}
