/**
 * Whether a credential can be sent as an HTTP header value as is: visible
 * ASCII only (0x21-0x7E), so no CR, LF, NUL or other control character, no
 * space or tab, and nothing outside ASCII. Node's Headers rejects some of
 * those with an error that quotes the whole value, the bearer token included.
 */
export function isHeaderSafe(value: string): boolean {
  return /^[\x21-\x7E]+$/.test(value);
}

/**
 * Remove credentials from an error message before it reaches tool text or
 * stderr: the value a Headers validation error quotes, everything after
 * `Bearer` or `Basic` and a credential, BookOrbit API keys and JWTs.
 */
export function redactCredentials(text: string): string {
  return text
    .replace(
      /: "[\s\S]*" is an invalid header (value|name)/g,
      ': "[redacted]" is an invalid header $1',
    )
    .replace(/\b(Bearer|Basic)\s+(?=\S{8})[\s\S]*/gi, "$1 [redacted]")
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
