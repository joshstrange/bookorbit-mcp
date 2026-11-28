import { test } from "node:test";
import assert from "node:assert/strict";
import { AnchorError, anchorQuote } from "../src/annotation-anchor.js";
import { parseXml, XHTML_ENTITY_PUBLIC_IDS } from "../src/xml-dom.js";

import {
  accepted,
  doctype,
  htmlFallback,
  refused,
  unsupported,
  xhtml,
} from "./xml-fidelity-cases.js";

/** Parser fidelity with BookOrbit's reader; see the fixture for how the cases were checked. */
const place = (chapter: string, quote = "target words") =>
  anchorQuote(chapter, {
    quote,
    spineCfi: "epubcfi(/6/2)",
    startAnchor: null,
    endAnchor: null,
  });

for (const [name, chapter] of refused)
  test(`refused like Chromium: ${name}`, () => {
    assert.throws(
      () => place(chapter),
      (error: unknown) =>
        error instanceof AnchorError &&
        /not well-formed XHTML.*parses it as HTML/.test(error.message),
    );
  });

for (const [name, chapter] of unsupported)
  test(`refused as unsupported, though Chromium accepts it: ${name}`, () => {
    assert.throws(
      () => place(chapter),
      (error: unknown) =>
        error instanceof AnchorError &&
        /(internal DTD subset|nested more than 1000 deep).*cannot compute a position/.test(
          error.message,
        ),
    );
  });

test("the realistic HTML-fallback chapters from the review are refused", () => {
  for (const chapter of htmlFallback) assert.throws(() => place(chapter), AnchorError);
});

for (const [name, chapter] of accepted)
  test(`accepted like Chromium: ${name}`, () => {
    assert.equal(place(chapter).text, "target words");
  });

test("HTML entities resolve for each of Chromium's XHTML public identifiers", () => {
  assert.equal(XHTML_ENTITY_PUBLIC_IDS.size, 11);
  for (const id of XHTML_ENTITY_PUBLIC_IDS) {
    const chapter = xhtml("<p>a&nbsp;b&hellip;&eacute; target words</p>", {
      doctype: doctype(id),
    });
    assert.equal(place(chapter, "a b…é target").text, "a b…é target", id);
  }
});

test("the package document is checked the same way", () => {
  assert.throws(() => parseXml('<package xmlns="x"><o:p/></package>'), /unbound/);
  assert.equal(
    parseXml('<package xmlns="http://www.idpf.org/2007/opf"><spine/></package>')
      .documentElement.localName,
    "package",
  );
});
