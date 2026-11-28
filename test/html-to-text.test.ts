import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { htmlToText } from "../src/html-to-text.js";

const chapterXhtml = readFileSync(
  fileURLToPath(new URL("./fixtures/chapter-bundle.xhtml", import.meta.url)),
  "utf8",
);

test("strips tags and decodes entities, preserving paragraph breaks", () => {
  const html =
    "<body><h1>Title</h1><p>Hello &amp; <b>world</b>.</p><p>Second&#8212;para.</p></body>";
  const text = htmlToText(html);
  assert.equal(text, "Title\n\nHello & world.\n\nSecond—para.");
});

test("drops script and style content", () => {
  const html =
    "<body><style>.x{color:red}</style><p>Keep</p><script>alert(1)</script></body>";
  assert.equal(htmlToText(html), "Keep");
});

test("anchor range extracts only the requested slice", () => {
  const html =
    '<body><p>intro</p><h2 id="ch002">Two</h2><p>alpha</p><h2 id="ch003">Three</h2><p>beta</p></body>';
  const slice = htmlToText(html, "ch002", "ch003");
  assert.match(slice, /Two/);
  assert.match(slice, /alpha/);
  assert.doesNotMatch(slice, /intro/);
  assert.doesNotMatch(slice, /beta/);
  assert.doesNotMatch(slice, /Three/);
});

test("null start extracts from the top up to the first anchor", () => {
  const html = '<body><p>intro</p><h2 id="ch002">Two</h2><p>alpha</p></body>';
  const slice = htmlToText(html, null, "ch002");
  assert.match(slice, /intro/);
  assert.doesNotMatch(slice, /alpha/);
});

test("real bundled chapter file: slicing isolates one chapter", () => {
  const first = htmlToText(chapterXhtml, null, "ch002");
  const second = htmlToText(chapterXhtml, "ch002", "ch003");
  assert.ok(first.length > 200, "first chapter should have substantial text");
  assert.ok(second.length > 200, "second chapter should have substantial text");
  // The two slices are different content.
  assert.notEqual(first.slice(0, 200), second.slice(0, 200));
  // Whole-file extraction is larger than any single slice.
  const whole = htmlToText(chapterXhtml);
  assert.ok(whole.length > first.length);
});

// --- markup that is not content --------------------------------------------

const XHTML_BODY =
  '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>T</title></head>' +
  "<body><p>Hello.</p></body></html>";

test("an XML declaration and a bare DOCTYPE never reach the text", () => {
  assert.equal(
    htmlToText(`<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE html>\n${XHTML_BODY}`),
    "Hello.",
  );
});

test("a DOCTYPE with a public and system id, after an XML declaration, never reaches the text", () => {
  assert.equal(
    htmlToText(
      '<?xml version="1.0" encoding="utf-8" standalone="no"?>\n' +
        '<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.1//EN"\n' +
        '  "http://www.w3.org/TR/xhtml11/DTD/xhtml11.dtd">\n' +
        XHTML_BODY,
    ),
    "Hello.",
  );
});

test("a lowercase doctype, an internal subset and other declarations are dropped", () => {
  assert.equal(htmlToText(`<!doctype html>\n${XHTML_BODY}`), "Hello.");
  assert.equal(
    htmlToText(
      '<!DOCTYPE html [\n  <!ENTITY nbsp "&#160;">\n  <!ENTITY book "Synthetic">\n]>\n' +
        XHTML_BODY,
    ),
    "Hello.",
  );
});

test("processing instructions and comments anywhere are dropped", () => {
  assert.equal(
    htmlToText(
      '<?xml-stylesheet href="s.css"?><html><body><!-- a note --><p>One<?pagebreak 3?> two.</p>' +
        "<!--\n<p>commented out</p>\n--><p>Three.</p></body></html>",
    ),
    "One two.\n\nThree.",
  );
});

test("a CDATA section keeps its content as text, never its markers", () => {
  assert.equal(
    htmlToText("<body><p>a <![CDATA[x < y & <?z?>]]> b</p></body>"),
    "a x < y & <?z?> b",
  );
});

test("escaped markup in the content is still text", () => {
  assert.equal(
    htmlToText("<body><p>&lt;!DOCTYPE html&gt; and &lt;?xml?&gt; are markup.</p></body>"),
    "<!DOCTYPE html> and <?xml?> are markup.",
  );
});

test("a section made only of a prolog is empty", () => {
  assert.equal(
    htmlToText('<?xml version="1.0"?>\n<!DOCTYPE html>\n<html><body></body></html>'),
    "",
  );
});

/**
 * Run `fn` and fail if it takes longer than `ms` (guards against ReDoS-style
 * blowups). The inputs take tens of milliseconds; a quadratic or exponential
 * regression takes minutes, so the limit leaves a slow or shared CI runner
 * plenty of room.
 */
const LIMIT_MS = 5000;
function within(ms: number, fn: () => unknown): void {
  const start = performance.now();
  fn();
  const elapsed = performance.now() - start;
  assert.ok(elapsed < ms, `took ${elapsed.toFixed(0)} ms (limit ${ms} ms)`);
}

test("an unterminated DOCTYPE with a repeated internal subset is linear, not exponential", () => {
  const hostile = "<!DOCTYPE" + "[]".repeat(512 * 1024) + "<p>tail</p>";
  within(LIMIT_MS, () => htmlToText(hostile));
  within(LIMIT_MS, () => htmlToText("<!DOCTYPE" + "[]".repeat(60)));
});

test("repeated unterminated comments, CDATA and processing instructions are linear", () => {
  const mib = 1024 * 1024;
  for (const unit of ["<!--", "<![CDATA[", "<?", "<?x", "<!DOCTYPE", "<!"]) {
    const hostile = unit.repeat(Math.ceil(mib / unit.length));
    within(LIMIT_MS, () => htmlToText(`<p>before</p>${hostile}`));
  }
});

test("an unterminated comment runs to the end of the input, as in browsers", () => {
  assert.equal(htmlToText("<p>kept</p><!-- never closed <p>gone</p>"), "kept");
});

test("a bare <! or <? in malformed text does not eat the paragraph", () => {
  assert.equal(htmlToText("<p>Wait <! what?</p><p>Next</p>"), "Wait <! what?\n\nNext");
  assert.equal(htmlToText("<p>Really <? sure</p><p>Next</p>"), "Really <? sure\n\nNext");
  assert.equal(htmlToText("<p>Hey <!wow> there</p>"), "Hey <!wow> there");
});

test("a DOCTYPE with an unmatched quote ends at the next > instead of emptying the file", () => {
  assert.equal(
    htmlToText('<!DOCTYPE html PUBLIC "unclosed><p>Kept</p><p>Also kept</p>'),
    "Kept\n\nAlso kept",
  );
});

test("a ] inside a quoted value in the internal subset does not end the subset", () => {
  assert.equal(
    htmlToText('<!DOCTYPE x [ <!ENTITY a "x]y"> <!-- a ] here --> ]><p>Kept</p>'),
    "Kept",
  );
});

test("an unterminated processing instruction ends at the next > instead of eating the file", () => {
  const text = htmlToText("<p>Before</p><?php echo 1;<p>Kept</p><p>Also kept</p>");
  assert.match(text, /Before/);
  assert.match(text, /Kept/);
  assert.match(text, /Also kept/);
});

test("repeated unclosed declarations and processing instructions stay linear", () => {
  const mib = 1024 * 1024;
  for (const unit of [
    '<!DOCTYPE "a>',
    "<!DOCTYPE [>",
    "<?x>",
    '<!DOCTYPE [ "x]y" >',
    "<!DOCTYPE [",
  ]) {
    const hostile = unit.repeat(Math.ceil(mib / unit.length));
    within(LIMIT_MS, () => htmlToText(`<p>before</p>${hostile}<p>after</p>`));
  }
});
