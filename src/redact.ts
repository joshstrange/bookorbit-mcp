/**
 * Whether a credential can be sent as an HTTP header value as is: visible
 * ASCII only (0x21-0x7E), so no CR, LF, NUL or other control character, no
 * space or tab, and nothing outside ASCII. Node's Headers rejects some of
 * those with an error that quotes the whole value, the bearer token included.
 */
export function isHeaderSafe(value: string): boolean {
  return /^[\x21-\x7E]+$/.test(value);
}

/** Longest error message shown or logged; longer ones are cut before redaction. */
export const MAX_ERROR_MESSAGE_CHARS = 4096;

/** Cut `text` to `MAX_ERROR_MESSAGE_CHARS`, saying so. */
export function truncateMessage(text: string): string {
  return text.length <= MAX_ERROR_MESSAGE_CHARS
    ? text
    : `${text.slice(0, MAX_ERROR_MESSAGE_CHARS)}… [truncated, ${text.length} characters]`;
}

/**
 * Remove credentials from an error message before it reaches tool text or
 * stderr. Every pattern here is linear: no nested or overlapping quantifiers.
 * - A Headers validation error ("… is an invalid header value/name") quotes
 *   the whole value, which may itself contain quotes, so the message is
 *   replaced outright rather than parsed.
 * - After `Bearer` or `Basic`, one credential-shaped word (16+ token
 *   characters) is replaced, so ordinary words such as "Basic Training" stay.
 * - BookOrbit API keys and JWTs are replaced wherever they appear.
 */
export function redactCredentials(text: string): string {
  const message = truncateMessage(text);
  const header = /is an invalid header (value|name)/.exec(message);
  if (header)
    return `A request header ${header[1]} was invalid, so the request was not sent (the value is not shown).`;
  return message
    .replace(/\b(Bearer|Basic)(\s+)[A-Za-z0-9._~+/=-]{16,}/gi, "$1$2[redacted]")
    .replace(/\bbok_[0-9A-Za-z]+/g, "bok_[redacted]")
    .replace(/\beyJ[\w-]*\.[\w.-]*/g, "[redacted]");
}

/**
 * A raw message from a failed fetch (one with no cause code), safe to log and
 * show: credentials removed, a query string cut off, and any long run of
 * letters and digits (a token, say) replaced.
 */
export function redactNetworkMessage(text: string): string {
  return redactCredentials(text)
    .replace(/\?[^\s"']*/g, "?[query removed]")
    .replace(/[A-Za-z0-9_+=-]{32,}/g, (run) => (/\d/.test(run) ? "[redacted]" : run));
}
