import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isRetryableRequest } from "../src/bookorbit-client.js";
import { BookService, type EpubBuildLimits } from "../src/book-service.js";
import { BookCache } from "../src/cache.js";
import { AnnotationNotes } from "../src/annotation-notes.js";
import { DEFAULT_AI_ANNOTATION_COLOR } from "../src/config.js";
import { json, recordingClient, reset, stderrLines, tools } from "./helpers.js";

const MARKER = DEFAULT_AI_ANNOTATION_COLOR;

const epubFile = {
  id: 70,
  format: "epub",
  role: "primary",
  sizeBytes: 100,
  filename: "synthetic.epub",
  absolutePath: "/library/synthetic.epub",
  durationSeconds: null,
  createdAt: "2026-11-01T00:00:00Z",
};
const book = (id: number, files: object[]) => ({
  id,
  title: "Synthetic Book",
  authors: [{ id: 1, name: "Synthetic Author", sortName: null }],
  seriesName: null,
  seriesIndex: null,
  files,
  libraryId: 1,
  updatedAt: "2026-11-01T00:00:00Z",
  subtitle: null,
  language: null,
  publisher: null,
  publishedYear: null,
  description: null,
  genres: [],
  tags: [],
});
const info = {
  containerPath: "OEBPS/content.opf",
  rootPath: "OEBPS/",
  spine: ["c1", "c2", "c3"].map((idref) => ({
    idref,
    href: `OEBPS/${idref}.xhtml`,
    mediaType: "application/xhtml+xml",
    linear: true,
  })),
  manifest: [],
  toc: {
    label: "Contents",
    children: [
      { label: "Opening", href: "OEBPS/c1.xhtml" },
      { label: "The Bell", href: "OEBPS/c2.xhtml" },
      { label: "Aftermath", href: "OEBPS/c2.xhtml#after" },
      { label: "Code", href: "OEBPS/c3.xhtml" },
    ],
  },
  metadata: { title: "Synthetic Book" },
};
const OPF = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0">
  <metadata/>
  <manifest>
    <item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/>
    <item id="c2" href="c2.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine><itemref idref="c1"/><itemref idref="c2"/><itemref idref="c3"/></spine>
</package>`;
const page = (body: string, title: string) => `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
<head><title>${title}</title></head>
<body>
${body}
</body>
</html>`;
const FILES: Record<string, string> = {
  "OEBPS/content.opf": OPF,
  "OEBPS/c1.xhtml": page("<p>Waves came in. Waves went out.</p>", "Opening"),
  "OEBPS/c2.xhtml": page(
    `  <h1>The Bell</h1>
  <p>The bell rang twice, <em>loudly</em>, over the harbour.</p>
  <h2 id="after">Aftermath</h2>
  <p>The bell rang once more.</p>`,
    "The Bell",
  ),
  // The text cache keeps <pre> content as raw markup, so its text and the DOM disagree.
  "OEBPS/c3.xhtml": page("<pre>x <b>y</b></pre>", "Code"),
};

type Reply = Response | "network";
/** A fake BookOrbit with one EPUB book (7) and one PDF-only book (8). */
function upstream(
  writes: (method: string, path: string, body: unknown) => Reply,
  marked: () => object[] = () => [saved()],
  files: Record<string, string> = FILES,
) {
  return (path: string, init: RequestInit): Response => {
    const method = init.method ?? "GET";
    const route = path.split("?")[0];
    if (method !== "GET") {
      const reply = writes(
        method,
        path,
        init.body ? JSON.parse(String(init.body)) : null,
      );
      if (reply === "network") throw new TypeError("connection lost");
      return reply;
    }
    if (route === "/books/7") return json(book(7, [epubFile]));
    if (route === "/books/8")
      return json(book(8, [{ ...epubFile, id: 80, format: "pdf", filename: "s.pdf" }]));
    if (route === "/epub/7/info") return json(info);
    const file = /^\/epub\/7\/file\/(.+)$/.exec(route)?.[1];
    if (route === "/auth/me") return json({ id: 1, username: "synthetic" });
    if (file && files[file])
      return new Response(files[file], {
        headers: { "content-type": "application/xhtml+xml" },
      });
    if (route === "/books/7/annotations") return json(annotationPage(marked()));
    throw new Error(`Unexpected request: ${method} ${path}`);
  };
}

function saved(overrides: Record<string, unknown> = {}) {
  return {
    id: 55,
    bookId: 7,
    cfi: "epubcfi(/6/4!/4/4,/1:9,/3:6)",
    jumpFileId: 70,
    pageno: null,
    text: "rang twice, loudly, over",
    color: MARKER,
    style: "highlight",
    note: null,
    chapterTitle: "The Bell",
    origin: "web",
    positionStatus: "exact",
    chapterIndex: null,
    highlightedAt: "2026-11-27T12:00:00.000Z",
    createdAt: "2026-11-27T12:00:00.000Z",
    pdf: null,
    updatedAt: "2026-11-27T12:00:00.000Z",
    starredAt: null,
    ...overrides,
  };
}
function annotationPage(items: object[], total = items.length) {
  return {
    items,
    total,
    page: 1,
    pageSize: 100,
    stats: {
      totalHighlights: total,
      colorBreakdown: [],
      originBreakdown: [],
      chaptersWithHighlights: 0,
      highlightsWithNotes: 0,
      highlightsNeedingReview: 0,
      chapters: [],
      chapterBreakdown: [],
      activity: [],
    },
  };
}

async function harness(
  t: TestContext,
  writes: (method: string, path: string, body: unknown) => Reply = (_m, _p, body) =>
    json(saved(body as object), 201),
  options: {
    annotationColor?: string;
    /** The book's marker-colored annotations, as delete_annotation's lookup lists them. */
    marked?: () => object[];
    annotationNotes?: AnnotationNotes;
    limits?: Partial<EpubBuildLimits>;
    files?: Record<string, string>;
    /** Requests whose connection is reset before any response. */
    reset?: (method: string, route: string) => boolean;
  } = {},
) {
  const dir = await mkdtemp(join(tmpdir(), "bookorbit-annotation-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const answer = upstream(writes, options.marked, { ...FILES, ...options.files });
  const { client, requests } = recordingClient((path, init) => {
    if (options.reset?.(init.method ?? "GET", path.split("?")[0])) throw reset();
    return answer(path, init);
  });
  const service = new BookService(client, new BookCache(dir), options.limits);
  const { call, configs } = tools(client, service, options);
  const writesSent = () => requests.filter((r) => r.method !== "GET");
  return { call, configs, requests, writesSent, dir };
}

const QUOTE = { bookId: 7, chapter: 1, quote: "rang twice, loudly, over" };

test("create_annotation posts the CFI BookOrbit's reader would store, with the MCP marker", async (t) => {
  const { call, writesSent, requests } = await harness(t);
  const { result, data } = await call("create_annotation", {
    ...QUOTE,
    note: "Repetition sets the rhythm.",
  });
  assert.notEqual(result.isError, true, JSON.stringify(result.content));
  assert.deepEqual(writesSent(), [
    {
      method: "POST",
      path: "/books/7/annotations",
      body: {
        cfi: "epubcfi(/6/4!/4/4,/1:9,/3:6)",
        text: "rang twice, loudly, over",
        bookFileId: 70,
        color: MARKER,
        style: "highlight",
        note: "Repetition sets the rhythm.",
        chapterTitle: "The Bell",
      },
    },
  ]);
  // The package document and the chapter are read through the reader's file route.
  assert.ok(requests.some((r) => r.path === "/epub/7/file/OEBPS/content.opf?fileId=70"));
  assert.ok(requests.some((r) => r.path === "/epub/7/file/OEBPS/c2.xhtml?fileId=70"));
  assert.equal(data.httpStatus, 201);
  assert.equal(data.annotation.id, 55);
  assert.equal(data.annotation.createdByMcp, true);
  assert.deepEqual(
    {
      bookId: data.bookId,
      fileId: data.fileId,
      chapter: data.chapter,
      occurrence: data.occurrence,
      occurrences: data.occurrences,
    },
    { bookId: 7, fileId: 70, chapter: 1, occurrence: 1, occurrences: 1 },
  );
});

test("create_annotation always stores the marker: it has no color input", async (t) => {
  const { call, configs, writesSent } = await harness(t);
  // Another color would make an AI highlight indistinguishable from the user's.
  assert.equal("color" in configs.get("create_annotation")!.inputSchema, false);
  const { data } = await call("create_annotation", {
    ...QUOTE,
    style: "underline",
    color: "#FACC15",
  });
  assert.equal((writesSent()[0].body as any).style, "underline");
  assert.equal((writesSent()[0].body as any).color, MARKER);
  assert.equal((writesSent()[0].body as any).note, undefined);
  assert.equal(data.annotation.createdByMcp, true);
});

test("the marker color follows BOOKORBIT_AI_ANNOTATION_COLOR", async (t) => {
  const { call, writesSent } = await harness(t, undefined, {
    annotationColor: "#123456",
  });
  const { data } = await call("create_annotation", QUOTE);
  assert.equal((writesSent()[0].body as any).color, "#123456");
  assert.equal(data.annotation.createdByMcp, true);
});

test("create_annotation searches only the section's anchor range", async (t) => {
  const { call, writesSent } = await harness(t);
  const { data } = await call("create_annotation", {
    bookId: 7,
    chapter: 2,
    quote: "The bell rang",
  });
  assert.equal((writesSent()[0].body as any).cfi, "epubcfi(/6/4!/4/8,/1:0,/1:13)");
  assert.equal((writesSent()[0].body as any).chapterTitle, "Aftermath");
  assert.equal(data.occurrences, 1);
});

test("an ambiguous or missing quote is refused before anything is sent", async (t) => {
  const { call, writesSent } = await harness(t);
  const ambiguous = await call("create_annotation", {
    bookId: 7,
    chapter: 0,
    quote: "Waves",
  });
  assert.equal(ambiguous.result.isError, true);
  assert.match(
    ambiguous.text,
    /chapter 0 \(Opening\).*appears 2 times.*occurrence \(1-2\)/,
  );
  const missing = await call("create_annotation", {
    bookId: 7,
    chapter: 1,
    quote: "Waves came in",
  });
  assert.equal(missing.result.isError, true);
  assert.match(missing.text, /was not found in this chapter/);
  const range = await call("create_annotation", { bookId: 7, chapter: 9, quote: "x" });
  assert.match(range.text, /chapter 9 does not exist: book 7 has 4 chapters \(0-3\)/);
  assert.equal(writesSent().length, 0);
  // The chosen occurrence is the second one.
  await call("create_annotation", {
    bookId: 7,
    chapter: 0,
    quote: "Waves",
    occurrence: 2,
  });
  assert.equal((writesSent()[0].body as any).cfi, "epubcfi(/6/2!/4/2,/1:15,/1:20)");
});

test("a chapter over the annotation size limit is refused before anything is sent", async (t) => {
  const { call, writesSent } = await harness(t, undefined, {
    limits: { maxAnnotationXhtmlBytes: 200 },
  });
  const out = await call("create_annotation", QUOTE);
  assert.equal(out.result.isError, true);
  assert.match(
    out.text,
    /Cannot annotate chapter 1 \(The Bell\): its XHTML file is \d+ bytes, over the 200-byte limit for annotation/,
  );
  assert.equal(writesSent().length, 0);
});

test("create_annotation reuses the text cache: repeat calls on a large chapter stay fast", async (t) => {
  // About 3 MiB in 20,000 paragraphs, where extracting the text takes about
  // 2 s. Every call used to extract it again (and parse the XHTML twice).
  const body = Array.from(
    { length: 20_000 },
    (_, i) =>
      `<p class="x" id="p${i}">Lorem ipsum dolor sit amet, <em>consectetur</em> adipiscing &amp; elit sed do <a href="#n${i}">eiusmod</a> tempor, marker ${i}.</p>`,
  ).join("\n");
  const { call, writesSent } = await harness(t, undefined, {
    files: { "OEBPS/c1.xhtml": page(body, "Opening") },
  });
  // The quote comes from get_chapter, which builds the text cache once.
  let start = performance.now();
  const read = await call("get_chapter", { bookId: 7, chapter: 0, maxChars: 100 });
  const build = performance.now() - start;
  assert.notEqual(read.result.isError, true, read.text);
  start = performance.now();
  for (const n of [17, 9_999, 19_998]) {
    const out = await call("create_annotation", {
      bookId: 7,
      chapter: 0,
      quote: `tempor, marker ${n}.`,
    });
    assert.notEqual(out.result.isError, true, out.text);
  }
  const calls = performance.now() - start;
  assert.equal(writesSent().length, 3);
  // A ratio, so a slow machine slows both sides alike.
  assert.ok(
    calls < build,
    `three creates took ${calls.toFixed(0)} ms, the text build ${build.toFixed(0)} ms`,
  );
});

test("create_annotation is EPUB only: a PDF is refused without downloading it", async (t) => {
  const { call, writesSent, requests } = await harness(t);
  const out = await call("create_annotation", { bookId: 8, chapter: 0, quote: "text" });
  assert.equal(out.result.isError, true);
  assert.match(out.text, /EPUB only for now.*PDF/);
  assert.equal(writesSent().length, 0);
  assert.ok(!requests.some((r) => r.path.includes("/serve")));
  const explicit = await call("create_annotation", {
    bookId: 8,
    chapter: 0,
    quote: "text",
    fileId: 80,
  });
  assert.match(explicit.text, /EPUB only for now/);
});

test("create_annotation is never retried and reports 502/503/504/network as unconfirmed", async (t) => {
  t.mock.method(console, "error", () => undefined);
  assert.equal(isRetryableRequest("POST", "/books/7/annotations"), false);
  assert.equal(isRetryableRequest("DELETE", "/books/7/annotations/55"), false);
  for (const reply of [502, 503, 504, "network"] as const) {
    const { call, writesSent } = await harness(t, () =>
      reply === "network" ? "network" : json({ message: "gateway" }, reply),
    );
    const out = await call("create_annotation", QUOTE);
    assert.equal(out.result.isError, true, String(reply));
    assert.match(
      out.text,
      /Could not confirm the annotation create; BookOrbit may or may not have applied it/,
    );
    assert.match(out.text, /get_annotations/);
    assert.match(out.text, /duplicate/);
    assert.equal(writesSent().length, 1, String(reply));
  }
});

test("a refused create says nothing was created", async (t) => {
  const { call } = await harness(t, () =>
    json({ statusCode: 400, message: ["text should not be empty"] }, 400),
  );
  const out = await call("create_annotation", QUOTE);
  assert.equal(out.result.isError, true);
  assert.match(out.text, /400/);
  assert.doesNotMatch(out.text, /Could not confirm/);
});

test("delete_annotation deletes an MCP annotation after checking its marker", async (t) => {
  const { call, writesSent, requests } = await harness(
    t,
    () => new Response(null, { status: 204 }),
  );
  const { result, data } = await call("delete_annotation", {
    bookId: 7,
    annotationId: 55,
  });
  assert.notEqual(result.isError, true, JSON.stringify(result.content));
  const lookup = requests.find((r) => r.path.startsWith("/books/7/annotations?"))!;
  const params = new URL(`https://x.invalid${lookup.path}`).searchParams;
  assert.equal(params.get("colors"), `${MARKER},${MARKER.toLowerCase()}`);
  assert.equal(params.get("page"), "1");
  assert.equal(params.get("pageSize"), "100");
  assert.deepEqual(writesSent(), [{ method: "DELETE", path: "/books/7/annotations/55" }]);
  assert.equal(data.deleted, true);
  assert.equal(data.annotationId, 55);
  assert.equal(data.text, "rang twice, loudly, over");
  assert.match(data.note, /trash/);
});

test("delete_annotation refuses an annotation without the MCP marker", async (t) => {
  const { call, writesSent } = await harness(
    t,
    () => new Response(null, { status: 204 }),
  );
  const absent = await call("delete_annotation", { bookId: 7, annotationId: 99 });
  assert.equal(absent.result.isError, true);
  assert.match(absent.text, /Refusing to delete annotation 99/);
  assert.match(absent.text, /only deletes annotations this MCP created/);
  assert.equal(writesSent().length, 0);
});

test("delete_annotation refuses a matching id whose color is not the marker", async () => {
  const { client, requests } = recordingClient((_path, init) => {
    if ((init.method ?? "GET") === "GET")
      return json(annotationPage([saved({ color: "#FACC15", origin: "koreader" })]));
    return new Response(null, { status: 204 });
  });
  const out = await tools(client).call("delete_annotation", {
    bookId: 7,
    annotationId: 55,
  });
  assert.equal(out.result.isError, true);
  assert.match(out.text, /Refusing to delete annotation 55/);
  assert.ok(!requests.some((r) => r.method === "DELETE"));
});

/** Create then delete through one server; the POST echoes the body as the stored annotation. */
async function createThenDelete(
  t: TestContext,
  created: { note?: string },
  stored: Record<string, unknown>,
  annotationNotes?: AnnotationNotes,
) {
  const h = await harness(
    t,
    (method, _path, body) =>
      method === "POST"
        ? json(saved(body as object), 201)
        : new Response(null, { status: 204 }),
    { marked: () => [saved(stored)], annotationNotes },
  );
  const create = await h.call("create_annotation", { ...QUOTE, ...created });
  assert.notEqual(create.result.isError, true, create.text);
  const out = await h.call("delete_annotation", { bookId: 7, annotationId: 55 });
  const deletes = h.writesSent().filter((r) => r.method === "DELETE");
  return { out, deletes };
}

test("delete_annotation refuses an AI highlight the user has added a note to", async (t) => {
  const { out, deletes } = await createThenDelete(t, {}, { note: "My own thought." });
  assert.equal(out.result.isError, true);
  assert.match(out.text, /Refusing to delete annotation 55: its note has changed/);
  assert.match(out.text, /the user edited it/);
  assert.equal(deletes.length, 0);
});

test("an AI highlight with its own note stays deletable until the user edits the note", async (t) => {
  const note = "Repetition sets the rhythm.";
  const kept = await createThenDelete(t, { note }, { note });
  assert.notEqual(kept.out.result.isError, true, kept.out.text);
  assert.deepEqual(kept.deletes, [{ method: "DELETE", path: "/books/7/annotations/55" }]);
  const edited = await createThenDelete(t, { note }, { note: `${note} And mine.` });
  assert.equal(edited.out.result.isError, true);
  assert.match(edited.out.text, /its note has changed/);
  assert.equal(edited.deletes.length, 0);
});

test("a marker annotation with a note this MCP has no record of is refused", async (t) => {
  // Created by another instance, or before the record: the note may be the user's.
  const { call, writesSent } = await harness(
    t,
    () => new Response(null, { status: 204 }),
    { marked: () => [saved({ note: "Who wrote this?" })] },
  );
  const out = await call("delete_annotation", { bookId: 7, annotationId: 55 });
  assert.equal(out.result.isError, true);
  assert.match(out.text, /has a note this MCP has no record of writing/);
  assert.equal(writesSent().length, 0);
});

test("a starred AI highlight is refused: the user marked it", async (t) => {
  const { out, deletes } = await createThenDelete(
    t,
    {},
    { starredAt: "2026-11-28T09:00:00.000Z" },
  );
  assert.equal(out.result.isError, true);
  assert.match(out.text, /the user starred it/);
  assert.equal(deletes.length, 0);
});

test("the record of the MCP's notes survives a restart, in the cache directory", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "bookorbit-notes-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "annotation-notes.json");
  const note = "Repetition sets the rhythm.";
  await createThenDelete(t, { note }, { note: "changed" }, new AnnotationNotes(file));
  // A new process: only the file carries the record.
  const h = await harness(t, () => new Response(null, { status: 204 }), {
    marked: () => [saved({ note })],
    annotationNotes: new AnnotationNotes(file),
  });
  const out = await h.call("delete_annotation", { bookId: 7, annotationId: 55 });
  assert.notEqual(out.result.isError, true, out.text);
  assert.equal(h.writesSent().length, 1);
  // A deleted annotation's record is dropped.
  const again = await new AnnotationNotes(file).check(
    "https://bookorbit.invalid",
    55,
    note,
  );
  assert.equal(again, "unknown");
});

test("delete_annotation finds a marker stored in lower case", async (t) => {
  const { call, writesSent } = await harness(
    t,
    () => new Response(null, { status: 204 }),
    { marked: () => [saved({ color: MARKER.toLowerCase() })] },
  );
  const out = await call("delete_annotation", { bookId: 7, annotationId: 55 });
  assert.notEqual(out.result.isError, true, out.text);
  assert.equal(writesSent().length, 1);
});

test("delete_annotation refuses when the id is not among the newest 2,000 marker annotations", async () => {
  const lookups: string[] = [];
  const { client, requests } = recordingClient((path, init) => {
    if ((init.method ?? "GET") !== "GET") return new Response(null, { status: 204 });
    lookups.push(path);
    const page = Number(new URL(`https://x.invalid${path}`).searchParams.get("page"));
    const items = Array.from({ length: 100 }, (_, i) =>
      saved({ id: 10_000 - (page - 1) * 100 - i }),
    );
    return json(annotationPage(items, 2500));
  });
  const out = await tools(client).call("delete_annotation", {
    bookId: 7,
    annotationId: 55,
  });
  assert.equal(out.result.isError, true);
  assert.match(out.text, /more than 2000 annotations in this MCP's marker color/);
  assert.equal(lookups.length, 20);
  assert.ok(!requests.some((r) => r.method === "DELETE"));
});

test("delete_annotation reports a 404 as not found or already deleted", async (t) => {
  const { call } = await harness(t, () =>
    json({ statusCode: 404, message: "Annotation 55 not found for book 7" }, 404),
  );
  const out = await call("delete_annotation", { bookId: 7, annotationId: 55 });
  assert.equal(out.result.isError, true);
  assert.match(out.text, /not found or already deleted/);
});

test("delete_annotation is never retried and reports 502/503/504/network as unconfirmed", async (t) => {
  t.mock.method(console, "error", () => undefined);
  for (const reply of [502, 503, 504, "network"] as const) {
    const { call, writesSent } = await harness(t, () =>
      reply === "network" ? "network" : json({ message: "gateway" }, reply),
    );
    const out = await call("delete_annotation", { bookId: 7, annotationId: 55 });
    assert.equal(out.result.isError, true, String(reply));
    assert.match(out.text, /Could not confirm the annotation delete/);
    assert.match(out.text, /get_annotations/);
    assert.equal(writesSent().length, 1, String(reply));
  }
});

test("list_annotations and get_annotations flag the MCP's annotations", async () => {
  const items = [saved(), saved({ id: 56, color: "#FACC15" })];
  const { client } = recordingClient((path) =>
    path.startsWith("/annotations")
      ? json({
          items: items.map((a) => ({
            ...a,
            bookTitle: "Synthetic Book",
            author: "Synthetic Author",
            deletedAt: null,
            jumpFileFormat: "epub",
          })),
          total: 2,
          page: 1,
          pageSize: 25,
          stats: { books: 1, withNotes: 0, originBreakdown: [] },
        })
      : json(annotationPage(items)),
  );
  const { call } = tools(client);
  const hub = await call("list_annotations", {});
  assert.deepEqual(
    hub.data.annotations.map((a: { createdByMcp: boolean }) => a.createdByMcp),
    [true, false],
  );
  const one = await call("get_annotations", { bookId: 7 });
  assert.deepEqual(
    one.data.annotations.map((a: { createdByMcp: boolean }) => a.createdByMcp),
    [true, false],
  );
});

test("the annotation writes carry WRITE descriptions and accurate annotations", async (t) => {
  const { configs } = await harness(t);
  assert.deepEqual(configs.get("create_annotation")!.annotations, {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: false,
  });
  assert.deepEqual(configs.get("delete_annotation")!.annotations, {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: false,
  });
  for (const name of ["create_annotation", "delete_annotation"])
    assert.match(configs.get(name)!.description ?? "", /^WRITE:/, name);
  assert.match(configs.get("create_annotation")!.description ?? "", /EPUB only/);
  assert.match(configs.get("delete_annotation")!.description ?? "", /marker/);
});

test("a quote the chapter text and the markup disagree on is refused", async (t) => {
  const { call, writesSent } = await harness(t);
  const out = await call("create_annotation", { bookId: 7, chapter: 3, quote: "x y" });
  assert.equal(out.result.isError, true);
  assert.match(out.text, /chapter text has the quote 0 times but its markup 1/);
  assert.equal(writesSent().length, 0);
});

test("a create BookOrbit accepted with an unexpected reply is not reported as refused", async (t) => {
  const { call, writesSent } = await harness(t, () => json({ unexpected: true }, 201));
  const out = await call("create_annotation", QUOTE);
  assert.equal(out.result.isError, true);
  assert.match(
    out.text,
    /accepted the annotation but returned an unexpected response.*get_annotations/,
  );
  assert.doesNotMatch(out.text, /no annotation was created/);
  assert.equal(writesSent().length, 1);
});

test("delete_annotation: a reset during the marker lookup says the delete was not sent", async (t) => {
  const lines = stderrLines(t);
  const { call, requests } = await harness(t, () => new Response(null, { status: 204 }), {
    reset: (method, route) => method === "GET" && route === "/books/7/annotations",
  });
  const out = await call("delete_annotation", { bookId: 7, annotationId: 55 });
  assert.equal(out.result.isError, true);
  assert.match(
    out.text,
    /^Error: The annotation delete was not sent, so nothing changed: checking its marker failed first \(No response from BookOrbit for GET \/books\/7\/annotations: fetch failed \(ECONNRESET\)\)\. Trying again is safe\./,
  );
  assert.match(out.text, /\nHint: The connection to BookOrbit was closed/);
  assert.doesNotMatch(out.text, /Could not confirm/);
  assert.ok(!requests.some((r) => r.method === "DELETE"));
  assert.equal(lines().length, 2, "the lookup GET was tried twice, each logged");
});

test("delete_annotation: a reset on the DELETE is not confirmed, with the cause and get_annotations", async (t) => {
  stderrLines(t);
  const { call, writesSent } = await harness(
    t,
    () => new Response(null, { status: 204 }),
    {
      reset: (method) => method === "DELETE",
    },
  );
  const out = await call("delete_annotation", { bookId: 7, annotationId: 55 });
  assert.equal(out.result.isError, true);
  assert.match(
    out.text,
    /^Error: Could not confirm the annotation delete; BookOrbit may or may not have applied it \(No response from BookOrbit for DELETE \/books\/7\/annotations\/55: fetch failed \(ECONNRESET\)\)/,
  );
  assert.match(out.text, /\nHint: The connection to BookOrbit was closed/);
  assert.match(out.text, /Check get_annotations for book 7/);
  assert.equal(writesSent().length, 1, "never retried");
});

test("create_annotation: a reset while reading the chapter says the create was not sent", async (t) => {
  stderrLines(t);
  const { call, writesSent } = await harness(t, undefined, {
    reset: (method, route) => method === "GET" && route === "/epub/7/info",
  });
  const out = await call("create_annotation", QUOTE);
  assert.equal(out.result.isError, true);
  assert.match(
    out.text,
    /^Error: The annotation create was not sent, so nothing changed: .*\(No response from BookOrbit for GET \/epub\/7\/info: fetch failed \(ECONNRESET\)\)\. Trying again is safe\./,
  );
  assert.match(out.text, /\nHint: /);
  assert.equal(writesSent().length, 0);
});

test("create_annotation: a reset on the POST is not confirmed, with the cause and get_annotations", async (t) => {
  stderrLines(t);
  const { call, writesSent } = await harness(t, undefined, {
    reset: (method) => method === "POST",
  });
  const out = await call("create_annotation", QUOTE);
  assert.match(out.text, /^Error: Could not confirm the annotation create; .*ECONNRESET/);
  assert.match(out.text, /\nHint: The connection to BookOrbit was closed/);
  assert.match(out.text, /Check get_annotations for book 7/);
  assert.equal(writesSent().length, 1);
});

/** A server holding one annotation of the user's; the PATCH answers with the merged result. */
async function restyle(
  t: TestContext,
  stored: Record<string, unknown>,
  input: Record<string, unknown>,
  options: Parameters<typeof harness>[2] = {},
  reply?: () => Reply,
) {
  const current = saved({ color: "#FACC15", note: "Mine.", ...stored });
  const h = await harness(
    t,
    (_method, _path, body) => reply?.() ?? json({ ...current, ...(body as object) }),
    { marked: () => [current], ...options },
  );
  const out = await h.call("update_annotation_style", {
    bookId: 7,
    annotationId: 55,
    ...input,
  });
  return { ...h, out };
}

test("update_annotation_style recolors the user's highlight and returns the previous look", async (t) => {
  const { out, writesSent, requests } = await restyle(
    t,
    {},
    { color: "red", style: "squiggly" },
  );
  assert.notEqual(out.result.isError, true, out.text);
  const lookup = requests.find((r) => r.path.startsWith("/books/7/annotations?"))!;
  const params = new URL(`https://x.invalid${lookup.path}`).searchParams;
  assert.equal(params.get("annotationId"), "55");
  // The unpaginated list writes positions, so a page is always sent.
  assert.equal(params.get("page"), "1");
  assert.deepEqual(writesSent(), [
    {
      method: "PATCH",
      path: "/books/7/annotations/55",
      body: { color: "#F87171", style: "squiggly" },
    },
  ]);
  assert.deepEqual(out.data.previous, {
    color: "#FACC15",
    colorName: "yellow",
    style: "highlight",
  });
  assert.equal(out.data.changed, true);
  assert.equal(out.data.annotation.color, "#F87171");
  assert.equal(out.data.annotation.note, "Mine.");
  assert.equal(out.data.annotation.createdByMcp, false);
});

test("update_annotation_style sends only what differs, and nothing when nothing does", async (t) => {
  const one = await restyle(t, {}, { color: "yellow", style: "underline" });
  assert.deepEqual(one.writesSent()[0].body, { style: "underline" });
  const none = await restyle(t, {}, { color: "yellow", style: "highlight" });
  assert.equal(none.out.data.changed, false);
  assert.equal(none.writesSent().length, 0);
});

test("update_annotation_style never recolors a marker annotation, but can restyle it", async (t) => {
  for (const color of [MARKER, MARKER.toLowerCase()]) {
    const refused = await restyle(t, { color }, { color: "red", style: "underline" });
    assert.equal(refused.out.result.isError, true);
    assert.match(refused.out.text, /Refusing to recolor annotation 55/);
    assert.equal(refused.writesSent().length, 0);
  }
  const styled = await restyle(t, { color: MARKER }, { style: "underline" });
  assert.deepEqual(styled.writesSent()[0].body, { style: "underline" });
  assert.equal(styled.out.data.annotation.createdByMcp, true);
});

test("update_annotation_style never puts the marker on an annotation", async (t) => {
  // config.ts refuses a palette marker; the tool does not rely on that.
  const { out, writesSent } = await restyle(
    t,
    {},
    { color: "red" },
    { annotationColor: "#f87171" },
  );
  assert.equal(out.result.isError, true);
  assert.match(out.text, /marker color/);
  assert.equal(writesSent().length, 0);
});

test("update_annotation_style refuses an empty change and an annotation not in the book", async (t) => {
  const empty = await restyle(t, {}, {});
  assert.match(empty.out.text, /Pass color, style or both/);
  assert.equal(empty.requests.length, 0);
  const absent = await restyle(t, {}, { annotationId: 99, color: "red" });
  assert.equal(absent.out.result.isError, true);
  assert.match(absent.out.text, /Book 7 has no annotation 99/);
  assert.equal(absent.writesSent().length, 0);
});

test("update_annotation_style says when it cannot restore the previous color", async (t) => {
  const { out } = await restyle(t, { color: "#FF3300" }, { color: "red" });
  assert.equal(out.data.previous.colorName, null);
  assert.match(out.data.note, /#FF3300 is not one this tool can set/);
});

test("update_annotation_style is never retried, and says whether the write was sent", async (t) => {
  stderrLines(t);
  for (const reply of [502, 504, "network"] as const) {
    const { out, writesSent } = await restyle(t, {}, { color: "red" }, {}, () =>
      reply === "network" ? "network" : json({ message: "gateway" }, reply),
    );
    assert.equal(out.result.isError, true, String(reply));
    assert.match(out.text, /Could not confirm the annotation update/);
    assert.match(out.text, /get_annotations.*color was #FACC15/);
    assert.equal(writesSent().length, 1, String(reply));
  }
  const unsent = await restyle(
    t,
    {},
    { color: "red" },
    { reset: (method, route) => method === "GET" && route === "/books/7/annotations" },
  );
  assert.match(
    unsent.out.text,
    /annotation update was not sent, so nothing changed: looking up the annotation failed/,
  );
  assert.equal(unsent.writesSent().length, 0);
});
