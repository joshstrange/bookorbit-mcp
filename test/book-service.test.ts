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
import { setImmediate } from "node:timers/promises";
import type { BookDetail, EpubInfo } from "../src/types.js";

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
      const book: BookDetail = {
        id,
        libraryId: state.libraryId,
        subtitle: null,
        seriesName: null,
        seriesIndex: null,
        language: null,
        publisher: null,
        publishedYear: null,
        description: null,
        genres: [],
        tags: [],
        title: "Synthetic PDF Title",
        authors: [
          { id: 1, name: "Synthetic Author", sortName: null },
          { id: 2, name: "Second Author", sortName: null },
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
    service: new BookService(client, cache, limits, pdfLimits, options),
    state,
    fileFetches,
    pdfFetches,
    infoFetches,
    infoRequests,
  };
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

test("concurrent requests deduplicate the same identity but authorize each caller", async (t) => {
  const { service, state, infoFetches } = await freshService(t);
  state.delay = 10;
  const books = await Promise.all(
    Array.from({ length: 5 }, () => service.getParsedBook(327)),
  );
  assert.equal(infoFetches.length, 1);
  assert.equal(state.bookCalls, 6, "five authorizations and one re-check");
  assert.ok(books.every((book) => book.fileId === 901));
});

test("concurrent builds of different files do not deduplicate", async (t) => {
  const { service, state, infoFetches } = await freshService(t);
  state.files = [epub(), epub(902, "ALTERNATIVE")];
  state.delay = 10;
  const books = await Promise.all([
    service.getParsedBook(327, 901),
    service.getParsedBook(327, 902),
  ]);
  assert.deepEqual(
    books.map((book) => book.fileId),
    [901, 902],
  );
  assert.deepEqual(infoFetches.sort(), [901, 902]);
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

test("metadata revisions and namespaces each get their own in-flight build", async (t) => {
  const { service, state, infoFetches } = await freshService(t);
  state.delay = 10;
  const first = service.getParsedBook(327);
  while (infoFetches.length === 0) await new Promise((resolve) => setTimeout(resolve, 1));
  state.updatedAt = "2026-10-03T00:00:00Z";
  const revised = service.getParsedBook(327);
  while (infoFetches.length < 2) await new Promise((resolve) => setTimeout(resolve, 1));
  state.namespace = "server-b-user-b";
  await Promise.all([
    // The first build's book changed under it, so its re-check discards it.
    assert.rejects(first, /changed while its text was being extracted/),
    revised,
    service.getParsedBook(327),
  ]);
  assert.equal(infoFetches.length, 3);
});

test("an in-flight build does not bypass a second caller's authorization", async (t) => {
  const { service, state, infoFetches } = await freshService(t);
  state.delay = 10;
  const authorized = service.getParsedBook(327);
  while (infoFetches.length === 0) await new Promise((resolve) => setTimeout(resolve, 1));
  state.denied = true;
  await assert.rejects(service.getParsedBook(327), /403/);
  // The build's own re-check sees the revocation too, so nothing is published.
  await assert.rejects(authorized, /403/);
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

test("the first EPUB read survives a detail-side derived version change before extraction", async (t) => {
  const { service, state, infoFetches } = await freshService(t);
  state.files = [
    { ...epub(), mediaOverlay: { available: false, durationSeconds: null } },
  ];
  state.afterBookRead = () => {
    state.files = [{ ...state.files[0], contentVersion: "2026-10-03T00:00:00.000Z" }];
    state.afterBookRead = undefined;
  };
  const page = await service.getBookText(327, 0, 1000);
  assert.ok(page.text.length > 0);
  assert.equal(infoFetches.length, 1);
  assert.deepEqual(await service.getBookText(327, 0, 1000), page);
  assert.equal(infoFetches.length, 1);
});

test("the EPUB version refresh never accepts a different selected file", async (t) => {
  const { service, state, infoFetches } = await freshService(t);
  state.files = [
    { ...epub(), mediaOverlay: { available: false, durationSeconds: null } },
  ];
  state.afterBookRead = () => {
    state.files = [epub(902)];
    state.afterBookRead = undefined;
  };
  await assert.rejects(
    service.getParsedBook(327),
    /changed while its text was being extracted/,
  );
  assert.deepEqual(infoFetches, []);
});

test("a content-version change after anchoring discards the EPUB extraction", async (t) => {
  const { service, state, dir } = await freshService(t);
  state.files = [
    { ...epub(), mediaOverlay: { available: false, durationSeconds: null } },
  ];
  state.onFetch = () => {
    state.files = [{ ...state.files[0], contentVersion: "2026-10-04T00:00:00.000Z" }];
  };
  await assert.rejects(
    service.getParsedBook(327),
    /changed while its text was being extracted/,
  );
  assert.ok(!(await diskFiles(dir)).some((path) => path.endsWith("book.json")));
});

for (const readers of [2, 4, 8]) {
  test(`deduplicates ${readers} EPUB reads under the confirmed version`, async (t) => {
    const { service, state, infoFetches, fileFetches, cache } = await freshService(t);
    let entered!: () => void;
    let resume!: () => void;
    const extracting = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const resumeExtraction = new Promise<void>((resolve) => {
      resume = resolve;
    });
    t.after(resume);
    state.files = [{ ...epub(), fileHash: null, mediaOverlay: { available: false } }];
    state.afterBookRead = () => {
      state.afterBookRead = undefined;
      state.files[0] = { ...state.files[0], contentVersion: "2026-10-03T00:00:00Z" };
    };
    state.onInfo = async () => {
      entered();
      await resumeExtraction;
    };
    t.mock.method(cache, "read", async () => null);
    const publish = t.mock.method(cache, "write");
    const a = service.getParsedBook(327);
    await extracting;
    const pending = Array.from({ length: readers - 1 }, () => service.getParsedBook(327));
    // Let the additional callers finish their live read and start any cache lookup.
    await setImmediate();
    const all = Promise.all([a, ...pending]);
    resume();
    const [first, ...others] = await all;
    for (const result of others) assert.deepEqual(result, first);
    assert.equal(infoFetches.length, 1);
    assert.equal(new Set(fileFetches.map(({ path }) => path)).size, fileFetches.length);
    assert.equal(publish.mock.callCount(), 1);
  });
}

test("refuses publication after a move to another visible library", async (t) => {
  const { service, state, cache } = await freshService(t);
  state.files = [{ ...epub(), mediaOverlay: { available: false } }];
  state.onFetch = () => {
    state.libraryId = 2;
  };
  const publish = t.mock.method(cache, "write");
  await assert.rejects(
    service.getParsedBook(327),
    /changed while its text was being extracted/,
  );
  assert.equal(publish.mock.callCount(), 0);
});

test("concurrent cold EPUB reads share confirmation after individual authorizations", async (t) => {
  const { service, state, infoFetches, cache } = await freshService(t);
  state.files = [{ ...epub(), fileHash: null, mediaOverlay: { available: false } }];
  t.mock.method(cache, "read", async () => null);

  await Promise.all(Array.from({ length: 8 }, () => service.getParsedBook(327)));

  assert.equal(
    state.bookCalls,
    10,
    "eight initial reads, one confirmation, one publication check",
  );
  assert.equal(infoFetches.length, 1);
});
