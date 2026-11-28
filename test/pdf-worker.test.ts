import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import {
  DEFAULT_PDF_EXTRACT_TIMEOUT_MS,
  extractPdfTextInWorker,
  PDF_WORKER_MAX_OLD_GENERATION_MB,
  PdfLimitError,
  PdfMemoryError,
  PdfReadError,
  PdfTimeoutError,
  type PdfTextLimits,
} from "../src/pdf-text.js";
import { makePdf } from "./pdf-fixture.js";

const LIMITS: PdfTextLimits = { maxPages: 2000, maxTextChars: 10_000_000 };
const TIMEOUT = { timeoutMs: DEFAULT_PDF_EXTRACT_TIMEOUT_MS };
const hungWorker = new URL("./fixtures/hung-pdf-worker.mjs", import.meta.url);

test("the default extraction deadline is 90 seconds", () => {
  assert.equal(DEFAULT_PDF_EXTRACT_TIMEOUT_MS, 90_000);
});

test("a worker extraction returns the same text as an in-thread one", async () => {
  const pdf = makePdf({
    pages: [["Front matter."], ["Chapter one."], []],
    outline: [{ title: "One", page: 2 }],
  });
  const result = await extractPdfTextInWorker(pdf, LIMITS, TIMEOUT);
  assert.equal(result.pageCount, 3);
  assert.deepEqual(result.emptyPages, [3]);
  assert.deepEqual(
    result.sections.map((s) => [s.label, s.pageStart, s.pageEnd]),
    [
      ["Page 1", 1, 1],
      ["One", 2, 3],
    ],
  );
  assert.equal(result.texts[1], "[Page 2]\nChapter one.\n\n[Page 3]\n");
});

test("the bytes are transferred to the worker, not copied", async () => {
  const pdf = makePdf({ pages: [["Transferred."]] });
  const pending = extractPdfTextInWorker(pdf, LIMITS, TIMEOUT);
  assert.equal(pdf.byteLength, 0, "the caller's buffer is detached");
  assert.match((await pending).texts[0], /Transferred\./);
});

test("a view onto a larger buffer is copied, leaving the rest of the buffer intact", async () => {
  const pdf = makePdf({ pages: [["A view."]] });
  const backing = new Uint8Array(pdf.byteLength + 8);
  backing.set(pdf, 4);
  const view = backing.subarray(4, 4 + pdf.byteLength);
  assert.match(
    (await extractPdfTextInWorker(view, LIMITS, TIMEOUT)).texts[0],
    /A view\./,
  );
  assert.equal(backing.byteLength, pdf.byteLength + 8);
});

test("limit and read errors keep their types across the worker boundary", async () => {
  const pdf = makePdf({ pages: [["One."], ["Two."]] });
  await assert.rejects(
    extractPdfTextInWorker(pdf, { ...LIMITS, maxPages: 1 }, TIMEOUT),
    (error: unknown) =>
      error instanceof PdfLimitError &&
      /2 pages, over the 1-page limit/.test(error.detail),
  );
  await assert.rejects(
    extractPdfTextInWorker(new TextEncoder().encode("not a PDF"), LIMITS, TIMEOUT),
    (error: unknown) =>
      error instanceof PdfReadError && /could not be read as a PDF/.test(error.message),
  );
});

test("the deadline trips on a synthetic PDF given a tiny timeout", async () => {
  const pdf = makePdf({ pages: [["Too slow for a one-millisecond deadline."]] });
  await assert.rejects(
    extractPdfTextInWorker(pdf, LIMITS, { timeoutMs: 1 }),
    (error: unknown) =>
      error instanceof PdfTimeoutError &&
      error.timeoutMs === 1 &&
      /took longer than the 1 ms limit/.test(error.message),
  );
});

test("a hung extraction is terminated at the deadline", async () => {
  const started = Date.now();
  await assert.rejects(
    extractPdfTextInWorker(makePdf({ pages: [["Never read."]] }), LIMITS, {
      timeoutMs: 300,
      workerUrl: hungWorker,
    }),
    (error: unknown) =>
      error instanceof PdfTimeoutError && /the 300 ms limit/.test(error.message),
  );
  const elapsed = Date.now() - started;
  assert.ok(elapsed >= 290 && elapsed < 5_000, `rejected after ${elapsed} ms`);
  // A worker left spinning would keep this test process alive past the run.
});

test("timers keep running while a large PDF is extracted", async () => {
  const line = "Synthetic filler text for a long page, the same on every line.";
  const pdf = makePdf({
    pages: Array.from({ length: 800 }, () => Array.from({ length: 45 }, () => line)),
  });
  let ticks = 0;
  let last = performance.now();
  let maxGap = 0;
  const interval = setInterval(() => {
    const now = performance.now();
    maxGap = Math.max(maxGap, now - last);
    last = now;
    ticks++;
  }, 10);
  const started = performance.now();
  try {
    const result = await extractPdfTextInWorker(pdf, LIMITS, TIMEOUT);
    assert.equal(result.pageCount, 800);
  } finally {
    clearInterval(interval);
  }
  const elapsed = performance.now() - started;
  maxGap = Math.max(maxGap, performance.now() - last);
  assert.ok(ticks >= 10, `${ticks} timer ticks in ${elapsed.toFixed(0)} ms`);
  assert.ok(
    maxGap < 250,
    `the event loop stalled for ${maxGap.toFixed(0)} ms of ${elapsed.toFixed(0)} ms`,
  );
});

const replyWorker = new URL("./fixtures/reply-pdf-worker.mjs", import.meta.url);
/** The reply the fixture worker posts back, carried as the "PDF" bytes. */
const replyBytes = (reply: unknown) => new TextEncoder().encode(JSON.stringify(reply));

test(
  "a malformed worker reply is a clean error, never an unhandled rejection",
  { timeout: 10_000 },
  async (t) => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    t.after(() => process.off("unhandledRejection", onUnhandled));
    for (const reply of [
      null,
      "garbage",
      42,
      [],
      {},
      { ok: true },
      { ok: true, result: null },
      { ok: true, result: { pageCount: 1, texts: "not an array" } },
      { ok: false },
      { ok: false, kind: "limit" },
      { ok: false, kind: "mystery", message: "x" },
    ]) {
      await assert.rejects(
        extractPdfTextInWorker(replyBytes(reply), LIMITS, {
          timeoutMs: 5_000,
          workerUrl: replyWorker,
        }),
        (error: unknown) =>
          error instanceof Error &&
          !(error instanceof PdfTimeoutError) &&
          /^PDF text extraction failed: the worker sent a malformed reply$/.test(
            error.message,
          ),
        `reply ${JSON.stringify(reply)}`,
      );
    }
    await new Promise((done) => setImmediate(done));
    assert.deepEqual(unhandled, []);
  },
);

test("a well-formed reply from a stand-in worker is passed through", async () => {
  const result = {
    pageCount: 1,
    emptyPages: [],
    sections: [],
    texts: [],
    totalChars: 0,
  };
  assert.deepEqual(
    await extractPdfTextInWorker(replyBytes({ ok: true, result }), LIMITS, {
      timeoutMs: 5_000,
      workerUrl: replyWorker,
    }),
    result,
  );
  await assert.rejects(
    extractPdfTextInWorker(
      replyBytes({ ok: false, kind: "read", message: "bad xref" }),
      LIMITS,
      { timeoutMs: 5_000, workerUrl: replyWorker },
    ),
    (error: unknown) => error instanceof PdfReadError && error.message === "bad xref",
  );
});

const memoryHog = new URL("./fixtures/memory-hog-pdf-worker.mjs", import.meta.url);

test("the worker heap limit defaults to 512 MiB", () => {
  assert.equal(PDF_WORKER_MAX_OLD_GENERATION_MB, 512);
});

test("a worker that runs out of heap is a clear memory error, and the process carries on", async () => {
  await assert.rejects(
    extractPdfTextInWorker(makePdf({ pages: [["Never read."]] }), LIMITS, {
      timeoutMs: 30_000,
      workerUrl: memoryHog,
      maxOldGenerationSizeMb: 16,
    }),
    (error: unknown) =>
      error instanceof PdfMemoryError &&
      error.limitMb === 16 &&
      error.message ===
        "PDF text extraction ran out of memory: it needed more than the 16 MiB worker heap limit",
  );
  // The next extraction, with the default limit, still works.
  const result = await extractPdfTextInWorker(
    makePdf({ pages: [["Still alive."]] }),
    LIMITS,
    TIMEOUT,
  );
  assert.match(result.texts[0], /Still alive\./);
});

/** A stand-in Worker whose terminate() never finishes, like a thread stuck in native code. */
class StuckWorker extends EventEmitter {
  terminations = 0;
  constructor(reply: unknown) {
    super();
    setImmediate(() => this.emit("message", reply));
  }
  terminate(): Promise<number> {
    this.terminations++;
    return new Promise(() => undefined);
  }
}
const goodReply = {
  ok: true,
  result: { pageCount: 1, emptyPages: [], sections: [], texts: [], totalChars: 0 },
};
const pending = Symbol("pending");
const stateOf = (promise: Promise<unknown>) =>
  Promise.race([
    promise.then(() => "settled"),
    new Promise((r) => setTimeout(r, 30, pending)),
  ]);

test("a worker whose terminate() hangs releases the caller after the grace, but its exit is still awaited", async () => {
  let fake: StuckWorker | undefined;
  let exited: Promise<void> | undefined;
  const result = await extractPdfTextInWorker(new Uint8Array(8), LIMITS, {
    timeoutMs: 5_000,
    createWorker: () => (fake = new StuckWorker(goodReply)),
    terminateGraceMs: 20,
    exitFallbackMs: 60_000,
    trackExit: (promise) => (exited = promise),
  });
  assert.deepEqual(result, goodReply.result);
  assert.equal(fake!.terminations, 1);
  assert.ok(exited, "the caller is told when the thread is gone");
  assert.equal(await stateOf(exited), pending, "the thread has not exited yet");
  fake!.emit("exit", 1);
  assert.equal(await stateOf(exited), "settled");
});

test("a worker that never exits is given up on after the bounded fallback, with one stderr line", async (t) => {
  const errors = t.mock.method(console, "error", () => undefined);
  let exited: Promise<void> | undefined;
  await extractPdfTextInWorker(new Uint8Array(8), LIMITS, {
    timeoutMs: 5_000,
    createWorker: () => new StuckWorker(goodReply),
    terminateGraceMs: 10,
    exitFallbackMs: 50,
    trackExit: (promise) => (exited = promise),
  });
  assert.equal(await stateOf(exited!), pending);
  await exited;
  assert.equal(errors.mock.callCount(), 1);
  assert.match(
    String(errors.mock.calls[0].arguments[0]),
    /^bookorbit-mcp: a stopped PDF worker had not exited \d+ ms after it was terminated; the next PDF build starts anyway\.$/,
  );
});

test("a real worker's exit is reported once it has stopped", async () => {
  let exited: Promise<void> | undefined;
  await extractPdfTextInWorker(makePdf({ pages: [["Exit."]] }), LIMITS, {
    ...TIMEOUT,
    trackExit: (promise) => (exited = promise),
  });
  assert.equal(await stateOf(exited!), "settled");
});
