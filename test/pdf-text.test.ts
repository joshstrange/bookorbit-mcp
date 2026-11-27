import { test } from "node:test";
import assert from "node:assert/strict";
import {
  extractPdfText,
  PdfLimitError,
  PdfReadError,
  type PdfTextLimits,
} from "../src/pdf-text.js";
import { makePdf } from "./pdf-fixture.js";

const LIMITS: PdfTextLimits = { maxPages: 2000, maxTextChars: 10_000_000 };

const pages = [
  ["Front matter of a synthetic book."],
  ["Chapter one begins here.", "It has a second line."],
  ["Chapter one continues."],
  [],
  ["Chapter two (with parentheses) and a \\ backslash."],
];

test("outline entries become sections with page ranges; earlier pages get their own section", async () => {
  const pdf = makePdf({
    pages,
    outline: [
      { title: "Chapter One", page: 2, children: [{ title: "A subsection", page: 3 }] },
      { title: "Chapter Two", page: 5, named: true },
    ],
  });
  const result = await extractPdfText(pdf, LIMITS);
  assert.equal(result.pageCount, 5);
  assert.deepEqual(
    result.sections.map((s) => [s.index, s.label, s.pageStart, s.pageEnd]),
    [
      [0, "Page 1", 1, 1],
      [1, "Chapter One", 2, 2],
      [2, "A subsection", 3, 4],
      [3, "Chapter Two", 5, 5],
    ],
  );
  assert.deepEqual(result.emptyPages, [4]);
  assert.match(
    result.texts[1],
    /^\[Page 2\]\nChapter one begins here\.\nIt has a second line\.$/,
  );
  assert.equal(result.texts[2], "[Page 3]\nChapter one continues.\n\n[Page 4]\n");
  assert.match(result.texts[3], /Chapter two \(with parentheses\) and a \\ backslash\./);
  assert.equal(
    result.totalChars,
    result.texts.reduce((n, t) => n + t.length, 0),
  );
  for (const [i, s] of result.sections.entries()) {
    assert.equal(s.charCount, result.texts[i].length);
    assert.equal(s.spineHref, "");
    assert.equal(s.startAnchor, null);
    assert.equal(s.endAnchor, null);
  }
  assert.equal(result.sections[1].wordCount, 9);
});

test("without an outline every page is its own section", async () => {
  const result = await extractPdfText(makePdf({ pages }), LIMITS);
  assert.deepEqual(
    result.sections.map((s) => [s.label, s.pageStart, s.pageEnd]),
    [1, 2, 3, 4, 5].map((n) => [`Page ${n}`, n, n]),
  );
  assert.deepEqual(result.emptyPages, [4]);
  assert.equal(result.texts[3], "[Page 4]\n");
  assert.equal(result.sections[3].wordCount, 0);
});

test("entries on one page are joined, and broken or destination-less entries are skipped", async () => {
  const pdf = makePdf({
    pages,
    outline: [
      { title: "No destination" },
      { title: "Broken", broken: true },
      { title: "Part I", page: 2 },
      { title: "Chapter One", page: 2 },
      { title: "Range start", page: 4 },
    ],
  });
  const result = await extractPdfText(pdf, LIMITS);
  assert.deepEqual(
    result.sections.map((s) => [s.label, s.pageStart, s.pageEnd]),
    [
      ["Page 1", 1, 1],
      ["Part I / Chapter One", 2, 3],
      ["Range start", 4, 5],
    ],
  );
});

test("a front-matter range before the first outline entry is labeled as pages", async () => {
  const pdf = makePdf({ pages, outline: [{ title: "Late", page: 3 }] });
  const result = await extractPdfText(pdf, LIMITS);
  assert.deepEqual(
    result.sections.map((s) => [s.label, s.pageStart, s.pageEnd]),
    [
      ["Pages 1–2", 1, 2],
      ["Late", 3, 5],
    ],
  );
});

test("a PDF with no text at all is flagged on every page", async () => {
  const result = await extractPdfText(makePdf({ pages: [[], []] }), LIMITS);
  assert.deepEqual(result.emptyPages, [1, 2]);
  assert.equal(result.totalChars, "[Page 1]\n".length * 2);
});

test("page and character limits stop the extraction with an error naming the limit", async () => {
  const pdf = makePdf({ pages });
  await assert.rejects(
    extractPdfText(pdf, { ...LIMITS, maxPages: 4 }),
    (error: unknown) =>
      error instanceof PdfLimitError &&
      /5 pages, over the 4-page limit/.test(error.message),
  );
  await assert.rejects(
    extractPdfText(pdf, { ...LIMITS, maxTextChars: 60 }),
    (error: unknown) =>
      error instanceof PdfLimitError && /more than 60 characters/.test(error.message),
  );
});

test("bytes that are not a PDF fail with a read error", async () => {
  await assert.rejects(
    extractPdfText(new TextEncoder().encode("not a pdf at all"), LIMITS),
    PdfReadError,
  );
});
