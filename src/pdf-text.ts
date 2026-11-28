import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { Worker, type WorkerOptions } from "node:worker_threads";
import type { SectionWithSize } from "./types.js";

type PdfJs = typeof import("pdfjs-dist/legacy/build/pdf.mjs");
type PdfDocument = Awaited<ReturnType<PdfJs["getDocument"]>["promise"]>;
type OutlineNode = Awaited<ReturnType<PdfDocument["getOutline"]>>[number];

/** Bounds on one PDF text extraction; the download size is checked by the caller. */
export interface PdfTextLimits {
  /** Pages in the document (each is read once; without an outline each is a section). */
  maxPages: number;
  /** Total characters of extracted text, page markers included. */
  maxTextChars: number;
}

/** Extracted text, one entry in `texts` per section. */
export interface PdfText {
  pageCount: number;
  /** 1-based pages with no extractable text (scanned images, or pages that need OCR). */
  emptyPages: number[];
  sections: SectionWithSize[];
  texts: string[];
  totalChars: number;
}

/** A document over one of the `PdfTextLimits`; nothing should be cached. */
export class PdfLimitError extends Error {
  constructor(readonly detail: string) {
    super(`PDF is too large to extract: ${detail}.`);
    this.name = "PdfLimitError";
  }
}

/** The bytes could not be read as a PDF (malformed, encrypted, not a PDF). */
export class PdfReadError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "PdfReadError";
  }
}

/** The extraction ran past its deadline and its worker was stopped; nothing should be cached. */
export class PdfTimeoutError extends Error {
  constructor(readonly timeoutMs: number) {
    super(`PDF text extraction took longer than the ${describeMs(timeoutMs)} limit`);
    this.name = "PdfTimeoutError";
  }
}

/** The worker ran out of heap (ERR_WORKER_OUT_OF_MEMORY) and was stopped; nothing should be cached. */
export class PdfMemoryError extends Error {
  constructor(readonly limitMb: number) {
    super(
      `PDF text extraction ran out of memory: it needed more than the ${limitMb} MiB worker heap limit`,
    );
    this.name = "PdfMemoryError";
  }
}

/** "90-second" for whole seconds, otherwise "250 ms". */
export function describeMs(ms: number): string {
  return ms >= 1000 && ms % 1000 === 0 ? `${ms / 1000}-second` : `${ms} ms`;
}

/** Outline entries read at most; real outlines have far fewer. */
const MAX_OUTLINE_ENTRIES = 10_000;
const MAX_LABEL_CHARS = 300;

/**
 * pdf.js is loaded on first use. In Node its display layer needs DOMMatrix,
 * ImageData and Path2D, which it polyfills from the optional
 * `@napi-rs/canvas` package: it builds a DOMMatrix while loading, and Type3
 * font glyphs (which text extraction also loads) use one. Without the
 * package pdf.js cannot load, so say how to fix the install.
 */
let pdfjs: Promise<PdfJs> | undefined;
function loadPdfJs(): Promise<PdfJs> {
  pdfjs ??= import("pdfjs-dist/legacy/build/pdf.mjs").catch((error: unknown) => {
    pdfjs = undefined;
    throw new PdfReadError(
      `pdf.js could not be loaded (${(error as Error)?.message ?? error}); reinstall ` +
        "without --omit=optional so its @napi-rs/canvas dependency is present",
      { cause: error },
    );
  });
  return pdfjs;
}

/** pdf.js reads its CMaps and standard-font metrics from these local directories. */
function assetDirectories() {
  const root = dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json"));
  return {
    cMapUrl: join(root, "cmaps") + "/",
    standardFontDataUrl: join(root, "standard_fonts") + "/",
  };
}

/** One page's text: text runs joined as pdf.js lays them out, whitespace tidied. */
function pageText(items: ReadonlyArray<object>): string {
  let raw = "";
  for (const item of items) {
    // Marked-content items carry no text.
    if (!("str" in item) || typeof item.str !== "string") continue;
    raw += item.str;
    if ("hasEOL" in item && item.hasEOL) raw += "\n";
  }
  return raw
    .split("\n")
    .map((line) => line.replace(/[ \t\u00a0]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function countWords(text: string): number {
  const trimmed = text.trim();
  return trimmed ? trimmed.split(/\s+/).length : 0;
}

/** Map outline entries to the 1-based page each starts on; unusable entries are skipped. */
async function outlineStarts(pdf: PdfDocument): Promise<Map<number, string[]>> {
  const labels = new Map<number, string[]>();
  let seen = 0;
  const visit = async (nodes: OutlineNode[] | null | undefined): Promise<void> => {
    for (const node of nodes ?? []) {
      if (++seen > MAX_OUTLINE_ENTRIES) return;
      try {
        const dest =
          typeof node.dest === "string" ? await pdf.getDestination(node.dest) : node.dest;
        const target = Array.isArray(dest) ? dest[0] : undefined;
        let index: number | undefined;
        if (typeof target === "number") index = target;
        else if (target && typeof target === "object")
          index = await pdf.getPageIndex(
            target as Parameters<PdfDocument["getPageIndex"]>[0],
          );
        const page = index === undefined ? undefined : index + 1;
        const title = node.title?.replace(/\s+/g, " ").trim().slice(0, MAX_LABEL_CHARS);
        if (page && Number.isInteger(page) && page >= 1 && page <= pdf.numPages && title)
          labels.set(page, [...(labels.get(page) ?? []), title]);
      } catch {
        // A broken destination drops only its own entry.
      }
      await visit(node.items);
    }
  };
  await visit(await pdf.getOutline());
  return labels;
}

function pageRangeLabel(start: number, end: number): string {
  return start === end ? `Page ${start}` : `Pages ${start}–${end}`;
}

/**
 * Extract a PDF's text locally with pdf.js: no OCR, rendering, network or
 * subprocess. Outline entries become sections (pages before the first entry
 * form their own section); without an outline, each page is a section. Each
 * page's text is preceded by a `[Page N]` line, and pages with no text are
 * listed in `emptyPages`.
 */
export async function extractPdfText(
  data: Uint8Array,
  limits: PdfTextLimits,
): Promise<PdfText> {
  const { getDocument } = await loadPdfJs();
  const task = getDocument({
    // pdf.js transfers the buffer it is given, so it gets its own copy.
    data: new Uint8Array(data),
    ...assetDirectories(),
    // Never compile font programs to code (CVE-2024-4367 class), and stay local.
    isEvalSupported: false,
    useSystemFonts: false,
    disableFontFace: true,
    useWorkerFetch: false,
    enableXfa: false,
    verbosity: 0,
  });
  try {
    let pdf: PdfDocument;
    try {
      pdf = await task.promise;
    } catch (error) {
      const name = (error as { name?: string })?.name;
      if (name === "PasswordException")
        throw new PdfReadError("the PDF is password-protected", { cause: error });
      throw new PdfReadError(
        `the file could not be read as a PDF (${(error as Error)?.message ?? error})`,
        { cause: error },
      );
    }
    if (pdf.numPages > limits.maxPages)
      throw new PdfLimitError(
        `${pdf.numPages} pages, over the ${limits.maxPages}-page limit`,
      );

    const labels = await outlineStarts(pdf);
    const starts = labels.size
      ? [...new Set([1, ...labels.keys()])].sort((a, b) => a - b)
      : Array.from({ length: pdf.numPages }, (_, i) => i + 1);

    const sections: SectionWithSize[] = [];
    const texts: string[] = [];
    const emptyPages: number[] = [];
    let totalChars = 0;
    for (const [index, pageStart] of starts.entries()) {
      const pageEnd = (starts[index + 1] ?? pdf.numPages + 1) - 1;
      const parts: string[] = [];
      let words = 0;
      for (let number = pageStart; number <= pageEnd; number++) {
        const page = await pdf.getPage(number);
        try {
          const text = pageText((await page.getTextContent()).items);
          if (!text) emptyPages.push(number);
          words += countWords(text);
          const part = `[Page ${number}]\n${text}`;
          // Checked per page, so one long section cannot grow past the limit.
          totalChars += part.length + (parts.length ? 2 : 0);
          if (totalChars > limits.maxTextChars)
            throw new PdfLimitError(
              `more than ${limits.maxTextChars} characters of text, the extraction limit`,
            );
          parts.push(part);
        } finally {
          page.cleanup();
        }
      }
      const text = parts.join("\n\n");
      texts.push(text);
      sections.push({
        index,
        label: labels.get(pageStart)?.join(" / ") ?? pageRangeLabel(pageStart, pageEnd),
        spineHref: "",
        startAnchor: null,
        endAnchor: null,
        pageStart,
        pageEnd,
        charCount: text.length,
        wordCount: words,
      });
    }
    return { pageCount: pdf.numPages, emptyPages, sections, texts, totalChars };
  } finally {
    await task.destroy();
  }
}

/**
 * Default wall-clock limit on one PDF extraction (PDF_EXTRACT_TIMEOUT_MS
 * overrides it). It stays under a typical 120-second gateway timeout, so the
 * caller sees this error rather than a dropped request.
 */
export const DEFAULT_PDF_EXTRACT_TIMEOUT_MS = 90_000;

/**
 * Heap limit (V8 old generation) of one PDF worker, in MiB. Without it a
 * hostile PDF could grow the worker's heap to V8's default, several GiB on a
 * 64-bit host, before it ran out. Sized for the largest document the build
 * limits allow (a 64 MiB file, 2,000 pages, 10 million characters): the
 * file's bytes and pdf.js's copy are ArrayBuffers outside this heap; the
 * text is held about three times over as strings, up to 20 MB each in
 * UTF-16 (page text items, joined pages, the reply), and pdf.js's parsed
 * objects for one page at a time stay small. A synthetic 2,000-page,
 * 9.1-million-character, 13 MB PDF failed at a 160 MiB limit and passed at
 * 192, so 512 leaves about 2.5 times that for denser real fonts and content
 * streams while still stopping a runaway well before the host runs short.
 * Raise it here if a real PDF within the build limits hits it.
 */
export const PDF_WORKER_MAX_OLD_GENERATION_MB = 512;

/** How long to wait for a stopped worker to exit before releasing the caller anyway. */
const TERMINATE_GRACE_MS = 2_000;
/**
 * How long after termination `trackExit` waits for the thread's `exit` event
 * before giving up on it. A thread stuck in native code may never exit; the
 * next PDF build must not wait forever.
 */
const EXIT_FALLBACK_MS = 30_000;

/** The parts of a `Worker` the extraction uses; a test can supply a fake. */
export interface PdfWorkerHandle {
  on(event: "message", listener: (message: unknown) => void): unknown;
  on(event: "error", listener: (error: Error) => void): unknown;
  on(event: "exit", listener: (code: number) => void): unknown;
  terminate(): Promise<number>;
}

export interface PdfWorkerOptions {
  /** Wall-clock deadline for the whole extraction, worker start-up included. */
  timeoutMs: number;
  /** Test hook: run this worker module instead of `pdf-worker`. */
  workerUrl?: URL;
  /** Heap limit in MiB; defaults to `PDF_WORKER_MAX_OLD_GENERATION_MB`. */
  maxOldGenerationSizeMb?: number;
  /**
   * Called at once with a promise that resolves when the worker thread has
   * exited, or `EXIT_FALLBACK_MS` after it was terminated if it never does.
   * The returned promise can settle earlier (a terminate() that hangs is
   * given a short grace), so a caller that must not overlap extractions
   * waits for this one too.
   */
  trackExit?: (exited: Promise<void>) => void;
  /** Test hook: build the worker (a fake one) instead of `new Worker`. */
  createWorker?: (url: URL, options: WorkerOptions) => PdfWorkerHandle;
  /** Test hook: overrides `TERMINATE_GRACE_MS`. */
  terminateGraceMs?: number;
  /** Test hook: overrides `EXIT_FALLBACK_MS`. */
  exitFallbackMs?: number;
}

/** What the worker module posts back: the text, or an error rebuilt on this side. */
export type PdfWorkerReply =
  | { ok: true; result: PdfText }
  | { ok: false; kind: "limit" | "read" | "other"; message: string };

const REPLY_KINDS: ReadonlySet<unknown> = new Set(["limit", "read", "other"]);
const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * The reply as a structurally valid `PdfWorkerReply`, or null. The worker is
 * our own code, but a bug in it must fail the call, not hang it.
 */
function parseReply(reply: unknown): PdfWorkerReply | null {
  if (!isObject(reply)) return null;
  if (reply.ok === true) {
    const result = reply.result;
    return isObject(result) &&
      typeof result.pageCount === "number" &&
      typeof result.totalChars === "number" &&
      Array.isArray(result.emptyPages) &&
      Array.isArray(result.sections) &&
      Array.isArray(result.texts)
      ? (reply as PdfWorkerReply)
      : null;
  }
  if (reply.ok === false)
    return REPLY_KINDS.has(reply.kind) && typeof reply.message === "string"
      ? (reply as PdfWorkerReply)
      : null;
  return null;
}

/** The compiled worker beside this module, or its TypeScript source under tsx (tests, `npm run dev`). */
const PDF_WORKER_URL = new URL(
  import.meta.url.endsWith(".ts") ? "./pdf-worker.ts" : "./pdf-worker.js",
  import.meta.url,
);

/**
 * Start the worker. The compiled `.js` worker loads directly. The `.ts`
 * source (tests, `npm run dev`) needs tsx inside the worker thread, and not
 * every Node version passes the parent's `--import tsx` loader on to workers
 * (Node 20 fails with "Unknown file extension .ts"), so register it there
 * first. tsx is a dev dependency and is only resolved on this path.
 */
function spawnWorker(url: URL, options: WorkerOptions): Worker {
  if (!url.pathname.endsWith(".ts")) return new Worker(url, options);
  const tsxApi = import.meta.resolve("tsx/esm/api");
  const bootstrap =
    `import(${JSON.stringify(tsxApi)})` +
    `.then((tsx) => { tsx.register(); return import(${JSON.stringify(url.href)}); });`;
  return new Worker(bootstrap, { ...options, eval: true });
}

/** Bytes whose whole ArrayBuffer can be transferred; a view onto a larger buffer is copied. */
function ownBytes(data: Uint8Array): Uint8Array<ArrayBuffer> {
  return data.buffer instanceof ArrayBuffer &&
    data.byteOffset === 0 &&
    data.byteLength === data.buffer.byteLength
    ? (data as Uint8Array<ArrayBuffer>)
    : data.slice();
}

/**
 * `extractPdfText` in a worker thread with a deadline, so a large or
 * pathological PDF neither blocks the event loop (pdf.js in Node runs its
 * "fake worker" on the calling thread) nor runs forever. The bytes are
 * transferred, not copied: `data` is detached afterwards unless it was a view
 * onto a larger buffer. At the deadline the worker is terminated and the
 * promise rejects with `PdfTimeoutError`; a worker that outgrows its heap
 * limit rejects with `PdfMemoryError`. Limit and read errors keep their
 * types. Each call starts a fresh worker, which loads pdf.js again.
 */
export function extractPdfTextInWorker(
  data: Uint8Array,
  limits: PdfTextLimits,
  options: PdfWorkerOptions,
): Promise<PdfText> {
  const bytes = ownBytes(data);
  const heapLimitMb = options.maxOldGenerationSizeMb ?? PDF_WORKER_MAX_OLD_GENERATION_MB;
  const graceMs = options.terminateGraceMs ?? TERMINATE_GRACE_MS;
  const fallbackMs = options.exitFallbackMs ?? EXIT_FALLBACK_MS;
  return new Promise<PdfText>((resolve, reject) => {
    const workerOptions: WorkerOptions = {
      workerData: {
        data: bytes,
        limits: { maxPages: limits.maxPages, maxTextChars: limits.maxTextChars },
      },
      transferList: [bytes.buffer],
      resourceLimits: { maxOldGenerationSizeMb: heapLimitMb },
    };
    const url = options.workerUrl ?? PDF_WORKER_URL;
    const worker = options.createWorker
      ? options.createWorker(url, workerOptions)
      : spawnWorker(url, workerOptions);
    let threadExited!: () => void;
    const exitEvent = new Promise<void>((done) => (threadExited = done));
    worker.on("exit", () => threadExited());
    let terminated!: () => void;
    const terminating = new Promise<void>((done) => (terminated = done));
    options.trackExit?.(
      terminating.then(() => {
        let fallback: NodeJS.Timeout | undefined;
        const gaveUp = new Promise<void>(
          (done) =>
            (fallback = setTimeout(() => {
              console.error(
                `bookorbit-mcp: a stopped PDF worker had not exited ${fallbackMs} ms after ` +
                  "it was terminated; the next PDF build starts anyway.",
              );
              done();
            }, fallbackMs)),
        );
        return Promise.race([exitEvent, gaveUp]).finally(() => clearTimeout(fallback));
      }),
    );
    let settled = false;
    // Stop the thread before settling, so at most one extraction runs at a
    // time; a thread stuck in native code gets a short grace, then the
    // caller is released, and `trackExit` reports when the thread is gone.
    const settle = (outcome: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      let grace: NodeJS.Timeout | undefined;
      terminated();
      void Promise.race([
        worker.terminate(),
        new Promise((done) => (grace = setTimeout(done, graceMs))),
      ])
        .catch(() => undefined)
        .finally(() => {
          clearTimeout(grace);
          // A throw here would be an unhandled rejection and leave the caller pending.
          try {
            outcome();
          } catch (error) {
            reject(error);
          }
        });
    };
    const deadline = setTimeout(
      () => settle(() => reject(new PdfTimeoutError(options.timeoutMs))),
      options.timeoutMs,
    );
    worker.on("message", (message: unknown) =>
      settle(() => {
        const reply = parseReply(message);
        if (!reply)
          reject(
            new Error("PDF text extraction failed: the worker sent a malformed reply"),
          );
        else if (reply.ok) resolve(reply.result);
        else if (reply.kind === "limit") reject(new PdfLimitError(reply.message));
        else if (reply.kind === "read") reject(new PdfReadError(reply.message));
        else reject(new Error(`PDF text extraction failed: ${reply.message}`));
      }),
    );
    worker.on("error", (error) =>
      settle(() =>
        reject(
          (error as NodeJS.ErrnoException)?.code === "ERR_WORKER_OUT_OF_MEMORY"
            ? new PdfMemoryError(heapLimitMb)
            : new Error(`PDF text extraction failed: ${error?.message ?? error}`, {
                cause: error,
              }),
        ),
      ),
    );
    worker.on("exit", (code) =>
      settle(() =>
        reject(new Error(`PDF text extraction stopped unexpectedly (exit code ${code})`)),
      ),
    );
  });
}
