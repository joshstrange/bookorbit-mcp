import { test } from "node:test";
import assert from "node:assert/strict";
import {
  AnchorError,
  anchorQuote,
  resolveCfiText,
  spineItemCfi,
} from "../src/annotation-anchor.js";

/**
 * Synthetic chapters. The expected CFIs in the first tests are the ones
 * BookOrbit v3.10.0's own converter produces for the same markup and text
 * (server/src/modules/position-converter/position-converter.core.test.ts),
 * which mirrors the vendored foliate-js epubcfi.js the web reader uses.
 */
const chapter = (body: string, head = "<head><title>T</title></head>") =>
  `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
${head}
<body>${body}</body>
</html>`;

const SIMPLE = `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
<head><title>T</title></head>
<body>
  <p>The quick brown fox jumps over the lazy dog.</p>
  <p>Second <em>paragraph</em> with <strong>nested</strong> text.</p>
</body>
</html>`;

const INDENTED = `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
<head><title>T</title></head>
<body>
  <p>
    Hello   world
  </p>
</body>
</html>`;

const SPINE = "epubcfi(/6/2)";
const anchor = (xhtml: string, quote: string, extra: object = {}) =>
  anchorQuote(xhtml, {
    quote,
    spineCfi: SPINE,
    startAnchor: null,
    endAnchor: null,
    ...extra,
  });

test("a quote inside one text node matches BookOrbit's CFI exactly", () => {
  const result = anchor(SIMPLE, "quick");
  assert.equal(result.cfi, "epubcfi(/6/2!/4/2,/1:4,/1:9)");
  assert.equal(result.text, "quick");
  assert.deepEqual([result.occurrence, result.occurrences], [1, 1]);
});

test("a quote inside a nested inline element steps into it", () => {
  assert.equal(anchor(SIMPLE, "nested").cfi, "epubcfi(/6/2!/4/4/4,/1:0,/1:6)");
  const multi = chapter("<p>one <em>two</em> three</p>");
  assert.equal(anchor(multi, "two").cfi, "epubcfi(/6/2!/4/2/2,/1:0,/1:3)");
  // The text after an element is the next odd chunk.
  assert.equal(anchor(multi, "three").cfi, "epubcfi(/6/2!/4/2,/3:1,/3:6)");
});

test("a quote across inline tags spans from one element's text into another's", () => {
  const result = anchor(SIMPLE, "paragraph with nested");
  assert.equal(result.cfi, "epubcfi(/6/2!/4/4,/2/1:0,/4/1:6)");
  assert.equal(result.text, "paragraph with nested");
  const spanning = anchor(
    chapter("<p>an <em>emphasised</em> word</p>"),
    "an emphasised word",
  );
  assert.equal(spanning.cfi, "epubcfi(/6/2!/4/2,/1:0,/3:5)");
});

test("a quote across paragraphs shares only the body step", () => {
  const result = anchor(SIMPLE, "lazy dog. Second");
  assert.equal(result.cfi, "epubcfi(/6/2!/4,/2/1:35,/4/1:6)");
  // BookOrbit's own cross-element example: offset 40 of the first paragraph to 6 of the second.
  assert.equal(anchor(SIMPLE, "dog. Second").cfi, "epubcfi(/6/2!/4,/2/1:40,/4/1:6)");
});

test("whitespace in the quote and the markup is normalized, offsets stay raw", () => {
  const result = anchor(INDENTED, "  Hello world ");
  assert.equal(result.cfi, "epubcfi(/6/2!/4/2,/1:5,/1:18)");
  assert.equal(result.text, "Hello world");
  assert.equal(anchor(INDENTED, "world").cfi, "epubcfi(/6/2!/4/2,/1:13,/1:18)");
});

test("offsets count UTF-16 code units, like browser ranges", () => {
  const astral = chapter("<p>ab\u{1F600}cd efgh</p>");
  assert.equal(anchor(astral, "cd").cfi, "epubcfi(/6/2!/4/2,/1:4,/1:6)");
});

test("element ids become CFI assertions on their steps", () => {
  const xhtml = chapter(
    '<section id="s1"><p id="p-1">Find the needle here.</p></section>',
  );
  assert.equal(anchor(xhtml, "needle").cfi, "epubcfi(/6/2!/4/2[s1]/2[p-1],/1:9,/1:15)");
  // Assertion characters are escaped as epubcfi.js does.
  const odd = chapter('<p id="a[b]">Odd id text.</p>');
  assert.equal(anchor(odd, "id text").cfi, "epubcfi(/6/2!/4/2[a^[b^]],/1:4,/1:11)");
});

test("text split by a comment is one chunk, entities are decoded and CRLF is LF", () => {
  assert.equal(
    anchor(chapter("<p>ab<!-- note -->cd ef</p>"), "cd").cfi,
    "epubcfi(/6/2!/4/2,/1:2,/1:4)",
  );
  assert.equal(
    anchor(chapter("<p>a&amp;b &#x201C;quick&#8221; fox</p>"), "quick").cfi,
    "epubcfi(/6/2!/4/2,/1:5,/1:10)",
  );
  const crlf = chapter("<p>line one\nline two</p>").replace(/\n/g, "\r\n");
  assert.equal(anchor(crlf, "line two").cfi, "epubcfi(/6/2!/4/2,/1:9,/1:17)");
});

test("head text is never matched, and curly quotes match straight ones", () => {
  const xhtml = chapter(
    "<p>Title text, “quoted” and it’s here.</p>",
    "<head><title>Title text</title></head>",
  );
  const titled = anchor(xhtml, "Title text");
  assert.equal(titled.occurrences, 1);
  assert.equal(titled.cfi, "epubcfi(/6/2!/4/2,/1:0,/1:10)");
  const quoted = anchor(xhtml, '"quoted" and it\'s');
  assert.equal(quoted.text, "“quoted” and it’s");
  assert.equal(quoted.cfi, "epubcfi(/6/2!/4/2,/1:12,/1:29)");
});

test("an ambiguous quote needs occurrence, which picks the nth match", () => {
  const xhtml = chapter("<p>the bell rang</p><p>the bell rang again</p>");
  assert.throws(
    () => anchor(xhtml, "the bell"),
    (error: unknown) =>
      error instanceof AnchorError &&
      /appears 2 times in this chapter; pass occurrence \(1-2\) or a longer quote/.test(
        error.message,
      ),
  );
  const second = anchor(xhtml, "the bell", { occurrence: 2 });
  assert.equal(second.cfi, "epubcfi(/6/2!/4/4,/1:0,/1:8)");
  assert.deepEqual([second.occurrence, second.occurrences], [2, 2]);
  assert.equal(anchor(xhtml, "rang again").cfi, "epubcfi(/6/2!/4/4,/1:9,/1:19)");
  assert.throws(
    () => anchor(xhtml, "the bell", { occurrence: 3 }),
    /occurrence 3 is out of range: the quote appears 2 times/,
  );
});

test("a missing quote is a clear error", () => {
  assert.throws(
    () => anchor(SIMPLE, "a sentence that is not there"),
    (error: unknown) =>
      error instanceof AnchorError && /was not found in this chapter/.test(error.message),
  );
  assert.throws(() => anchor(SIMPLE, "   "), /quote is empty/);
});

test("only the section's anchor range is searched", () => {
  const xhtml = chapter(
    '<h2 id="one">One</h2><p>shared words</p><h2 id="two">Two</h2><p>shared words</p>',
  );
  assert.equal(anchor(xhtml, "shared words", { occurrence: 1 }).occurrences, 2);
  const first = anchor(xhtml, "shared words", { endAnchor: "two" });
  assert.equal(first.cfi, "epubcfi(/6/2!/4/4,/1:0,/1:12)");
  const second = anchor(xhtml, "shared words", { startAnchor: "two" });
  assert.equal(second.cfi, "epubcfi(/6/2!/4/8,/1:0,/1:12)");
  assert.throws(
    () => anchor(xhtml, "One", { startAnchor: "two" }),
    /was not found in this chapter/,
  );
});

test("each generated CFI resolves back to the matched text through the epubcfi.js model", () => {
  for (const [xhtml, quote] of [
    [SIMPLE, "paragraph with nested"],
    [SIMPLE, "dog. Second paragraph"],
    [INDENTED, "Hello world"],
    [chapter("<p>ab<!-- c -->cd <b>e<i>f</i>g</b> h</p>"), "cd efg h"],
  ] as const) {
    const { cfi, text } = anchor(xhtml, quote);
    assert.equal(resolveCfiText(xhtml, cfi), text, cfi);
  }
});

test("markup the reader would parse as HTML, not XHTML, is refused", () => {
  assert.throws(
    () => anchor("<html><body><p>No namespace here.</p></body></html>", "namespace"),
    /no XML namespace.*parses it as HTML/,
  );
  assert.throws(
    () => anchor(chapter("<p>Broken <em>nesting</p></em>"), "Broken"),
    /not well-formed XHTML/,
  );
  // A named HTML entity needs an XHTML DOCTYPE for a browser's XML parser.
  assert.throws(
    () => anchor(chapter("<p>a&nbsp;b</p>"), "a"),
    /named entity &nbsp; without an XHTML DOCTYPE/,
  );
  const doctype = `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.1//EN" "http://www.w3.org/TR/xhtml11/DTD/xhtml11.dtd">
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>T</title></head><body><p>a&nbsp;b&mdash;c</p></body></html>`;
  assert.equal(anchor(doctype, "a b").cfi, "epubcfi(/6/2!/4/2,/1:0,/1:3)");
});

const opf = (spine: string, extra = "") => `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>T</dc:title></metadata>
  <manifest>
    <item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/>
    <item id="c2" href="c2.xhtml" media-type="application/xhtml+xml"/>
  </manifest>${extra}
  ${spine}
</package>`;

test("the spine step is computed from the package document like epubcfi.js fromElements", () => {
  const plain = opf('<spine><itemref idref="c1"/><itemref idref="c2"/></spine>');
  assert.equal(spineItemCfi(plain, "c1"), "epubcfi(/6/2)");
  assert.equal(spineItemCfi(plain, "c2"), "epubcfi(/6/4)");
  const withIds = opf(
    '<spine id="sp" toc="ncx"><itemref idref="c1" id="r1"/><itemref idref="c2" id="r2"/></spine>',
  );
  assert.equal(spineItemCfi(withIds, "c2"), "epubcfi(/6[sp]/4[r2])");
  // An extra element before the spine moves its step.
  const moved = opf('<spine><itemref idref="c2"/></spine>', "\n  <bindings/>");
  assert.equal(spineItemCfi(moved, "c2"), "epubcfi(/8/2)");
  assert.throws(() => spineItemCfi(plain, "missing"), /no itemref for "missing"/);
});

test("the stored text is the range's own text, as the reader's selection would give it", () => {
  // A <br/> separates words in the chapter text but adds no text to a DOM range.
  const br = anchor(chapter("<p>one<br/>two three</p>"), "one two");
  assert.equal(br.cfi, "epubcfi(/6/2!/4/2,/1:0,/3:3)");
  assert.equal(br.text, "onetwo");
  // Soft hyphens match a quote without them and stay in the stored text.
  const shy = anchor(chapter("<p>an extra­ordinary day</p>"), "extraordinary day");
  assert.equal(shy.cfi, "epubcfi(/6/2!/4/2,/1:3,/1:21)");
  assert.equal(shy.text, "extra­ordinary day");
});

test("a quote that appears more than 1,000 times is refused, in linear time", () => {
  // 4 MiB of "a " and a 5,000-character quote of the same: every position
  // matches, so an unbounded overlapping search costs n·m (seconds here).
  const repetitive = chapter(`<p>${"a ".repeat(2 * 1024 * 1024)}</p>`);
  // The same size with one rare word: parsing and streaming alone.
  const baseline = chapter(`<p>${"a ".repeat(2 * 1024 * 1024 - 4)}rare</p>`);
  let start = performance.now();
  anchor(baseline, "rare");
  const linear = performance.now() - start;
  start = performance.now();
  assert.throws(
    () => anchor(repetitive, "a ".repeat(2500).trim(), { occurrence: 1 }),
    /appears more than 1000 times in this chapter; use a longer quote/,
  );
  const elapsed = performance.now() - start;
  // A ratio, so a busy machine slows both runs alike.
  assert.ok(
    elapsed < 4 * linear + 100,
    `took ${elapsed.toFixed(0)} ms; parsing the same size took ${linear.toFixed(0)} ms`,
  );
});
