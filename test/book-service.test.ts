import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { BookCache } from "../src/cache.js";
import {
  annotationChapterTitle,
  BookService,
  EPUB_BUILD_LIMITS,
  PDF_BUILD_LIMITS,
  type EpubBuildLimits,
  type BookServiceOptions,
  type PdfBuildLimits,
} from "../src/book-service.js";
import { extractPdfTextInWorker } from "../src/pdf-text.js";
import { makePdf } from "./pdf-fixture.js";
import { ResponseTooLargeError, type BookOrbitClient } from "../src/bookorbit-client.js";
import type { EpubInfo } from "../src/types.js";

const info: EpubInfo = JSON.parse(
  readFileSync(
    fileURLToPath(new URL("./fixtures/epub-info.json", import.meta.url)),
    "utf8",
  ),
);
const chapterXhtml = readFileSync(
  fileURLToPath(new URL("./fixtures/chapter-bundle.xhtml", import.meta.url)),
  "utf8",
);
const epub = (id = 901, role = "PRIMARY") => ({
  id,
  format: "EPUB",
  role,
  sizeBytes: 123,
  filename: `${id}.epub`,
  absolutePath: null,
  durationSeconds: null,
  fileHash: "synthetic-hash-1" as string | null,
  contentVersion: "2026-10-01T00:00:00.000Z" as string | null,
  mediaOverlay: undefined as unknown,
});

const pdfFile = (id = 950, role = "PRIMARY") => ({
  ...epub(id, role),
  format: "PDF",
  filename: `${id}.pdf`,
});
const syntheticPdf = makePdf({
  pages: [
    ["Synthetic front matter."],
    ["Chapter one text about lighthouses."],
    [],
    ["Chapter two text about lighthouses again."],
  ],
  outline: [
    { title: "One", page: 2 },
    { title: "Two", page: 4 },
  ],
});

async function freshService(
  t: TestContext,
  dir?: string,
  limits?: Partial<EpubBuildLimits>,
  pdfLimits?: Partial<PdfBuildLimits>,
  options?: BookServiceOptions,
) {
  dir ??= await mkdtemp(join(tmpdir(), "bookorbit-test-"));
  t.after(() => rm(dir!, { recursive: true, force: true }));
  const state = {
    files: [epub()],
    updatedAt: "2026-10-02T00:00:00Z",
    namespace: "server-a-user-a",
    libraryId: 1,
    bookCalls: 0,
    denied: false,
    now: 0,
    info,
    active: 0,
    peak: 0,
    delay: 0,
    onInfo: undefined as (() => Promise<void>) | undefined,
    onFetch: undefined as (() => void) | undefined,
    afterBookRead: undefined as (() => void) | undefined,
    failPath: undefined as string | undefined,
    body: undefined as string | undefined,
    pdf: syntheticPdf,
    pdfDelay: 0,
    pdfActive: 0,
    pdfPeak: 0,
    onPdfFetch: undefined as (() => void) | undefined,
  };
  const pdfFetches: Array<{ fileId: number; maxBytes: number }> = [];
  const fileFetches: Array<{ bookId: number; fileId: number | undefined; path: string }> =
    [];
  const infoRequests: Array<{ bookId: number; fileId: number | undefined }> = [];
  const infoFetches: number[] = [];
  const client = {
    async getBook(id: number) {
      state.bookCalls++;
      if (state.denied) throw new Error("403 forbidden");
      const book = {
        id,
        libraryId: state.libraryId,
        title: "Synthetic PDF Title",
        authors: [
          { id: 1, name: "Synthetic Author" },
          { id: 2, name: "Second Author" },
        ],
        files: state.files.map((file) => ({ ...file })),
        updatedAt: state.updatedAt,
      };
      state.afterBookRead?.();
      return book;
    },
    async getBookFileContent(fileId: number, maxBytes: number) {
      pdfFetches.push({ fileId, maxBytes });
      state.onPdfFetch?.();
      state.pdfActive++;
      state.pdfPeak = Math.max(state.pdfPeak, state.pdfActive);
      try {
        if (state.pdf.length === 0)
          throw new ResponseTooLargeError("/books/files/950/serve", maxBytes);
        if (state.pdfDelay)
          await new Promise((resolve) => setTimeout(resolve, state.pdfDelay));
        // A fresh buffer per download, as from the network: extraction takes ownership of it.
        return state.pdf.slice();
      } finally {
        state.pdfActive--;
      }
    },
    async getCacheNamespace() {
      return state.namespace;
    },
    async getEpubInfo(bookId: number, fileId?: number) {
      infoRequests.push({ bookId, fileId });
      infoFetches.push(fileId!);
      await state.onInfo?.();
      return state.info;
    },
    async getEpubFile(bookId: number, path: string, fileId?: number) {
      fileFetches.push({ bookId, fileId, path });
      state.onFetch?.();
      state.active++;
      state.peak = Math.max(state.peak, state.active);
      try {
        if (path === state.failPath) throw new Error(`synthetic failure on ${path}`);
        if (state.delay) await new Promise((resolve) => setTimeout(resolve, state.delay));
        if (state.body !== undefined) return state.body;
        return path.endsWith("bundle.xhtml")
          ? chapterXhtml
          : `<html><body><p>Content of ${path} from file ${fileId}</p></body></html>`;
      } finally {
        state.active--;
      }
    },
  } as unknown as BookOrbitClient;
  const cache = new BookCache(dir, () => state.now);
  return {
    dir,
    cache,
    client,
    service: new BookService(client, cache, limits, pdfLimits, options),
    state,
    fileFetches,
    pdfFetches,
    infoFetches,
    infoRequests,
  };
}

function barrier() {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { wait, release };
}

async function diskFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  return (
    await Promise.all(
      entries.map((entry) =>
        entry.isDirectory() ? diskFiles(join(dir, entry.name)) : [join(dir, entry.name)],
      ),
    )
  ).flat();
}

test("parses, measures, and preserves bundled section extraction", async (t) => {
  const { service } = await freshService(t);
  const parsed = await service.getParsedBook(327);
  assert.equal(parsed.title, "Sample Book");
  assert.equal(parsed.author, "Test Author");
  assert.equal(parsed.fileId, 901);
  assert.ok(parsed.sections.length >= 10);
  assert.ok(parsed.totalChars > 0);
  const bundled = parsed.sections.filter((s) => s.spineHref.endsWith("bundle.xhtml"));
  const first = await service.getSectionText(327, bundled[0].index);
  const second = await service.getSectionText(327, bundled[1].index);
  assert.ok(first.length > 100);
  assert.notEqual(first.slice(0, 100), second.slice(0, 100));
});

test("cached operations reauthorize without refetching XHTML", async (t) => {
  const { service, state, fileFetches } = await freshService(t);
  await service.getParsedBook(327);
  const count = fileFetches.length;
  await service.getParsedBook(327);
  await service.getSectionText(327, 0);
  await service.searchInBook(327, "the", 5);
  // Four authorizations plus the build's re-check before publishing.
  assert.equal(state.bookCalls, 5);
  assert.equal(fileFetches.length, count);
});

test("selects the sole EPUB attachment when primary is PDF", async (t) => {
  const { service, state, infoFetches, fileFetches } = await freshService(t);
  state.files = [{ ...epub(800), format: "PDF" }, epub(902, "ALTERNATIVE")];
  assert.equal((await service.getParsedBook(327)).fileId, 902);
  assert.deepEqual(infoFetches, [902]);
  assert.ok(fileFetches.every((call) => call.fileId === 902));
});

test("prefers the primary EPUB over other EPUB files", async (t) => {
  const { service, state } = await freshService(t);
  state.files = [epub(902, "ALTERNATIVE"), epub(903)];
  assert.equal((await service.getParsedBook(327)).fileId, 903);
});

test("explicit file selection is forwarded by every content operation", async (t) => {
  const { service, state, infoFetches, fileFetches } = await freshService(t);
  state.files = [epub(), epub(902, "ALTERNATIVE")];
  assert.equal((await service.getParsedBook(327, 902)).fileId, 902);
  await service.getSectionText(327, 0, 902);
  await service.searchInBook(327, "the", 2, true, 902);
  assert.deepEqual(infoFetches, [902]);
  assert.ok(fileFetches.every((call) => call.fileId === 902));
});

for (const [label, files, selection, error] of [
  ["foreign file", [epub()], 999, /belong/i],
  ["non-EPUB/PDF file", [{ ...epub(), format: "MOBI" }], 901, /not an EPUB or PDF/i],
  ["no EPUB or PDF", [{ ...epub(), format: "MOBI" }], undefined, /no EPUB or PDF/i],
  [
    "ambiguous EPUBs alongside a PDF",
    [epub(901, "ALTERNATIVE"), epub(902, "ALTERNATIVE"), pdfFile()],
    undefined,
    /multiple EPUB.*fileId/i,
  ],
  [
    "ambiguous PDFs",
    [pdfFile(950, "ALTERNATIVE"), pdfFile(951, "ALTERNATIVE")],
    undefined,
    /multiple PDF.*fileId/i,
  ],
  [
    "a format containing pdf",
    [{ ...epub(), format: "pdf-x" }],
    901,
    /not an EPUB or PDF/i,
  ],
  [
    "ambiguous alternatives",
    [epub(901, "ALTERNATIVE"), epub(902, "ALTERNATIVE")],
    undefined,
    /fileId/i,
  ],
] as const) {
  test(`rejects ${label} before fetching content`, async (t) => {
    const { service, state, fileFetches, pdfFetches } = await freshService(t);
    state.files = [...files];
    await assert.rejects(service.getParsedBook(327, selection), error);
    assert.equal(fileFetches.length, 0);
    assert.equal(pdfFetches.length, 0);
  });
}

for (const field of [
  "updatedAt",
  "sizeBytes",
  "filename",
  "role",
  "fileHash",
  "contentVersion",
] as const) {
  test(`rebuilds when ${field} metadata changes`, async (t) => {
    const { service, state, infoFetches } = await freshService(t);
    await service.getParsedBook(327);
    if (field === "updatedAt") state.updatedAt = "2026-10-03T00:00:00Z";
    else if (field === "sizeBytes") state.files[0].sizeBytes++;
    else state.files[0][field] += "-changed";
    await service.getParsedBook(327);
    assert.equal(infoFetches.length, 2);
  });
}

test("a file replaced in place (same updatedAt and size, new fileHash) is re-extracted", async (t) => {
  const { service, state, infoFetches } = await freshService(t);
  await service.getParsedBook(327);
  state.files = [{ ...state.files[0], fileHash: "synthetic-hash-2" }];
  await service.getParsedBook(327);
  assert.equal(infoFetches.length, 2);
  await service.getParsedBook(327);
  assert.equal(infoFetches.length, 2, "the rebuilt cache is reused");
});

test("files without fileHash or contentVersion still cache", async (t) => {
  const { service, state, infoFetches } = await freshService(t);
  state.files = [{ ...epub(), fileHash: null, contentVersion: null }];
  await service.getParsedBook(327);
  await service.getParsedBook(327);
  assert.equal(infoFetches.length, 1);
});

test("a book that changes mid-build is discarded, not published", async (t) => {
  const { service, state, dir, infoFetches } = await freshService(t);
  state.onFetch = () => {
    state.files = [{ ...state.files[0], fileHash: "synthetic-hash-2" }];
  };
  await assert.rejects(
    service.getParsedBook(327),
    /changed while its text was being extracted; try again/,
  );
  assert.ok(!(await diskFiles(dir)).some((path) => path.endsWith("book.json")));
  state.onFetch = undefined;
  const parsed = await service.getParsedBook(327);
  assert.ok(parsed.sections.length > 0);
  assert.equal(infoFetches.length, 2);
  await service.getParsedBook(327);
  assert.equal(infoFetches.length, 2, "the consistent rebuild is cached");
});

test("losing access mid-build publishes nothing", async (t) => {
  const { service, state, dir } = await freshService(t);
  state.onFetch = () => {
    state.denied = true;
  };
  await assert.rejects(service.getParsedBook(327), /403/);
  assert.ok(!(await diskFiles(dir)).some((path) => path.endsWith("book.json")));
});

test("expires cached content after 24 hours", async (t) => {
  const { service, state, infoFetches } = await freshService(t);
  await service.getParsedBook(327);
  state.now = 24 * 60 * 60 * 1000;
  await service.getParsedBook(327);
  assert.equal(infoFetches.length, 1);
  state.now++;
  await service.getParsedBook(327);
  assert.equal(infoFetches.length, 2);
});

for (const damage of [
  "missing section",
  "corrupt section",
  "bad metadata JSON",
  "bad metadata schema",
] as const) {
  test(`rebuilds ${damage} even when a metadata file exists`, async (t) => {
    const { service, dir, infoFetches } = await freshService(t);
    const original = await service.getSectionText(327, 0);
    const paths = await diskFiles(dir);
    const section = paths.find((path) => /section-000\./.test(path))!;
    const meta = paths.find((path) => path.endsWith("book.json"))!;
    if (damage === "missing section") await rm(section);
    else if (damage === "corrupt section")
      await writeFile(section, '{"text":"tampered"}');
    else await writeFile(meta, damage === "bad metadata JSON" ? "{" : "{}");
    assert.equal(await service.getSectionText(327, 0), original);
    assert.equal(infoFetches.length, 2);
  });
}

test("server and user namespaces cannot share cached content", async (t) => {
  const { service, state, infoFetches } = await freshService(t);
  await service.getParsedBook(327);
  state.namespace = "server-a-user-b";
  await service.getParsedBook(327);
  state.namespace = "server-b-user-b";
  await service.getParsedBook(327);
  state.namespace = "server-a-user-a";
  await service.getParsedBook(327);
  assert.equal(infoFetches.length, 3);
});

test("cached content is never returned after access is denied", async (t) => {
  const { service, state } = await freshService(t);
  await service.getParsedBook(327);
  state.denied = true;
  await assert.rejects(service.getParsedBook(327), /403/);
  await assert.rejects(service.getSectionText(327, 0), /403/);
  await assert.rejects(service.searchInBook(327, "the"), /403/);
});

test("cold builds fetch no more than four spine files at once", async (t) => {
  const { service, state, fileFetches } = await freshService(t);
  state.info = {
    ...info,
    toc: null,
    spine: Array.from({ length: 11 }, (_, i) => ({
      idref: `part${i}`,
      href: `part${i}.xhtml`,
      mediaType: "application/xhtml+xml",
      linear: true,
    })),
  };
  state.delay = 10;
  const parsed = await service.getParsedBook(327);
  assert.equal(parsed.sections.length, 11);
  assert.equal(fileFetches.length, 11);
  assert.ok(state.peak <= 4, `peak simultaneous fetches: ${state.peak}`);
});

test("search results retain text offsets and percentages", async (t) => {
  const { service } = await freshService(t);
  const { hits } = await service.searchInBook(327, "the", 5);
  assert.ok(hits.length > 0 && hits.length <= 5);
  for (const hit of hits) {
    const text = await service.getSectionText(327, hit.sectionIndex);
    assert.equal(text.slice(hit.charOffset, hit.charOffset + 3).toLowerCase(), "the");
    assert.ok(hit.approxBookPercent >= 0 && hit.approxBookPercent <= 100);
  }
});

test("reads native lowercase EPUB format and primary role values", async (t) => {
  const { service, state } = await freshService(t);
  state.files = [
    { ...epub(902, "content"), format: "epub" },
    { ...epub(903, "primary"), format: "epub" },
  ];
  assert.equal((await service.getParsedBook(327)).fileId, 903);
  assert.equal((await service.getParsedBook(327, 902)).fileId, 902);
});

test("concurrent file builds share the four-fetch limit", async (t) => {
  const { service, state } = await freshService(t);
  state.files = [epub(), epub(902, "content")];
  state.delay = 10;
  await Promise.all([service.getParsedBook(327, 901), service.getParsedBook(327, 902)]);
  assert.ok(state.peak <= 4, `peak simultaneous fetches across builds: ${state.peak}`);
});

test("a waiting implicit call reselects the primary after it changes", async (t) => {
  const { service, state, infoFetches } = await freshService(t);
  const entered = barrier();
  const resume = barrier();
  t.after(resume.release);
  state.files = [epub(), epub(902, "ALTERNATIVE")];
  state.onInfo = async () => {
    entered.release();
    await resume.wait;
  };
  const first = service.getParsedBook(327, 901);
  await entered.wait;
  const revised = service.getParsedBook(327);
  const rejected = assert.rejects(first, /changed while its text was being extracted/);
  assert.equal(state.bookCalls, 1);
  state.files = [epub(901, "ALTERNATIVE"), epub(902)];
  resume.release();
  await rejected;
  assert.equal((await revised).fileId, 902);
  assert.deepEqual(infoFetches, [901, 902]);
});

test("a waiting text read rechecks access after the preceding build loses it", async (t) => {
  const { service, state, infoFetches } = await freshService(t);
  const entered = barrier();
  const resume = barrier();
  t.after(resume.release);
  state.onInfo = async () => {
    entered.release();
    await resume.wait;
  };
  const authorized = service.getParsedBook(327);
  await entered.wait;
  const waiting = service.getParsedBook(327, 901);
  const rejected = Promise.all([
    assert.rejects(authorized, /403/),
    assert.rejects(waiting, /403/),
  ]);
  assert.equal(state.bookCalls, 1);
  state.denied = true;
  resume.release();
  await rejected;
  assert.equal(state.bookCalls, 3);
  assert.deepEqual(infoFetches, [901]);
});

test("keeps book 327 in EPUB endpoint routes and selects file 69 separately", async (t) => {
  const { service, state, infoRequests, fileFetches } = await freshService(t);
  state.files = [epub(), epub(69, "content")];
  await service.getParsedBook(327, 69);
  assert.deepEqual(
    {
      info: infoRequests,
      fileIdentities: [
        ...new Set(fileFetches.map(({ bookId, fileId }) => `${bookId}/${fileId}`)),
      ],
    },
    {
      info: [{ bookId: 327, fileId: 69 }],
      fileIdentities: ["327/69"],
    },
  );
  assert.ok(fileFetches.length > 0);
});

const spineOnly = (count: number): EpubInfo => ({
  ...info,
  toc: null,
  spine: Array.from({ length: count }, (_, i) => ({
    idref: `part${i}`,
    href: `part${i}.xhtml`,
    mediaType: "application/xhtml+xml",
    linear: true,
  })),
});

test("EPUB build limits default to the documented generous values", () => {
  assert.deepEqual(EPUB_BUILD_LIMITS, {
    maxSections: 2000,
    maxSpineFiles: 1000,
    maxXhtmlBytes: 64 * 1024 * 1024,
    maxTextChars: 32_000_000,
    maxAnnotationXhtmlBytes: 8 * 1024 * 1024,
  });
});

test("an EPUB over the section limit is refused before any XHTML is fetched", async (t) => {
  const { service, state, fileFetches, dir } = await freshService(t, undefined, {
    maxSections: 5,
  });
  state.info = spineOnly(6);
  await assert.rejects(
    service.getParsedBook(327),
    /6 sections, over the 5-section limit/,
  );
  assert.equal(fileFetches.length, 0);
  assert.deepEqual(await diskFiles(dir), []);
  state.info = spineOnly(5);
  assert.equal((await service.getParsedBook(327)).sections.length, 5);
});

test("an EPUB over the spine file limit is refused before any XHTML is fetched", async (t) => {
  const { service, state, fileFetches } = await freshService(t, undefined, {
    maxSpineFiles: 3,
  });
  state.info = spineOnly(4);
  await assert.rejects(
    service.getParsedBook(327),
    /4 spine files, over the 3-file limit/,
  );
  assert.equal(fileFetches.length, 0);
});

test("XHTML past the byte limit stops the build and schedules no more fetches", async (t) => {
  const { service, state, fileFetches, dir } = await freshService(t, undefined, {
    maxXhtmlBytes: 2500,
  });
  state.info = spineOnly(20);
  // Multi-byte text: 1,000 bytes per file, so the third file crosses the limit.
  state.body = `<html><body><p>${"é".repeat(483)}a</p></body></html>`;
  assert.equal(Buffer.byteLength(state.body), 1000);
  await assert.rejects(service.getParsedBook(327), /XHTML over the 2500-byte limit/);
  assert.ok(fileFetches.length < 20, `fetched ${fileFetches.length} of 20`);
  assert.deepEqual(await diskFiles(dir), []);
});

test("extracted text past the character limit is refused and not cached", async (t) => {
  const { service, state, dir } = await freshService(t, undefined, {
    maxTextChars: 250,
  });
  state.info = spineOnly(3);
  state.body = `<html><body><p>${"a".repeat(100)}</p></body></html>`;
  await assert.rejects(
    service.getParsedBook(327),
    /more than 250 characters of text, the extraction limit/,
  );
  assert.deepEqual(await diskFiles(dir), []);
});

test("one failed spine fetch stops scheduling the remaining fetches", async (t) => {
  const { service, state, fileFetches } = await freshService(t);
  state.info = spineOnly(20);
  state.delay = 10;
  state.failPath = "part0.xhtml";
  await assert.rejects(service.getParsedBook(327), /synthetic failure on part0.xhtml/);
  // Give any still-running workers time to (wrongly) pick up more files.
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.ok(
    fileFetches.length <= 4,
    `fetched ${fileFetches.length} files after a failure`,
  );
});

test("getBookText pages the whole book with exact continuation and section marks", async (t) => {
  const { service, state } = await freshService(t);
  const parsed = await service.getParsedBook(327);
  const texts = await Promise.all(
    parsed.sections.map((section) => service.getSectionText(327, section.index)),
  );
  const whole = texts.join("\n\n");
  let offset: number | null = 0;
  let joined = "";
  const starts = new Map<number, number>();
  let pages = 0;
  while (offset !== null) {
    const page = await service.getBookText(327, offset, 700);
    pages++;
    assert.equal(page.offset, offset);
    assert.equal(page.totalChars, whole.length);
    assert.ok(page.returnedChars <= 700);
    assert.equal(page.text, whole.slice(offset, offset + 700));
    for (const mark of page.sections) {
      // Each mark points into this page's text and back into get_chapter's coordinates.
      assert.equal(mark.label, parsed.sections[mark.chapter].label);
      const n = Math.min(20, texts[mark.chapter].length - mark.chapterOffset);
      assert.equal(
        page.text.slice(mark.textOffset, mark.textOffset + n),
        texts[mark.chapter].slice(mark.chapterOffset, mark.chapterOffset + n),
      );
      assert.equal(mark.continued, mark.chapterOffset > 0);
      if (!mark.continued) starts.set(mark.chapter, offset + mark.textOffset);
    }
    joined += page.text;
    offset = page.nextOffset;
    assert.equal(page.hasMore, offset !== null);
  }
  assert.equal(joined, whole, "no characters lost or duplicated");
  assert.ok(pages > 2);
  // Every section start is marked exactly where the section begins.
  let at = 0;
  for (const [index, text] of texts.entries()) {
    assert.equal(starts.get(index), at, `section ${index} start`);
    at += text.length + 2;
  }
  // One authorization per page plus the build's re-check; no second snapshot per page.
  assert.equal(state.bookCalls, 1 + 1 + texts.length + pages);
});

test("getBookText past the end returns no text and no next offset", async (t) => {
  const { service } = await freshService(t);
  const first = await service.getBookText(327, 0, 10);
  const end = await service.getBookText(327, first.totalChars + 50, 10);
  assert.equal(end.offset, first.totalChars);
  assert.equal(end.text, "");
  assert.equal(end.returnedChars, 0);
  assert.equal(end.hasMore, false);
  assert.equal(end.nextOffset, null);
  assert.deepEqual(end.sections, []);
});

// --- PDF -------------------------------------------------------------------

test("a PDF-only book is downloaded once through the serve route and cached", async (t) => {
  const { service, state, pdfFetches, infoFetches } = await freshService(t);
  state.files = [pdfFile()];
  const parsed = await service.getParsedBook(327);
  assert.equal(parsed.format, "pdf");
  assert.equal(parsed.fileId, 950);
  assert.equal(parsed.title, "Synthetic PDF Title");
  assert.equal(parsed.author, "Synthetic Author, Second Author");
  assert.equal(parsed.pageCount, 4);
  assert.deepEqual(parsed.emptyPages, [3]);
  assert.deepEqual(
    parsed.sections.map((s) => [s.label, s.pageStart, s.pageEnd]),
    [
      ["Page 1", 1, 1],
      ["One", 2, 3],
      ["Two", 4, 4],
    ],
  );
  assert.deepEqual(pdfFetches, [{ fileId: 950, maxBytes: PDF_BUILD_LIMITS.maxPdfBytes }]);
  assert.deepEqual(infoFetches, [], "the EPUB reader routes are never used for a PDF");
  const text = await service.getSectionText(327, 1);
  assert.match(text, /^\[Page 2\]\nChapter one text about lighthouses\./);
  // A cache hit re-authorizes but does not download again.
  assert.deepEqual((await service.getParsedBook(327)).sections, parsed.sections);
  assert.equal(pdfFetches.length, 1);
});

test("EPUB is preferred over PDF; a sole or primary PDF is the fallback; fileId picks a PDF", async (t) => {
  const { service, state, pdfFetches } = await freshService(t);
  state.files = [pdfFile(950), epub(902, "ALTERNATIVE")];
  assert.equal((await service.getParsedBook(327)).format, "epub");
  assert.equal(pdfFetches.length, 0);
  assert.equal((await service.getParsedBook(327, 950)).format, "pdf");
  state.files = [pdfFile(951, "ALTERNATIVE"), pdfFile(952)];
  assert.equal((await service.getParsedBook(327)).fileId, 952, "primary PDF");
  state.files = [pdfFile(953, "ALTERNATIVE"), { ...epub(954), format: "MOBI" }];
  assert.equal((await service.getParsedBook(327)).fileId, 953, "sole PDF");
});

test("lowercase pdf formats and roles are read", async (t) => {
  const { service, state } = await freshService(t);
  state.files = [{ ...pdfFile(), format: "pdf", role: "primary" }];
  assert.equal((await service.getParsedBook(327)).format, "pdf");
});

test("PDF build limits default to the documented values", () => {
  assert.deepEqual(PDF_BUILD_LIMITS, {
    maxPdfBytes: 64 * 1024 * 1024,
    maxPages: 2000,
    maxTextChars: 10_000_000,
    extractTimeoutMs: 90_000,
  });
});

test("a PDF extraction past the deadline fails naming the limit and caches nothing", async (t) => {
  const { service, state, dir } = await freshService(t, undefined, undefined, {
    extractTimeoutMs: 1,
  });
  state.files = [pdfFile()];
  await assert.rejects(
    service.getParsedBook(327),
    /^Error: Book 327's PDF took too long to extract: it ran past the 1 ms limit \(PDF_EXTRACT_TIMEOUT_MS\)\. Nothing was cached\.$/,
  );
  assert.ok(!(await diskFiles(dir)).some((path) => path.endsWith("book.json")));
});

test("a timed-out PDF build releases its slot, so the queued build runs", async (t) => {
  const hung = new URL("./fixtures/hung-pdf-worker.mjs", import.meta.url);
  const calls: number[] = [];
  let firstStarted!: () => void;
  const firstExtractionStarted = new Promise<void>((resolve) => (firstStarted = resolve));
  const { service, state, pdfFetches } = await freshService(
    t,
    undefined,
    undefined,
    undefined,
    {
      // The first extraction hangs until its 300 ms deadline; later ones are real.
      extractPdf: (data, limits) => {
        if (calls.push(calls.length) > 1)
          return extractPdfTextInWorker(data, limits, {
            timeoutMs: limits.extractTimeoutMs,
          });
        firstStarted();
        return extractPdfTextInWorker(data, limits, { timeoutMs: 300, workerUrl: hung });
      },
    },
  );
  state.files = [pdfFile(950), pdfFile(951, "ALTERNATIVE")];
  // Queue the second build only once the first holds the slot. Started together,
  // the second sometimes reached the PDF queue first and was the one that hung.
  const [hungBuild, queued] = await Promise.allSettled([
    service.getParsedBook(327, 950),
    firstExtractionStarted.then(() => service.getParsedBook(327, 951)),
  ]);
  assert.equal(hungBuild.status, "rejected");
  assert.match(String(hungBuild.reason), /took too long to extract: .*300 ms limit/);
  assert.equal(queued.status, "fulfilled");
  assert.equal(queued.value.fileId, 951);
  assert.deepEqual(
    pdfFetches.map((f) => f.fileId),
    [950, 951],
  );
  // Nothing was cached for the timed-out file, so a retry extracts it again.
  assert.equal((await service.getParsedBook(327, 950)).fileId, 950);
  assert.equal(calls.length, 3);
});

test("a PDF extraction that runs out of worker heap is a clear tool error and caches nothing", async (t) => {
  const hog = new URL("./fixtures/memory-hog-pdf-worker.mjs", import.meta.url);
  const { service, state, dir } = await freshService(t, undefined, undefined, undefined, {
    extractPdf: (data, limits) =>
      extractPdfTextInWorker(data, limits, {
        timeoutMs: limits.extractTimeoutMs,
        workerUrl: hog,
        maxOldGenerationSizeMb: 16,
      }),
  });
  state.files = [pdfFile()];
  await assert.rejects(
    service.getParsedBook(327),
    /^Error: Book 327's PDF ran out of memory while its text was extracted: it needed more than the 16 MiB worker heap limit\. Nothing was cached\.$/,
  );
  assert.ok(!(await diskFiles(dir)).some((path) => path.endsWith("book.json")));
});

test("a PDF build keeps its slot until the worker thread has exited, so extractions never overlap", async (t) => {
  let releaseThread!: () => void;
  const threadExited = new Promise<void>((resolve) => (releaseThread = resolve));
  let firstStarted!: () => void;
  const firstExtractionStarted = new Promise<void>((resolve) => (firstStarted = resolve));
  const started: number[] = [];
  const { service, state } = await freshService(t, undefined, undefined, undefined, {
    extractPdf: async (data, limits, holdSlot) => {
      started.push(started.length);
      // The first worker's thread outlives its extraction, as when terminate() hangs.
      if (started.length === 1) {
        holdSlot(threadExited);
        firstStarted();
      }
      return extractPdfTextInWorker(data, limits, { timeoutMs: limits.extractTimeoutMs });
    },
  });
  state.files = [pdfFile(950), pdfFile(951, "ALTERNATIVE")];
  const first = service.getParsedBook(327, 950);
  // Start the second build only once the first holds the slot. Starting both at
  // once let the second sometimes reach the PDF queue first; it then held the
  // slot until releaseThread(), which this test only calls after the first
  // build resolves, so the test deadlocked with nothing left to run.
  await firstExtractionStarted;
  const second = service.getParsedBook(327, 951);
  assert.equal((await first).fileId, 950, "the first caller is not held up");
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual(started, [0], "the second extraction waits for the first thread");
  releaseThread();
  assert.equal((await second).fileId, 951);
  assert.deepEqual(started, [0, 1]);
});

test("a PDF whose recorded size is over the download limit is refused before downloading", async (t) => {
  const { service, state, pdfFetches } = await freshService(t, undefined, undefined, {
    maxPdfBytes: 1000,
  });
  state.files = [{ ...pdfFile(), sizeBytes: 1001 }];
  await assert.rejects(
    service.getParsedBook(327),
    /Book 327's PDF is too large to extract: .*1000-byte download limit/,
  );
  assert.equal(pdfFetches.length, 0);
});

test("the download limit is passed to the client, and page and text limits name the limit", async (t) => {
  const { service, state, pdfFetches, dir } = await freshService(
    t,
    undefined,
    undefined,
    {
      maxPdfBytes: 50_000,
      maxPages: 3,
    },
  );
  state.files = [pdfFile()];
  await assert.rejects(
    service.getParsedBook(327),
    /Book 327's PDF is too large to extract: 4 pages, over the 3-page limit/,
  );
  assert.equal(pdfFetches[0].maxBytes, 50_000);
  assert.ok(!(await diskFiles(dir)).some((path) => path.endsWith("book.json")));
});

test("an unreadable PDF fails with a clear error and is not cached", async (t) => {
  const { service, state, dir } = await freshService(t);
  state.files = [pdfFile()];
  state.pdf = new TextEncoder().encode("this is not a PDF");
  await assert.rejects(service.getParsedBook(327), /Book 327's PDF could not be read/);
  assert.ok(!(await diskFiles(dir)).some((path) => path.endsWith("book.json")));
});

test("a PDF replaced while it is extracted is discarded, not published", async (t) => {
  const { service, state, dir } = await freshService(t);
  state.files = [pdfFile()];
  state.onPdfFetch = () => {
    state.files = [{ ...state.files[0], fileHash: "synthetic-hash-2" }];
  };
  await assert.rejects(
    service.getParsedBook(327),
    /changed while its text was being extracted; try again/,
  );
  assert.ok(!(await diskFiles(dir)).some((path) => path.endsWith("book.json")));
});

test("PDF builds run one at a time, and concurrent callers of one PDF share a build", async (t) => {
  const { service, state, pdfFetches } = await freshService(t);
  state.files = [pdfFile(950), pdfFile(951, "ALTERNATIVE")];
  state.pdfDelay = 20;
  await Promise.all([
    service.getParsedBook(327, 950),
    service.getParsedBook(327, 950),
    service.getParsedBook(327, 951),
  ]);
  assert.equal(state.pdfPeak, 1);
  assert.deepEqual(pdfFetches.map((f) => f.fileId).sort(), [950, 951]);
});

test("PDF search hits carry the page they are on", async (t) => {
  const { service, state } = await freshService(t);
  state.files = [pdfFile()];
  const { hits, format } = await service.searchInBook(327, "lighthouses", 10);
  assert.equal(format, "pdf");
  assert.deepEqual(
    hits.map((hit) => [hit.sectionIndex, hit.page]),
    [
      [1, 2],
      [2, 4],
    ],
  );
  const epubBook = await freshService(t);
  const { hits: epubHits } = await epubBook.service.searchInBook(327, "the", 1);
  assert.equal(epubHits[0].page, undefined);
});

test("getBookText pages a PDF with page ranges on each section mark", async (t) => {
  const { service, state } = await freshService(t);
  state.files = [pdfFile()];
  const page = await service.getBookText(327, 0, 100_000);
  assert.equal(page.format, "pdf");
  assert.equal(page.hasMore, false);
  assert.match(page.text, /\[Page 1\][\s\S]*\[Page 4\]/);
  assert.deepEqual(
    page.sections.map((s) => [s.chapter, s.pageStart, s.pageEnd]),
    [
      [0, 1, 1],
      [1, 2, 3],
      [2, 4, 4],
    ],
  );
  assert.deepEqual(page.emptyPages, [3]);
});

test("a PDF download cut off at the byte limit is reported as too large", async (t) => {
  const { service, state } = await freshService(t);
  state.files = [{ ...pdfFile(), sizeBytes: null }];
  state.pdf = new Uint8Array();
  await assert.rejects(
    service.getParsedBook(327),
    /Book 327's PDF is too large to extract: over the 67108864-byte download limit \(64 MiB\)/,
  );
});

test("a published build sweeps the cache, removing old parser versions and keeping current text", async (t) => {
  const { service, cache, fileFetches } = await freshService(t);
  const stale = {
    namespace: "server-a-user-a",
    bookId: 327,
    fileId: 901,
    fingerprint: "an-old-fingerprint",
    parserVersion: "toc-v2",
  };
  const parsed = {
    bookId: 327,
    fileId: 901,
    format: "epub" as const,
    title: "Old",
    author: "Old",
    totalChars: 3,
    sections: [
      {
        index: 0,
        label: "Old",
        spineHref: "old.xhtml",
        startAnchor: null,
        endAnchor: null,
        charCount: 3,
        wordCount: 1,
      },
    ],
  };
  // toc-v3 text could start with a leaked "<!DOCTYPE html>"; toc-v4 fixed it.
  const leaked = { ...stale, parserVersion: "toc-v3" };
  // toc-v4 dropped everything after an unclosed DOCTYPE or processing
  // instruction; toc-v5 ends it at the next ">".
  const previous = { ...stale, parserVersion: "toc-v4" };
  for (const identity of [stale, leaked, previous]) {
    await cache.write(identity, { parsed, texts: ["old"] });
    assert.ok(await cache.read(identity));
  }
  await service.getParsedBook(327);
  await service.sweepCache();
  assert.equal(await cache.read(stale), null);
  assert.equal(await cache.read(leaked), null);
  assert.equal(
    await cache.read(previous),
    null,
    "the previous EPUB parser version is swept",
  );
  const fetched = fileFetches.length;
  await service.getParsedBook(327);
  assert.equal(fileFetches.length, fetched, "the current build is still cached");
});

test("a long chapter title is cut to 500 UTF-16 units without splitting a surrogate pair", () => {
  const cut = annotationChapterTitle(`${"a".repeat(499)}\u{1F600} and more`);
  assert.equal(cut, "a".repeat(499));
  assert.equal(annotationChapterTitle("short"), "short");
  const exact = `${"a".repeat(498)}\u{1F600}`;
  assert.equal(annotationChapterTitle(`${exact}tail`), exact);
});

const nextVersion = "2026-10-03T00:00:00.000Z";
const revisedXhtml = "<html><body><p>Synthetic revised chapter.</p></body></html>";
const originalXhtml = "<html><body><p>Synthetic original chapter.</p></body></html>";

test("the first EPUB read survives a detail-side derived version change", async (t) => {
  const { service, state, infoFetches, fileFetches, cache } = await freshService(t);
  state.info = spineOnly(1);
  state.files = [{ ...epub(), fileHash: null, mediaOverlay: { available: false } }];
  state.afterBookRead = () => {
    state.files[0].contentVersion = nextVersion;
    state.afterBookRead = undefined;
  };
  const publish = t.mock.method(cache, "write");
  state.onInfo = async () => {
    assert.equal(state.bookCalls, infoFetches.length, "each build follows one detail");
    assert.equal(publish.mock.callCount(), 0, "neither build has passed validation yet");
  };

  const page = await service.getBookText(327, 0, 1000);
  assert.match(page.text, /Content of part0/);
  assert.equal(state.bookCalls, 3);
  assert.equal(infoFetches.length, 2);
  assert.equal(fileFetches.length, 2);
  assert.equal(publish.mock.callCount(), 1);
  assert.deepEqual(await service.getBookText(327, 0, 1000), page);
  assert.equal(state.bookCalls, 4);
  assert.equal(infoFetches.length, 2);
  assert.equal(publish.mock.callCount(), 1);
});

test("an initialized EPUB follows the normal cold and warm paths", async (t) => {
  const { service, state, infoFetches, cache } = await freshService(t);
  state.files = [{ ...epub(), mediaOverlay: { available: false } }];
  const publish = t.mock.method(cache, "write");
  const first = await service.getParsedBook(327);
  assert.equal(state.bookCalls, 2);
  assert.deepEqual(infoFetches, [901]);
  assert.deepEqual(await service.getParsedBook(327), first);
  assert.equal(state.bookCalls, 3);
  assert.deepEqual(infoFetches, [901]);
  assert.equal(publish.mock.callCount(), 1);
});

for (const revision of [
  "stable",
  "version changes again",
  "hash changes again",
] as const) {
  test(`re-extracts a changed EPUB whose only initial signal is contentVersion (${revision})`, async (t) => {
    const { service, state, client, dir, fileFetches, infoFetches, cache } =
      await freshService(t);
    state.info = spineOnly(1);
    state.body = originalXhtml;
    const publish = t.mock.method(cache, "write");
    const fetchResource = client.getEpubFile.bind(client);
    t.mock.method(
      client,
      "getEpubFile",
      async (...args: Parameters<typeof fetchResource>) => {
        const body = await fetchResource(...args);
        if (fileFetches.length === 1) {
          state.files[0].contentVersion = nextVersion;
          state.body = revisedXhtml;
        } else if (revision === "version changes again") {
          state.files[0].contentVersion = "2026-10-04T00:00:00.000Z";
        } else if (revision === "hash changes again") {
          state.files[0].fileHash = "synthetic-hash-3";
        }
        return body;
      },
    );

    if (revision === "stable") {
      assert.equal(await service.getSectionText(327, 0), "Synthetic revised chapter.");
      assert.equal(publish.mock.callCount(), 1);
      assert.deepEqual(publish.mock.calls[0].arguments[1].texts, [
        "Synthetic revised chapter.",
      ]);
      assert.equal(await service.getSectionText(327, 0), "Synthetic revised chapter.");
      assert.equal(state.bookCalls, 4);
    } else {
      await assert.rejects(
        service.getSectionText(327, 0),
        /changed while its text was being extracted/,
      );
      assert.equal(state.bookCalls, 3);
      assert.equal(publish.mock.callCount(), 0);
      assert.deepEqual(await diskFiles(dir), []);
    }
    assert.deepEqual(infoFetches, [901, 901]);
    assert.equal(fileFetches.length, 2);
  });
}

for (const change of ["file selection", "hash and version"] as const) {
  test(`rejects a first validation with changed ${change} without retrying`, async (t) => {
    const { service, state, infoFetches, cache } = await freshService(t);
    state.info = spineOnly(1);
    state.onFetch = () => {
      state.files =
        change === "file selection"
          ? [epub(902)]
          : [
              {
                ...state.files[0],
                fileHash: "synthetic-hash-2",
                contentVersion: nextVersion,
              },
            ];
    };
    const publish = t.mock.method(cache, "write");
    await assert.rejects(
      service.getParsedBook(327),
      /changed while its text was being extracted/,
    );
    assert.equal(state.bookCalls, 2);
    assert.deepEqual(infoFetches, [901]);
    assert.equal(publish.mock.callCount(), 0);
  });
}

for (const attempt of [1, 2]) {
  test(`does not retry or publish after extraction attempt ${attempt} fails`, async (t) => {
    const { service, state, infoFetches, dir } = await freshService(t);
    state.info = spineOnly(1);
    state.onInfo = async () => {
      if (infoFetches.length === attempt) state.failPath = "part0.xhtml";
    };
    state.afterBookRead = () => {
      state.files[0].contentVersion = nextVersion;
      state.afterBookRead = undefined;
    };
    await assert.rejects(service.getParsedBook(327), /synthetic failure on part0.xhtml/);
    assert.equal(state.bookCalls, attempt);
    assert.equal(infoFetches.length, attempt);
    assert.deepEqual(await diskFiles(dir), []);
  });
}

for (const accessible of [true, false]) {
  test(`revalidates access after a move to an ${accessible ? "accessible" : "inaccessible"} library`, async (t) => {
    const { service, state, client, infoFetches, cache } = await freshService(t);
    state.info = spineOnly(1);
    state.onFetch = () => {
      state.libraryId = 2;
    };
    const getBook = client.getBook.bind(client);
    t.mock.method(client, "getBook", async (id: number) => {
      const book = await getBook(id);
      if (book.libraryId === 2 && !accessible) throw new Error("404 not found");
      return book;
    });

    const publish = t.mock.method(cache, "write");
    if (accessible) {
      assert.equal((await service.getParsedBook(327)).fileId, 901);
      assert.equal(publish.mock.callCount(), 1);
    } else {
      await assert.rejects(service.getParsedBook(327), /404 not found/);
      assert.equal(publish.mock.callCount(), 0);
    }
    assert.equal(state.bookCalls, 2);
    assert.deepEqual(infoFetches, [901]);
  });
}

test("PDF version changes retain the strict single-extraction path", async (t) => {
  const { service, state, pdfFetches, cache } = await freshService(t);
  state.files = [pdfFile()];
  state.onPdfFetch = () => {
    state.files[0].contentVersion = nextVersion;
  };
  const publish = t.mock.method(cache, "write");
  await assert.rejects(
    service.getParsedBook(327),
    /changed while its text was being extracted/,
  );
  assert.equal(state.bookCalls, 2);
  assert.equal(pdfFetches.length, 1);
  assert.equal(publish.mock.callCount(), 0);
});

for (const readers of [2, 4, 8]) {
  test(
    `${readers} parallel text reads wait for a cold EPUB and separately reauthorize together`,
    { timeout: 5000 },
    async (t) => {
      const { service, state, client, infoFetches, cache } = await freshService(t);
      state.info = spineOnly(1);
      state.afterBookRead = () => {
        state.files[0].contentVersion = nextVersion;
        state.afterBookRead = undefined;
      };
      const extracting = barrier();
      const resumeExtraction = barrier();
      const followersArrived = barrier();
      const resumeFollowers = barrier();
      t.after(resumeExtraction.release);
      t.after(resumeFollowers.release);
      state.onInfo = async () => {
        extracting.release();
        await resumeExtraction.wait;
      };
      const publish = t.mock.method(cache, "write");
      const getBook = client.getBook.bind(client);
      t.mock.method(client, "getBook", async (id: number) => {
        const request = getBook(id);
        if (state.bookCalls > 3) {
          assert.equal(publish.mock.callCount(), 1);
          if (state.bookCalls === readers + 2) followersArrived.release();
          await resumeFollowers.wait;
        }
        return request;
      });

      const first = service.getParsedBook(327, readers === 2 ? 901 : undefined);
      await extracting.wait;
      const followers = Array.from({ length: readers - 1 }, (_, index) =>
        service.getParsedBook(327, index % 2 === 0 && readers !== 2 ? 901 : undefined),
      );
      const all = Promise.all([first, ...followers]);
      assert.equal(state.bookCalls, 1, "followers wait ahead of their detail GETs");
      resumeExtraction.release();
      await followersArrived.wait;
      resumeFollowers.release();
      const [expected, ...actual] = await all;
      for (const result of actual) assert.deepEqual(result, expected);
      assert.equal(state.bookCalls, readers + 2);
      assert.deepEqual(infoFetches, [901, 901]);
      assert.equal(publish.mock.callCount(), 1);
    },
  );
}

test(
  "an unresolved implicit read only blocks matching files once its selection is known",
  { timeout: 5000 },
  async (t) => {
    const { service, state, client, infoRequests } = await freshService(t);
    state.info = spineOnly(1);
    state.files = [epub(), epub(902, "ALTERNATIVE")];
    const resumeDetail = barrier();
    const resumeExtraction = barrier();
    t.after(resumeDetail.release);
    t.after(resumeExtraction.release);
    const getBook = client.getBook.bind(client);
    t.mock.method(client, "getBook", async (id: number) => {
      const request = getBook(id);
      if (state.bookCalls === 1) await resumeDetail.wait;
      return request;
    });
    const getEpubInfo = client.getEpubInfo.bind(client);
    t.mock.method(client, "getEpubInfo", async (bookId: number, fileId?: number) => {
      if (bookId === 327 && fileId === 901) await resumeExtraction.wait;
      return getEpubInfo(bookId, fileId);
    });

    const first = service.getParsedBook(327);
    const same = service.getParsedBook(327, 901);
    const distinctFile = service.getParsedBook(327, 902);
    const pending = Promise.all([first, same, distinctFile]);
    assert.equal(state.bookCalls, 1);

    const [detail, distinctBook] = await Promise.all([
      client.getBook(327),
      service.getParsedBook(328, 901),
    ]);
    assert.equal(detail.id, 327, "metadata can progress before the text detail resolves");
    assert.equal(distinctBook.bookId, 328);
    resumeDetail.release();
    assert.equal((await distinctFile).fileId, 902);
    assert.equal(state.bookCalls, 6, "the matching file is still waiting");
    assert.deepEqual(infoRequests, [
      { bookId: 328, fileId: 901 },
      { bookId: 327, fileId: 902 },
    ]);
    resumeExtraction.release();
    const [leader, matching] = await pending;
    assert.deepEqual(matching, leader);
    assert.equal(state.bookCalls, 8);
  },
);

test(
  "an extraction abort releases waiters to check their own access and rebuild",
  { timeout: 5000 },
  async (t) => {
    const { service, state, infoFetches, cache } = await freshService(t);
    const entered = barrier();
    const abort = barrier();
    t.after(abort.release);
    state.onInfo = async () => {
      if (infoFetches.length !== 1) return;
      entered.release();
      await abort.wait;
      throw new DOMException("Synthetic extraction aborted", "AbortError");
    };

    const first = service.getParsedBook(327);
    const rejected = assert.rejects(first, { name: "AbortError" });
    await entered.wait;
    const next = service.getParsedBook(327, 901);
    assert.equal(state.bookCalls, 1);
    const publish = t.mock.method(cache, "write");
    abort.release();
    await rejected;
    assert.equal((await next).fileId, 901);
    assert.equal(state.bookCalls, 3);
    assert.deepEqual(infoFetches, [901, 901]);
    assert.equal(publish.mock.callCount(), 1);
    assert.deepEqual(await service.getParsedBook(327), await next);
    assert.equal(state.bookCalls, 4);
    assert.equal(service["textReads"].size, 0);
  },
);

test(
  "several waiters share one rebuild after the read they waited for fails",
  { timeout: 5000 },
  async (t) => {
    const { service, state, infoFetches, cache } = await freshService(t);
    state.info = spineOnly(1);
    const entered = barrier();
    const fail = barrier();
    t.after(fail.release);
    state.onInfo = async () => {
      if (infoFetches.length !== 1) return;
      entered.release();
      await fail.wait;
      throw new Error("synthetic first build failure");
    };
    const publish = t.mock.method(cache, "write");

    const first = service.getParsedBook(327);
    const rejected = assert.rejects(first, /synthetic first build failure/);
    await entered.wait;
    const waiting = Array.from({ length: 4 }, () => service.getParsedBook(327));
    assert.equal(state.bookCalls, 1, "waiters hold back their detail requests");
    fail.release();
    await rejected;
    const books = await Promise.all(waiting);
    assert.ok(books.every((book) => book.fileId === 901));
    assert.deepEqual(infoFetches, [901, 901], "one failed build and one shared rebuild");
    assert.equal(publish.mock.callCount(), 1);
    assert.equal(state.bookCalls, 6, "five authorizations and one re-check");
  },
);

test("a late version change invalidates published text for a waiting call", async (t) => {
  const { service, state, cache, infoFetches } = await freshService(t);
  state.info = spineOnly(1);
  state.body = originalXhtml;
  const entered = barrier();
  const resume = barrier();
  t.after(resume.release);
  state.onInfo = async () => {
    entered.release();
    await resume.wait;
  };

  const write = cache.write.bind(cache);
  t.mock.method(cache, "write", async (...args: Parameters<typeof write>) => {
    await write(...args);
    state.files[0].contentVersion = nextVersion;
    state.body = revisedXhtml;
  });
  const first = service.getSectionText(327, 0);
  await entered.wait;
  const next = service.getSectionText(327, 0);
  assert.equal(state.bookCalls, 1);
  resume.release();
  assert.equal(await first, "Synthetic original chapter.");
  assert.equal(await next, "Synthetic revised chapter.");
  assert.equal(state.bookCalls, 4);
  assert.deepEqual(infoFetches, [901, 901]);
});

test(
  "separate clients keep independent authorization and text scheduling",
  { timeout: 5000 },
  async (t) => {
    const { service, state, dir } = await freshService(t);
    const other = await freshService(t, dir);
    other.state.namespace = "server-a-user-b";
    other.state.denied = true;
    const entered = barrier();
    const resume = barrier();
    t.after(resume.release);
    state.onInfo = async () => {
      entered.release();
      await resume.wait;
    };

    const first = service.getParsedBook(327);
    await entered.wait;
    await assert.rejects(other.service.getParsedBook(327, 901), /403/);
    assert.equal(state.bookCalls, 1);
    other.state.denied = false;
    assert.equal((await other.service.getParsedBook(327)).fileId, 901);
    assert.deepEqual(other.infoFetches, [901]);
    resume.release();
    assert.equal((await first).fileId, 901);
  },
);
