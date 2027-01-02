import type { BookOrbitClient } from "./bookorbit-client.js";
import { ResponseTooLargeError } from "./bookorbit-client.js";
import { createHash } from "node:crypto";
import {
  DEFAULT_PDF_EXTRACT_TIMEOUT_MS,
  describeMs,
  extractPdfTextInWorker,
  PdfLimitError,
  PdfMemoryError,
  PdfReadError,
  PdfTimeoutError,
  type PdfText,
} from "./pdf-text.js";
import type { BookCache, CacheIdentity, CachedBook } from "./cache.js";
import { resolveSections } from "./epub-structure.js";
import { htmlToText } from "./html-to-text.js";
import {
  AnchorError,
  anchorQuote,
  findMatches,
  MAX_QUOTE_MATCHES,
  normalizeQuote,
  spineItemCfi,
  type QuoteAnchor,
} from "./annotation-anchor.js";
import type {
  BookDetail,
  BookFile,
  ParsedBook,
  SectionWithSize,
  TextFormat,
} from "./types.js";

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
  /** PDF only: the 1-based page the hit is on. */
  page?: number;
}

/** Where one section's text sits inside a get_book_text page. */
export interface BookTextSectionMark {
  /** MCP section index, as list_chapters and get_chapter use it. */
  chapter: number;
  label: string;
  /** Position in the page's `text` where this section's text begins. */
  textOffset: number;
  /** Offset within the section (get_chapter's offset) at `textOffset`. */
  chapterOffset: number;
  /** True when the section started on an earlier page. */
  continued: boolean;
  /** PDF only: the pages the section covers. */
  pageStart?: number;
  pageEnd?: number;
}

export interface BookTextPage {
  bookId: number;
  fileId: number;
  format: TextFormat;
  title: string;
  author: string;
  text: string;
  offset: number;
  returnedChars: number;
  /** Length of the whole joined text, separators included. */
  totalChars: number;
  hasMore: boolean;
  nextOffset: number | null;
  chapterCount: number;
  sections: BookTextSectionMark[];
  /** PDF only: pages with no text among this page's sections. */
  emptyPages?: number[];
}

/** Where a quoted passage sits, as create_annotation sends it to BookOrbit. */
export interface QuotePlacement extends QuoteAnchor {
  bookId: number;
  fileId: number;
  /** MCP section index and label (sent as the annotation's chapterTitle). */
  chapter: number;
  label: string;
}

/** BookOrbit's `chapterTitle` limit (CreateAnnotationDto). */
const MAX_CHAPTER_TITLE = 500;

/**
 * The chapter label as create_annotation sends it: at most MAX_CHAPTER_TITLE
 * UTF-16 units, cut between code points so no lone surrogate is sent.
 */
export function annotationChapterTitle(label: string): string {
  if (label.length <= MAX_CHAPTER_TITLE) return label;
  const cut = label.slice(0, MAX_CHAPTER_TITLE);
  const last = cut.charCodeAt(cut.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut;
}

/** Sections are joined with a blank line in get_book_text's coordinates. */
export const BOOK_TEXT_SEPARATOR = "\n\n";

const SNIPPET_CONTEXT = 140;
/**
 * Part of the cache identity; bump it whenever the extraction or fingerprint
 * changes. toc-v4: XML declarations, DOCTYPEs, processing instructions and
 * comments no longer leak into the text. toc-v5: an unclosed DOCTYPE or
 * processing instruction ends at the next ">" instead of hiding the rest of
 * the chapter, and a "]" inside a quoted DOCTYPE value no longer ends the
 * internal subset.
 */
const PARSER_VERSION = "toc-v5";
/** The same for PDF text extraction (pdf.js), versioned separately. */
const PDF_PARSER_VERSION = "pdf-v1";
/** Cache parser versions in use; the cache sweep deletes every other one. */
const TEXT_PARSER_VERSIONS: readonly string[] = [PARSER_VERSION, PDF_PARSER_VERSION];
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
  /**
   * UTF-8 bytes of the one XHTML file create_annotation parses and matches
   * in. The work is synchronous and linear (about 0.5 s at the limit), so
   * the cap bounds how long one call holds the event loop; chapters this
   * size are rare (a whole novel in one file is about 2 MiB).
   */
  maxAnnotationXhtmlBytes: number;
}
export const EPUB_BUILD_LIMITS: Readonly<EpubBuildLimits> = Object.freeze({
  maxSections: 2000,
  maxSpineFiles: 1000,
  maxXhtmlBytes: 64 * 1024 * 1024,
  maxTextChars: 32_000_000,
  maxAnnotationXhtmlBytes: 8 * 1024 * 1024,
});

/**
 * Bounds on one PDF text build. The whole file is held in memory while
 * pdf.js parses it, so the download cap matches the EPUB build's 64 MiB of
 * XHTML: a build holds at most that much source for either format. Text
 * PDFs, even long illustrated ones, are usually well under it; larger files
 * are mostly page scans, which have no text to extract. 2,000 pages matches
 * the EPUB section cap (without an outline each page is a section), and 10
 * million characters allows 5,000 per page, above a dense printed page.
 * Only one PDF is downloaded and parsed at a time, in a worker thread with a
 * wall-clock deadline (PDF_EXTRACT_TIMEOUT_MS), so it bounds CPU time too,
 * and a heap limit (PDF_WORKER_MAX_OLD_GENERATION_MB in pdf-text.ts).
 */
export interface PdfBuildLimits {
  /** Bytes downloaded from /books/files/{id}/serve (also checked against sizeBytes first). */
  maxPdfBytes: number;
  maxPages: number;
  /** Total characters of extracted text, page markers included. */
  maxTextChars: number;
  /** Wall-clock limit on one extraction; the worker is stopped at the deadline. */
  extractTimeoutMs: number;
}
export const PDF_BUILD_LIMITS: Readonly<PdfBuildLimits> = Object.freeze({
  maxPdfBytes: 64 * 1024 * 1024,
  maxPages: 2000,
  maxTextChars: 10_000_000,
  extractTimeoutMs: DEFAULT_PDF_EXTRACT_TIMEOUT_MS,
});

/**
 * Extracts one downloaded PDF's text; it takes ownership of `data`. Work that
 * may outlive the returned promise (a worker thread that has not exited yet)
 * is passed to `holdSlot`, so the next PDF build waits for it too.
 */
export type PdfExtractor = (
  data: Uint8Array,
  limits: PdfBuildLimits,
  holdSlot: (until: Promise<unknown>) => void,
) => Promise<PdfText>;

export interface BookServiceOptions {
  /** Test hook; production extracts in a worker thread with `limits.extractTimeoutMs`. */
  extractPdf?: PdfExtractor;
}

const extractInWorker: PdfExtractor = (data, limits, holdSlot) =>
  extractPdfTextInWorker(data, limits, {
    timeoutMs: limits.extractTimeoutMs,
    trackExit: holdSlot,
  });

interface TextRead {
  fileId: number | undefined;
  selection: Promise<{ book: BookDetail; file: BookFile; format: TextFormat }>;
  settled: Promise<void>;
}

/** Orchestrates the client, EPUB structure resolution, extraction, and cache. */
export class BookService {
  private inflight = new Map<string, Promise<CachedBook>>();
  private readonly textReads = new Map<number, Set<TextRead>>();
  private activeFetches = 0;
  private waitingFetches: Array<() => void> = [];

  private readonly limits: EpubBuildLimits;
  private readonly pdfLimits: PdfBuildLimits;
  private readonly extractPdf: PdfExtractor;
  /** PDF builds run one at a time, bounding memory to one document. */
  private pdfQueue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly client: BookOrbitClient,
    private readonly cache: BookCache,
    /** Overrides for tests; production uses `EPUB_BUILD_LIMITS`. */
    limits: Partial<EpubBuildLimits> = {},
    /** Overrides for tests; production uses `PDF_BUILD_LIMITS`. */
    pdfLimits: Partial<PdfBuildLimits> = {},
    options: BookServiceOptions = {},
  ) {
    this.limits = { ...EPUB_BUILD_LIMITS, ...limits };
    this.pdfLimits = { ...PDF_BUILD_LIMITS, ...pdfLimits };
    this.extractPdf = options.extractPdf ?? extractInWorker;
  }

  /**
   * Resolve the live book, then read its text. Later reads of the same file wait
   * for the ones in progress before requesting the book, so they normally find
   * the text cached; each still makes its own access check.
   */
  private async getContent(bookId: number, fileId?: number): Promise<CachedBook> {
    // Until an implicit selection is resolved, it could alias any file in the
    // book. Wait only for matching reads already in progress, then authorize
    // the waiting calls independently and let them proceed together.
    const pending: Promise<void>[] = [];
    for (const read of this.textReads.get(bookId) ?? []) {
      if (fileId === undefined || fileId === read.fileId) pending.push(read.settled);
      else if (read.fileId === undefined)
        pending.push(
          read.selection.then(
            ({ file }) => (file.id === fileId ? read.settled : undefined),
            () => read.settled,
          ),
        );
    }
    if (pending.length) await Promise.all(pending);

    const reads = this.textReads.get(bookId) ?? new Set<TextRead>();
    const selection = this.client.getBook(bookId).then((book) => ({
      book,
      ...selectTextFile(book, fileId),
    }));
    const content = selection.then(({ book, file, format }) =>
      this.readContent(bookId, book, file, format),
    );
    const read = {
      fileId,
      selection,
      settled: content.then(
        () => undefined,
        () => undefined,
      ),
    };
    reads.add(read);
    this.textReads.set(bookId, reads);
    try {
      return await content;
    } finally {
      reads.delete(read);
      if (reads.size === 0) this.textReads.delete(bookId);
    }
  }

  /** Text of an already authorized file: cached, from an in-flight build, or built now. */
  private async readContent(
    bookId: number,
    book: BookDetail,
    file: BookFile,
    format: TextFormat,
  ): Promise<CachedBook> {
    const namespace = await this.client.getCacheNamespace();
    const identity: CacheIdentity = {
      namespace,
      bookId,
      fileId: file.id,
      fingerprint: fileFingerprint(book, file),
      parserVersion: format === "pdf" ? PDF_PARSER_VERSION : PARSER_VERSION,
    };
    const key = JSON.stringify(identity);
    const existing = this.inflight.get(key);
    if (existing) return existing;
    const content = (async () => {
      const cached = await this.cache.read(identity);
      if (cached) return cached;
      const built =
        format === "pdf"
          ? await this.serializePdf((holdSlot) =>
              this.buildPdf(identity, book, file, holdSlot),
            )
          : await this.buildEpub(identity);
      return this.publish(
        identity,
        built,
        format === "epub" ? (file.contentVersion ?? null) : undefined,
      );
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

  /**
   * One page of the whole book's text, from one authorized cache snapshot.
   * Sections are joined with BOOK_TEXT_SEPARATOR, and `sections` marks where
   * each section that appears in the page begins, so pages can be stitched
   * back together exactly and mapped onto get_chapter's coordinates.
   */
  async getBookText(
    bookId: number,
    offset: number,
    maxChars: number,
    fileId?: number,
  ): Promise<BookTextPage> {
    const { parsed, texts } = await this.getContent(bookId, fileId);
    const separator = BOOK_TEXT_SEPARATOR.length;
    const totalChars =
      parsed.totalChars + separator * Math.max(0, parsed.sections.length - 1);
    const start = Math.min(offset, totalChars);
    const end = Math.min(totalChars, start + maxChars);
    const pieces: string[] = [];
    const sections: BookTextSectionMark[] = [];
    // `at` is where the current section's text begins in the joined text.
    let at = 0;
    for (const [index, text] of texts.entries()) {
      if (index > 0) {
        const gap = at;
        at += separator;
        if (gap < end && at > start)
          pieces.push(BOOK_TEXT_SEPARATOR.slice(Math.max(0, start - gap), end - gap));
      }
      if (at >= end) break;
      const sectionEnd = at + text.length;
      if (sectionEnd > start || (text.length === 0 && at >= start)) {
        const from = Math.max(0, start - at);
        pieces.push(text.slice(from, end - at));
        const section = parsed.sections[index];
        sections.push({
          chapter: index,
          label: section.label,
          textOffset: Math.max(at, start) - start,
          chapterOffset: from,
          continued: from > 0,
          ...(parsed.format === "pdf"
            ? { pageStart: section.pageStart, pageEnd: section.pageEnd }
            : {}),
        });
      }
      at = sectionEnd;
    }
    const text = pieces.join("");
    const hasMore = start + text.length < totalChars;
    const emptyPages =
      parsed.format === "pdf"
        ? (parsed.emptyPages ?? []).filter((page) =>
            sections.some(
              (mark) => page >= (mark.pageStart ?? 0) && page <= (mark.pageEnd ?? 0),
            ),
          )
        : undefined;
    return {
      bookId,
      fileId: parsed.fileId,
      format: parsed.format,
      title: parsed.title,
      author: parsed.author,
      text,
      offset: start,
      returnedChars: text.length,
      totalChars,
      hasMore,
      nextOffset: hasMore ? start + text.length : null,
      chapterCount: parsed.sections.length,
      sections,
      ...(emptyPages ? { emptyPages } : {}),
    };
  }

  /** Case-insensitive keyword search across one book's cached section text. */
  async searchInBook(
    bookId: number,
    query: string,
    maxResults = 20,
    caseSensitive = false,
    fileId?: number,
  ): Promise<{ fileId: number; format: TextFormat; hits: SearchHit[] }> {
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
          ...(parsed.format === "pdf"
            ? { page: pdfPageAt(text, at, section.pageStart ?? 1) }
            : {}),
        });
        from = at + Math.max(needle.length, 1);
        inSection++;
      }
      charsBefore += section.charCount;
    }
    return { fileId: parsed.fileId, format: parsed.format, hits };
  }

  /**
   * Find `quote` in one MCP section of a book's EPUB and compute the range CFI
   * BookOrbit's web reader would store for it. Live and uncached: the book's
   * access and file are checked, then the EPUB structure, the package
   * document and the section's XHTML are read through the reader routes.
   * Nothing is written. EPUB only.
   */
  async placeQuote(
    bookId: number,
    chapter: number,
    quote: string,
    opts: { occurrence?: number; fileId?: number } = {},
  ): Promise<QuotePlacement> {
    const book = await this.client.getBook(bookId);
    const { file, format } = selectTextFile(book, opts.fileId);
    if (format !== "epub")
      throw new Error(
        `create_annotation is EPUB only for now: book ${bookId}'s file ${file.id} is a PDF, and PDF annotations are not supported yet.`,
      );
    const info = await this.client.getEpubInfo(bookId, file.id);
    const sections = resolveSections(info);
    const section = sections[chapter];
    if (!section)
      throw new Error(
        `chapter ${chapter} does not exist: book ${bookId} has ${sections.length} chapters (0-${sections.length - 1}); see list_chapters.`,
      );
    const where = `chapter ${chapter} (${section.label})`;
    const items = info.spine.filter((item) => item.href === section.spineHref);
    if (items.length !== 1)
      throw new Error(
        `Cannot annotate ${where}: its file ${section.spineHref} is listed ${items.length} times in the EPUB spine, so its position is ambiguous.`,
      );
    const [item] = items;
    if (item.mediaType !== "application/xhtml+xml")
      throw new Error(
        `Cannot annotate ${where}: its file is ${item.mediaType}, not XHTML, so BookOrbit's reader does not parse it as XHTML.`,
      );
    const ordinal = info.spine
      .filter((other) => other.idref === item.idref)
      .indexOf(item);
    const [xhtml, opf] = await Promise.all([
      this.fetchFile(bookId, file.id, section.spineHref),
      this.fetchFile(bookId, file.id, info.containerPath),
    ]);
    const xhtmlBytes = Buffer.byteLength(xhtml, "utf8");
    const limit = this.limits.maxAnnotationXhtmlBytes;
    if (xhtmlBytes > limit)
      throw new Error(
        `Cannot annotate ${where}: its XHTML file is ${xhtmlBytes} bytes, over the ${limit}-byte limit for annotation (${formatMiB(limit)}), so the MCP does not parse it. Highlight the passage in BookOrbit's reader instead.`,
      );
    // The text get_chapter returned, from the text cache (built once, then
    // reused), rather than a second extraction of the chapter on every call.
    const cachedText = await this.getSectionText(bookId, chapter, file.id);
    try {
      const spineCfi = spineItemCfi(opf, item.idref, ordinal);
      const placed = anchorQuote(xhtml, {
        quote,
        spineCfi,
        startAnchor: section.startAnchor,
        endAnchor: section.endAnchor,
        occurrence: opts.occurrence,
      });
      // The cached chapter text comes from the same file; both views must agree.
      const extracted =
        findMatches(normalizeQuote(cachedText), normalizeQuote(quote))?.length ??
        MAX_QUOTE_MATCHES + 1;
      if (extracted !== placed.occurrences)
        throw new AnchorError(
          `the chapter text has the quote ${extracted > MAX_QUOTE_MATCHES ? `more than ${MAX_QUOTE_MATCHES}` : extracted} times but its markup ${placed.occurrences}, so the MCP cannot tell which passage is meant`,
        );
      return {
        ...placed,
        bookId,
        fileId: file.id,
        chapter,
        label: annotationChapterTitle(section.label),
      };
    } catch (error) {
      if (error instanceof AnchorError)
        throw new Error(`Cannot annotate ${where}: ${error.message}.`, { cause: error });
      throw error;
    }
  }

  /**
   * Prune unusable cache data (old parser versions, expired superseded
   * generations) without blocking: at most once an hour, errors only logged.
   * Called at startup and after each published build.
   */
  sweepCache(): Promise<void> {
    return this.cache.sweepInBackground(TEXT_PARSER_VERSIONS);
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

  /**
   * Run one PDF build after any earlier one finishes, failed or not, and
   * after anything it passed to `holdSlot` (its worker thread's exit, which
   * can come after the build has settled when terminate() hangs). A build
   * past its extraction deadline rejects, which releases the slot once its
   * thread is gone.
   */
  private serializePdf<T>(
    build: (holdSlot: (until: Promise<unknown>) => void) => Promise<T>,
  ): Promise<T> {
    const held: Promise<unknown>[] = [];
    const holdSlot = (until: Promise<unknown>) => {
      held.push(until.catch(() => undefined));
    };
    const start = () => build(holdSlot);
    const run = this.pdfQueue.then(start, start);
    this.pdfQueue = run.catch(() => undefined).then(() => Promise.all(held));
    return run;
  }

  /** Download the PDF through the reader route and extract its text locally. */
  private async buildPdf(
    identity: CacheIdentity,
    book: BookDetail,
    file: BookFile,
    holdSlot: (until: Promise<unknown>) => void,
  ): Promise<CachedBook> {
    const { bookId, fileId } = identity;
    const limits = this.pdfLimits;
    const overDownload = () =>
      tooLarge(
        bookId,
        `over the ${limits.maxPdfBytes}-byte download limit (${formatMiB(limits.maxPdfBytes)})`,
        "PDF",
      );
    if (file.sizeBytes != null && file.sizeBytes > limits.maxPdfBytes)
      throw overDownload();
    let data: Uint8Array;
    try {
      data = await this.client.getBookFileContent(fileId, limits.maxPdfBytes);
    } catch (error) {
      if (error instanceof ResponseTooLargeError) throw overDownload();
      throw error;
    }
    let extracted;
    try {
      extracted = await this.extractPdf(data, limits, holdSlot);
    } catch (error) {
      if (error instanceof PdfLimitError) throw tooLarge(bookId, error.detail, "PDF");
      if (error instanceof PdfTimeoutError)
        throw new Error(
          `Book ${bookId}'s PDF took too long to extract: it ran past the ` +
            `${describeMs(error.timeoutMs)} limit (PDF_EXTRACT_TIMEOUT_MS). Nothing was cached.`,
          { cause: error },
        );
      if (error instanceof PdfMemoryError)
        throw new Error(
          `Book ${bookId}'s PDF ran out of memory while its text was extracted: it needed ` +
            `more than the ${error.limitMb} MiB worker heap limit. Nothing was cached.`,
          { cause: error },
        );
      if (error instanceof PdfReadError)
        throw new Error(`Book ${bookId}'s PDF could not be read: ${error.message}.`, {
          cause: error,
        });
      throw error;
    }
    const parsed: ParsedBook = {
      bookId,
      fileId,
      format: "pdf",
      title: book.title || "Unknown title",
      author:
        (book.authors ?? [])
          .map((author) => author.name)
          .filter(Boolean)
          .join(", ") || "Unknown author",
      sections: extracted.sections,
      totalChars: extracted.totalChars,
      pageCount: extracted.pageCount,
      emptyPages: extracted.emptyPages,
    };
    return { parsed, texts: extracted.texts };
  }

  private async buildEpub(identity: CacheIdentity): Promise<CachedBook> {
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
      format: "epub",
      title: info.metadata.title ?? "Unknown title",
      author: info.metadata.creator ?? "Unknown author",
      sections: measured,
      totalChars,
    };
    return { parsed, texts: sectionTexts };
  }

  /**
   * Re-read the live book before publishing: a file replaced (or access lost)
   * while it was being fetched would otherwise cache mixed or stale content.
   */
  private async publish(
    identity: CacheIdentity,
    book: CachedBook,
    retryFromVersion?: string | null,
  ): Promise<CachedBook> {
    const { bookId, fileId } = identity;
    const live = await this.client.getBook(bookId);
    const liveFile = live.files.find((file) => file.id === fileId);
    if (!liveFile || fileFingerprint(live, liveFile) !== identity.fingerprint) {
      // The first EPUB detail can initialize media overlays and return the
      // version from before that write. Build fresh text under the newer version
      // only if all other fingerprint inputs still match.
      if (
        liveFile &&
        retryFromVersion !== undefined &&
        fileFingerprint(live, { ...liveFile, contentVersion: retryFromVersion }) ===
          identity.fingerprint
      ) {
        const revised = { ...identity, fingerprint: fileFingerprint(live, liveFile) };
        return this.publish(revised, await this.buildEpub(revised));
      }
      throw new Error(
        `Book ${bookId} changed while its text was being extracted; try again.`,
      );
    }
    await this.cache.write(identity, book);
    void this.sweepCache();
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

function tooLarge(bookId: number, detail: string, kind: "EPUB" | "PDF" = "EPUB"): Error {
  return new Error(
    `Book ${bookId}'s ${kind} is too large to extract: ${detail}. Its text is not available through this server.`,
  );
}

/** The page of a PDF hit: the nearest `[Page N]` line at or before it. */
function pdfPageAt(text: string, at: number, fallback: number): number {
  const marker = /\[Page (\d+)\]\n/g;
  let page = fallback;
  for (const match of text.matchAll(marker)) {
    if (match.index > at) break;
    page = Number(match[1]);
  }
  return page;
}

/** Matches of `needle` in `haystack`, overlapping ones included. */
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

/** The literal formats with text extraction; every other format is unsupported. */
function textFormat(file: BookFile): TextFormat | undefined {
  const format = file.format?.toLowerCase();
  return format === "epub" || format === "pdf" ? format : undefined;
}

/**
 * Pick the file to read. An explicit fileId must belong to the book and be a
 * literal EPUB or PDF. Otherwise EPUB wins: the primary EPUB, else the sole
 * EPUB; several EPUBs need a fileId. With no EPUB the same rules apply to
 * PDF: the primary PDF, else the sole PDF.
 */
function selectTextFile(
  book: BookDetail,
  fileId?: number,
): { file: BookFile; format: TextFormat } {
  if (fileId !== undefined) {
    const file = book.files.find((file) => file.id === fileId);
    if (!file) throw new Error(`File ${fileId} does not belong to book ${book.id}.`);
    const format = textFormat(file);
    if (!format)
      throw new Error(
        `File ${fileId} is not an EPUB or PDF file (format: ${file.format ?? "unknown"}).`,
      );
    return { file, format };
  }
  for (const format of ["epub", "pdf"] as const) {
    const files = book.files.filter((file) => textFormat(file) === format);
    if (files.length === 0) continue;
    const primary = files.find((file) => file.role?.toLowerCase() === "primary");
    if (primary) return { file: primary, format };
    if (files.length === 1) return { file: files[0], format };
    throw new Error(
      `Book ${book.id} has multiple ${format.toUpperCase()} files. Choose a fileId from: ${files.map((file) => file.id).join(", ")}.`,
    );
  }
  throw new Error(`Book ${book.id} has no EPUB or PDF file available for text reading.`);
}
