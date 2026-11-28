import { parse, type HTMLElement, type Node } from "node-html-parser";

const NODE_TYPE_ELEMENT = 1;
const NODE_TYPE_TEXT = 3;

/** Tags whose text content should be dropped entirely. */
export const SKIP_TAGS = new Set([
  "SCRIPT",
  "STYLE",
  "HEAD",
  "TITLE",
  "LINK",
  "META",
  "SVG",
]);

/** Block-level tags that force a paragraph break around their content. */
export const BLOCK_TAGS = new Set([
  "P",
  "DIV",
  "SECTION",
  "ARTICLE",
  "HEADER",
  "FOOTER",
  "ASIDE",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "LI",
  "UL",
  "OL",
  "BLOCKQUOTE",
  "PRE",
  "FIGURE",
  "FIGCAPTION",
  "TABLE",
  "TR",
  "HR",
]);

const escapeText = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Markup declarations (`<!DOCTYPE …>`, `<!ELEMENT …>`, …) that are never content. */
const DECLARATION = /^<!(?:DOCTYPE|ELEMENT|ATTLIST|ENTITY|NOTATION)\b/i;
/** A processing instruction starts with a name: `<?xml …?>`, `<?xml-stylesheet …?>`. */
const PI_START = /^<\?[A-Za-z_:]/;

/** End index (exclusive) of the declaration starting at `from`: quoted strings and an internal `[…]` subset may contain `>`. */
function declarationEnd(html: string, from: number): number {
  let i = from;
  while (i < html.length) {
    const ch = html[i];
    if (ch === ">") return i + 1;
    if (ch !== "[" && ch !== '"' && ch !== "'") {
      i++;
      continue;
    }
    const close = html.indexOf(ch === "[" ? "]" : ch, i + 1);
    if (close < 0) return html.length;
    i = close + 1;
  }
  return html.length;
}

/**
 * Remove markup that is not content but that node-html-parser keeps as text
 * nodes: comments, processing instructions (`<?xml …?>`), and the DOCTYPE and
 * other markup declarations. A CDATA section keeps its content (escaped).
 * One left-to-right scan with `indexOf`, so the cost is linear in the input
 * (no backtracking on hostile EPUBs); an unterminated construct runs to the
 * end of the input. A bare `<!` or `<?` in malformed text that does not start
 * one of these constructs is left alone.
 */
function stripNonContentMarkup(html: string): string {
  let out = "";
  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf("<", i);
    if (lt < 0) {
      out += html.slice(i);
      break;
    }
    out += html.slice(i, lt);
    const head = html.slice(lt, lt + 10);
    let end = -1;
    if (head.startsWith("<!--")) {
      const close = html.indexOf("-->", lt + 4);
      end = close < 0 ? html.length : close + 3;
    } else if (head.startsWith("<![CDATA[")) {
      const close = html.indexOf("]]>", lt + 9);
      out += escapeText(html.slice(lt + 9, close < 0 ? html.length : close));
      end = close < 0 ? html.length : close + 3;
    } else if (PI_START.test(head)) {
      const close = html.indexOf("?>", lt + 2);
      end = close < 0 ? html.length : close + 2;
    } else if (DECLARATION.test(html.slice(lt, lt + 12))) {
      end = declarationEnd(html, lt + 2);
    }
    if (end < 0) {
      out += "<";
      i = lt + 1;
    } else {
      i = end;
    }
  }
  return out;
}

type Token =
  { kind: "text"; value: string } | { kind: "break" } | { kind: "anchor"; id: string };

function tokenize(node: Node, out: Token[]): void {
  for (const child of node.childNodes) {
    if (child.nodeType === NODE_TYPE_TEXT) {
      const value = (child as unknown as { text: string }).text;
      if (value) out.push({ kind: "text", value });
      continue;
    }
    if (child.nodeType !== NODE_TYPE_ELEMENT) continue;

    const el = child as HTMLElement;
    const tag = el.tagName?.toUpperCase() ?? "";
    if (SKIP_TAGS.has(tag)) continue;

    const id = el.getAttribute("id");
    if (id) out.push({ kind: "anchor", id });

    if (tag === "BR") {
      out.push({ kind: "break" });
      continue;
    }

    const isBlock = BLOCK_TAGS.has(tag);
    if (isBlock) out.push({ kind: "break" });
    tokenize(el, out);
    if (isBlock) out.push({ kind: "break" });
  }
}

function renderTokens(tokens: Token[]): string {
  const parts: string[] = [];
  for (const t of tokens) {
    if (t.kind === "text") {
      // Collapse internal whitespace runs to single spaces.
      parts.push(t.value.replace(/\s+/g, " "));
    } else if (t.kind === "break") {
      parts.push("\n\n");
    }
  }
  return parts
    .join("")
    .replace(/[ \t]*\n[ \t]*/g, "\n") // trim spaces around newlines
    .replace(/\n{3,}/g, "\n\n") // collapse blank-line runs
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

/**
 * Convert an XHTML document (or an anchor-delimited slice of one) to plain
 * text, preserving paragraph breaks. Declarations, the DOCTYPE, processing
 * instructions and comments never appear in the text.
 *
 * @param html        The raw XHTML string.
 * @param startAnchor Element id where extraction begins; null = document start.
 * @param endAnchor   Element id where extraction ends (exclusive); null = end.
 */
export function htmlToText(
  html: string,
  startAnchor: string | null = null,
  endAnchor: string | null = null,
): string {
  const root = parse(stripNonContentMarkup(html), { comment: false });
  const tokens: Token[] = [];
  tokenize(root, tokens);

  let startIdx = 0;
  if (startAnchor) {
    const i = tokens.findIndex((t) => t.kind === "anchor" && t.id === startAnchor);
    if (i >= 0) startIdx = i;
  }

  let endIdx = tokens.length;
  if (endAnchor) {
    const i = tokens.findIndex(
      (t, idx) => idx > startIdx && t.kind === "anchor" && t.id === endAnchor,
    );
    if (i >= 0) endIdx = i;
  }

  return renderTokens(tokens.slice(startIdx, endIdx));
}
