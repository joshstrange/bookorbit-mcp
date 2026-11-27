import type { BookOrbitClient } from "./bookorbit-client.js";
import { createHash } from "node:crypto";
import type { BookCache, CacheIdentity, CachedBook } from "./cache.js";
import { resolveSections } from "./epub-structure.js";
import { htmlToText } from "./html-to-text.js";
import type { BookDetail, BookFile, ParsedBook, SectionWithSize } from "./types.js";

export interface SearchHit {
  sectionIndex: number;
  label: string;
  /** The section's EPUB locators; the search tool returns them only on request. */
  spineHref: string;
  startAnchor: string | null;
  endAnchor: string | null;
  snippet: string;
  charOffset: number;
  approxBookPercent: number;
}

const SNIPPET_CONTEXT = 140;
/** Part of the cache identity; bump it whenever the extraction or fingerprint changes. */
const PARSER_VERSION = "toc-v3";
const MAX_HITS_PER_SECTION = 5;

/**
 * Bounds on one EPUB text build, so a malformed or hostile book cannot exhaust
 * memory, disk or upstream requests. They are generous on purpose: a large
 * omnibus (a 14-volume box set of about 4.4 million words) has under 1,000
 * TOC sections and spine files, roughly 25 million characters of text and
 * well under 64 MiB of XHTML. Real books stay far below every limit.
 */
export interface EpubBuildLimits {
  /** MCP sections after flattening the TOC (each becomes a cache file). */
  maxSections: number;
  /** Distinct spine files fetched from BookOrbit (one request each). */
  maxSpineFiles: number;
  /** Total UTF-8 bytes of fetched XHTML, held in memory during the build. */
  maxXhtmlBytes: number;
  /** Total characters of extracted text, written to the cache. */
  maxTextChars: number;
}
export const EPUB_BUILD_LIMITS: Readonly<EpubBuildLimits> = Object.freeze({
  maxSections: 2000,
  maxSpineFiles: 1000,
  maxXhtmlBytes: 64 * 1024 * 1024,
  maxTextChars: 32_000_000,
});

/** Orchestrates the client, EPUB structure resolution, extraction, and cache. */
export class BookService {
  private inflight = new Map<string, Promise<CachedBook>>();
  private activeFetches = 0;
  private waitingFetches: Array<() => void> = [];

  private readonly limits: EpubBuildLimits;

  constructor(
    private readonly client: BookOrbitClient,
    private readonly cache: BookCache,
    /** Overrides for tests; production uses `EPUB_BUILD_LIMITS`. */
    limits: Partial<EpubBuildLimits> = {},
  ) {
    this.limits = { ...EPUB_BUILD_LIMITS, ...limits };
  }

  /** Resolve the live book before using cached content or an in-flight build. */
  private async getContent(bookId: number, fileId?: number): Promise<CachedBook> {
    const book = await this.client.getBook(bookId);
    const file = selectEpub(book, fileId);
    const namespace = await this.client.getCacheNamespace();
    const identity: CacheIdentity = {
      namespace,
      bookId,
      fileId: file.id,
      fingerprint: fileFingerprint(book, file),
      parserVersion: PARSER_VERSION,
    };
    const key = JSON.stringify(identity);
    const existing = this.inflight.get(key);
    if (existing) return existing;
    const content = (async () => {
      const cached = await this.cache.read(identity);
      return cached ?? this.buildParsedBook(identity);
    })().finally(() => this.inflight.delete(key));
    this.inflight.set(key, content);
    return content;
  }

  async getParsedBook(bookId: number, fileId?: number): Promise<ParsedBook> {
    return (await this.getContent(bookId, fileId)).parsed;
  }

  /** Return metadata and text from one authorized immutable snapshot. */
  async getSection(
    bookId: number,
    index: number,
    fileId?: number,
  ): Promise<{
    parsed: ParsedBook;
    section: SectionWithSize | undefined;
    text: string;
  }> {
    const { parsed, texts } = await this.getContent(bookId, fileId);
    return { parsed, section: parsed.sections[index], text: texts[index] ?? "" };
  }

  async getSectionText(bookId: number, index: number, fileId?: number): Promise<string> {
    return (await this.getContent(bookId, fileId)).texts[index] ?? "";
  }

  /** Case-insensitive keyword search across one book's cached section text. */
  async searchInBook(
    bookId: number,
    query: string,
    maxResults = 20,
    caseSensitive = false,
    fileId?: number,
  ): Promise<SearchHit[]> {
    const { parsed, texts } = await this.getContent(bookId, fileId);
    const needle = caseSensitive ? query : query.toLowerCase();
    const hits: SearchHit[] = [];
    let charsBefore = 0;

    for (const section of parsed.sections) {
      if (hits.length >= maxResults) break;
      const text = texts[section.index];
      const haystack = caseSensitive ? text : text.toLowerCase();

      let from = 0;
      let inSection = 0;
      while (inSection < MAX_HITS_PER_SECTION && hits.length < maxResults) {
        const at = haystack.indexOf(needle, from);
        if (at === -1) break;
        hits.push({
          sectionIndex: section.index,
          label: section.label,
          spineHref: section.spineHref,
          startAnchor: section.startAnchor,
          endAnchor: section.endAnchor,
          snippet: makeSnippet(text, at, query.length),
          charOffset: at,
          approxBookPercent: percent(charsBefore + at, parsed.totalChars),
        });
        from = at + Math.max(needle.length, 1);
        inSection++;
      }
      charsBefore += section.charCount;
    }
    return hits;
  }

  // --- build ---------------------------------------------------------------

  /** Reserve a slot before waking the next waiter, so different builds share the bound. */
  private async fetchFile(bookId: number, fileId: number, href: string): Promise<string> {
    if (this.activeFetches < 4) this.activeFetches++;
    else await new Promise<void>((resolve) => this.waitingFetches.push(resolve));
    try {
      return await this.client.getEpubFile(bookId, href, fileId);
    } finally {
      const next = this.waitingFetches.shift();
      if (next) next();
      else this.activeFetches--;
    }
  }

  private async buildParsedBook(identity: CacheIdentity): Promise<CachedBook> {
    const { bookId, fileId } = identity;
    const info = await this.client.getEpubInfo(bookId, fileId);
    const sections = resolveSections(info);
    const limits = this.limits;
    if (sections.length > limits.maxSections)
      throw tooLarge(
        bookId,
        `${sections.length} sections, over the ${limits.maxSections}-section limit`,
      );

    // Fetch each referenced spine file exactly once.
    const uniqueHrefs = [...new Set(sections.map((s) => s.spineHref))];
    if (uniqueHrefs.length > limits.maxSpineFiles)
      throw tooLarge(
        bookId,
        `${uniqueHrefs.length} spine files, over the ${limits.maxSpineFiles}-file limit`,
      );
    const files = new Map<string, string>();
    let next = 0;
    let xhtmlBytes = 0;
    // After any failure, workers finish their current fetch and take no more.
    let stopped = false;
    await Promise.all(
      Array.from({ length: Math.min(4, uniqueHrefs.length) }, async () => {
        while (!stopped && next < uniqueHrefs.length) {
          const href = uniqueHrefs[next++];
          try {
            const html = await this.fetchFile(bookId, fileId, href);
            if (stopped) return;
            xhtmlBytes += Buffer.byteLength(html, "utf8");
            if (xhtmlBytes > limits.maxXhtmlBytes)
              throw tooLarge(
                bookId,
                `XHTML over the ${limits.maxXhtmlBytes}-byte limit (${formatMiB(limits.maxXhtmlBytes)})`,
              );
            files.set(href, html);
          } catch (error) {
            stopped = true;
            throw error;
          }
        }
      }),
    );

    const sectionTexts: string[] = [];
    const measured: SectionWithSize[] = [];
    let totalChars = 0;
    for (const section of sections) {
      const html = files.get(section.spineHref) ?? "";
      const text = htmlToText(html, section.startAnchor, section.endAnchor);
      sectionTexts.push(text);
      const charCount = text.length;
      totalChars += charCount;
      if (totalChars > limits.maxTextChars)
        throw tooLarge(
          bookId,
          `more than ${limits.maxTextChars} characters of text, the extraction limit`,
        );
      measured.push({
        ...section,
        charCount,
        wordCount: countWords(text),
      });
    }

    const parsed: ParsedBook = {
      bookId,
      fileId,
      title: info.metadata.title ?? "Unknown title",
      author: info.metadata.creator ?? "Unknown author",
      sections: measured,
      totalChars,
    };
    // Re-read the live book before publishing: a file replaced (or access lost)
    // while the spine was being fetched would otherwise cache mixed content.
    const live = await this.client.getBook(bookId);
    const liveFile = live.files.find((file) => file.id === fileId);
    if (!liveFile || fileFingerprint(live, liveFile) !== identity.fingerprint)
      throw new Error(
        `Book ${bookId} changed while its text was being extracted; try again.`,
      );
    const book = { parsed, texts: sectionTexts };
    await this.cache.write(identity, book);
    return book;
  }
}

/**
 * Metadata that changes when the selected file's content may have changed.
 * `fileHash` and `contentVersion` catch a file replaced in place, which keeps
 * the book's updatedAt, the file ID and often its size and name.
 */
function fileFingerprint(book: BookDetail, file: BookFile): string {
  return createHash("sha256")
    .update(
      JSON.stringify({
        updatedAt: book.updatedAt,
        id: file.id,
        format: file.format,
        role: file.role,
        sizeBytes: file.sizeBytes,
        filename: file.filename,
        fileHash: file.fileHash ?? null,
        contentVersion: file.contentVersion ?? null,
      }),
    )
    .digest("hex");
}

function tooLarge(bookId: number, detail: string): Error {
  return new Error(
    `Book ${bookId}'s EPUB is too large to extract: ${detail}. Its text is not available through this server.`,
  );
}

function formatMiB(bytes: number): string {
  return `${Math.round((bytes / 1024 / 1024) * 10) / 10} MiB`;
}

function countWords(text: string): number {
  const trimmed = text.trim();
  return trimmed ? trimmed.split(/\s+/).length : 0;
}

function percent(pos: number, total: number): number {
  if (total <= 0) return 0;
  return Math.round((pos / total) * 1000) / 10;
}

function makeSnippet(text: string, at: number, matchLen: number): string {
  const start = Math.max(0, at - SNIPPET_CONTEXT);
  const end = Math.min(text.length, at + matchLen + SNIPPET_CONTEXT);
  const prefix = start > 0 ? "…" : "";
  const suffix = end < text.length ? "…" : "";
  return `${prefix}${text.slice(start, end).replace(/\s+/g, " ").trim()}${suffix}`;
}

function selectEpub(book: BookDetail, fileId?: number): BookFile {
  if (fileId !== undefined) {
    const file = book.files.find((file) => file.id === fileId);
    if (!file) throw new Error(`File ${fileId} does not belong to book ${book.id}.`);
    if (file.format?.toLowerCase() !== "epub")
      throw new Error(
        `File ${fileId} is not an EPUB file (format: ${file.format ?? "unknown"}).`,
      );
    return file;
  }
  const epubs = book.files.filter((file) => file.format?.toLowerCase() === "epub");
  const primary = epubs.find((file) => file.role?.toLowerCase() === "primary");
  if (primary) return primary;
  if (epubs.length === 1) return epubs[0];
  if (epubs.length === 0)
    throw new Error(`Book ${book.id} has no EPUB file available for text reading.`);
  throw new Error(
    `Book ${book.id} has multiple EPUB files. Choose a fileId from: ${epubs.map((file) => file.id).join(", ")}.`,
  );
}
