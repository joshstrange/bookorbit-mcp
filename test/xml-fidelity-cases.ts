/**
 * Chapter markup for the parser-fidelity tests (xml-fidelity.test.ts).
 * foliate-js parses a chapter with the browser's XML parser and re-parses it
 * as HTML when that reports any error, so create_annotation must refuse
 * exactly the chapters Chromium rejects. Every case here was checked
 * against Chromium 1248's DOMParser ("application/xhtml+xml"): `refused`
 * gives a parsererror there, `accepted` does not, and `unsupported` is
 * accepted by Chromium but refused by the MCP on purpose. Each chapter
 * contains the quote "target words".
 */
export const xhtml = (
  body: string,
  opts: { doctype?: string; pre?: string; rootAttrs?: string } = {},
) =>
  `${opts.pre ?? '<?xml version="1.0" encoding="utf-8"?>\n'}${opts.doctype ?? ""}` +
  `<html xmlns="http://www.w3.org/1999/xhtml"${opts.rootAttrs ?? ""}>\n` +
  `<head><title>T</title></head>\n<body>${body}</body>\n</html>`;
export const doctype = (publicId: string) =>
  `<!DOCTYPE html PUBLIC "${publicId}" "http://example.invalid/x.dtd">\n`;
export const XHTML_11 = doctype("-//W3C//DTD XHTML 1.1//EN");

export const refused: Array<[string, string]> = [
  // Namespaces in XML.
  ["an unbound element prefix (Word's <o:p>)", xhtml("<p>a <o:p></o:p>target words</p>")],
  ["an unbound attribute prefix", xhtml('<p q:a="1">target words</p>')],
  ["xmlns:q bound to the empty string", xhtml('<p xmlns:q="">target words</p>')],
  [
    "duplicate expanded attribute names",
    xhtml('<p xmlns:a="urn:x" xmlns:b="urn:x" a:k="1" b:k="2">target words</p>'),
  ],
  ["an attribute named only :", xhtml('<p :="v">target words</p>')],
  [
    "a qualified name with two colons",
    xhtml("<p xmlns:a='urn:a' a:b:c='1'>target words</p>"),
  ],
  ["the xml prefix bound elsewhere", xhtml("<p xmlns:xml='urn:x'>target words</p>")],
  ["the xmlns prefix declared", xhtml("<p xmlns:xmlns='urn:x'>target words</p>")],
  // The Char production.
  ["a C0 control character in text", xhtml("<p>a \u0001 target words</p>")],
  ["a vertical tab in text", xhtml("<p>a \u000B target words</p>")],
  ["a form feed in text", xhtml("<p>a \u000C target words</p>")],
  ["a control character in an attribute", xhtml('<p class="a\u0002">target words</p>')],
  ["the character reference &#1;", xhtml("<p>a &#1; target words</p>")],
  ["the character reference &#xFFFE;", xhtml("<p>a &#xFFFE; target words</p>")],
  ["U+FFFE in text", xhtml("<p>a \uFFFE target words</p>")],
  ["U+FFFF in text", xhtml("<p>a \uFFFF target words</p>")],
  // Names and whitespace.
  ["an element name that starts with a digit", xhtml("<p>a <1x>b</1x> target words</p>")],
  ["an element name that starts with a dot", xhtml("<p>a <.x>b</.x> target words</p>")],
  ["a no-break space inside a tag", xhtml('<p\u00A0class="k">target words</p>')],
  // Comments and processing instructions.
  ["-- inside a comment", xhtml("<p>a <!-- x -- y --> target words</p>")],
  ["a comment ending --->", xhtml("<p>a <!-- x ---> target words</p>")],
  ["whitespace before <?xml", "\n" + xhtml("<p>target words</p>")],
  ["a space before <?xml", " " + xhtml("<p>target words</p>")],
  ["a comment before <?xml", "<!-- c -->" + xhtml("<p>target words</p>")],
  [
    "<?xml ...?> in the middle of the document",
    xhtml('<p>a <?xml version="1.0"?> target words</p>'),
  ],
  ["a processing instruction named XML", xhtml("<p>a <?XML x?> target words</p>")],
  [
    "an XML declaration without a version",
    xhtml("<p>target words</p>", { pre: '<?xml encoding="utf-8"?>\n' }),
  ],
  // DOCTYPE placement and syntax.
  ["a DOCTYPE after the root element", xhtml("<p>target words</p>") + "<!DOCTYPE html>"],
  [
    "two DOCTYPEs",
    "<!DOCTYPE html>\n<!DOCTYPE html>\n" + xhtml("<p>target words</p>", { pre: "" }),
  ],
  [
    "a PUBLIC DOCTYPE without a system literal",
    xhtml("<p>target words</p>", {
      doctype: '<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.1//EN">\n',
    }),
  ],
  [
    "a lower-case public keyword",
    xhtml("<p>target words</p>", { doctype: '<!DOCTYPE html public "a" "x">\n' }),
  ],
  [
    "a tab in a public identifier",
    xhtml("<p>target words</p>", { doctype: '<!DOCTYPE html PUBLIC "a\tb" "x">\n' }),
  ],
  [
    "junk after the DOCTYPE name",
    xhtml("<p>target words</p>", { doctype: "<!DOCTYPE html junk>\n" }),
  ],
  ["a DOCTYPE without a name", xhtml("<p>target words</p>", { doctype: "<!DOCTYPE>\n" })],
  // Chromium resolves HTML entities only for its exact public identifiers.
  [
    "&nbsp; with the XHTML+RDFa 1.0 DTD",
    xhtml("<p>a&nbsp;target words</p>", {
      doctype: doctype("-//W3C//DTD XHTML+RDFa 1.0//EN"),
    }),
  ],
  [
    "&nbsp; with the XHTML Basic 1.1 DTD",
    xhtml("<p>a&nbsp;target words</p>", {
      doctype: doctype("-//W3C//DTD XHTML Basic 1.1//EN"),
    }),
  ],
  [
    "&nbsp; with a lower-case //en public identifier",
    xhtml("<p>a&nbsp;target words</p>", {
      doctype: doctype("-//W3C//DTD XHTML 1.1//en"),
    }),
  ],
  [
    "&nbsp; with a SYSTEM-only XHTML DOCTYPE",
    xhtml("<p>a&nbsp;target words</p>", {
      doctype: '<!DOCTYPE html SYSTEM "http://www.w3.org/TR/xhtml11/DTD/xhtml11.dtd">\n',
    }),
  ],
  ["&toString;, a name on Object.prototype", xhtml("<p>a&toString;target words</p>")],
  [
    "&__proto__; with an XHTML DTD",
    xhtml("<p>a&__proto__;target words</p>", { doctype: XHTML_11 }),
  ],
  [
    "an unknown entity with an XHTML DTD",
    xhtml("<p>a&bogusname;target words</p>", { doctype: XHTML_11 }),
  ],
];

export const accepted: Array<[string, string]> = [
  [
    "namespaced XHTML with epub:type, SVG and MathML",
    xhtml(
      '<section epub:type="chapter"><p xml:lang="en">see <svg:svg xmlns:svg="http://www.w3.org/2000/svg"><svg:title>t</svg:title></svg:svg> target words</p>' +
        '<math xmlns="http://www.w3.org/1998/Math/MathML"><mi>x</mi></math></section>',
      { rootAttrs: ' xmlns:epub="http://www.idpf.org/2007/ops"' },
    ),
  ],
  [
    "comments, processing instructions and CDATA",
    xhtml("<p>a<!-- c --><?pi data?> <![CDATA[x]]> target words</p>") + "<!-- after -->",
  ],
  [
    "an xml-stylesheet instruction before the root",
    xhtml("<p>target words</p>", {
      pre: '<?xml version="1.0"?>\n<?xml-stylesheet href="a.css" type="text/css"?>\n',
    }),
  ],
  ["no XML declaration", xhtml("<p>target words</p>", { pre: "" })],
  ["the HTML5 DOCTYPE", xhtml("<p>target words</p>", { doctype: "<!DOCTYPE html>\n" })],
  [
    "a SYSTEM DOCTYPE",
    xhtml("<p>target words</p>", {
      doctype: '<!DOCTYPE html SYSTEM "about:legacy-compat">\n',
    }),
  ],
  [
    "a DOCTYPE over several lines, in single quotes",
    xhtml("<p>a&nbsp;target words</p>", {
      doctype:
        "<!DOCTYPE html PUBLIC\n  '-//W3C//DTD XHTML 1.1//EN'\n  'http://www.w3.org/TR/xhtml11/DTD/xhtml11.dtd'>\n",
    }),
  ],
  [
    "C1 controls, U+FDD0 and astral characters",
    xhtml("<p>\u0085 \uFDD0 \u{1F600} target words</p>"),
  ],
  ["a non-ASCII element name", xhtml("<p>a <é>b</é> target words</p>")],
  [
    "1,000 nested elements (html, body and 998 divs)",
    xhtml("<div>".repeat(998) + "target words" + "</div>".repeat(998)),
  ],
];

/** The review's realistic chapters that the reader parses as HTML, so the CFI lands elsewhere. */
export const htmlFallback = [
  xhtml('<p>Intro <o:p></o:p>text</p><p><a id="pg12"/>target words here.</p>'),
  "\n" + xhtml('<p><a id="p1"/>Alpha beta.</p><p>target words.</p>'),
  xhtml('<p>a \u000C b</p><div class="x"/><p>target words.</p>'),
  xhtml("<p>a \u0001 b</p><p>x <![CDATA[raw]]> target words</p>"),
];

/**
 * Markup Chromium accepts that the MCP refuses on purpose: an internal DTD
 * subset (declared entities would need a DTD parser) and nesting deeper
 * than MAX_ELEMENT_DEPTH (Chromium's own limit is 5,000).
 */
export const unsupported: Array<[string, string]> = [
  [
    "an empty internal subset",
    xhtml("<p>target words</p>", { doctype: "<!DOCTYPE html []>\n" }),
  ],
  [
    "an internal subset declaring an entity",
    xhtml("<p>a &foo; target words</p>", {
      doctype: '<!DOCTYPE html [<!ENTITY foo "bar">]>\n',
    }),
  ],
  [
    "1,001 nested elements (html, body, 998 divs and a p)",
    xhtml("<div>".repeat(998) + "<p>target words</p>" + "</div>".repeat(998)),
  ],
];
