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

/**
 * Remove markup that is not content but that node-html-parser keeps as text
 * nodes: comments, processing instructions (`<?xml …?>`), and the DOCTYPE and
 * other markup declarations. A CDATA section keeps its content (escaped).
 *
 * One left-to-right scan, linear in the input even on hostile EPUBs:
 * - searches that found nothing are remembered (a later search from further
 *   on cannot succeed either), and successful searches never overlap;
 * - character-by-character work inside declarations has a total budget; once
 *   it is spent, a declaration simply ends at the next `>`.
 * An unterminated comment runs to the end of the input, as in browsers. An
 * unterminated declaration (an unmatched quote, an unclosed `[…]` subset) or
 * processing instruction ends at the next `>`, so it cannot swallow the file.
 * A bare `<!` or `<?` in malformed text that starts none of these is kept.
 */
function stripNonContentMarkup(html: string): string {
  const n = html.length;
  const noMatchFrom = new Map<string, number>();
  /** `indexOf`, remembering that nothing matches at or after a failed start. */
  const find = (needle: string, from: number): number => {
    const failed = noMatchFrom.get(needle);
    if (failed !== undefined && from >= failed) return -1;
    const at = html.indexOf(needle, from);
    if (at < 0) noMatchFrom.set(needle, Math.min(failed ?? Infinity, from));
    return at;
  };
  /** End (exclusive) of a construct at `lt` that never closed properly. */
  const atNextGt = (lt: number): number => {
    const gt = find(">", lt + 2);
    return gt < 0 ? n : gt + 1;
  };
  let budget = 2 * n + 65_536;
  /** End (exclusive) of the declaration at `lt`; quotes and an internal `[…]` subset (with its own quotes and comments) may contain `>`. */
  const declarationEnd = (lt: number): number => {
    let i = lt + 2;
    let inSubset = false;
    while (i < n) {
      if (--budget < 0) return atNextGt(lt);
      const ch = html[i];
      if (!inSubset && ch === ">") return i + 1;
      if (ch === "[" && !inSubset) {
        inSubset = true;
        i++;
      } else if (ch === "]" && inSubset) {
        inSubset = false;
        i++;
      } else if (ch === '"' || ch === "'") {
        const close = find(ch, i + 1);
        if (close < 0) return atNextGt(lt);
        budget -= close - i;
        i = close + 1;
      } else if (inSubset && html.startsWith("<!--", i)) {
        const close = find("-->", i + 4);
        if (close < 0) return atNextGt(lt);
        budget -= close - i;
        i = close + 3;
      } else {
        i++;
      }
    }
    return atNextGt(lt);
  };

  let out = "";
  let i = 0;
  while (i < n) {
    const lt = html.indexOf("<", i);
    if (lt < 0) {
      out += html.slice(i);
      break;
    }
    out += html.slice(i, lt);
    const head = html.slice(lt, lt + 12);
    let end = -1;
    if (head.startsWith("<!--")) {
      const close = find("-->", lt + 4);
      end = close < 0 ? n : close + 3;
    } else if (head.startsWith("<![CDATA[")) {
      const close = find("]]>", lt + 9);
      out += escapeText(html.slice(lt + 9, close < 0 ? n : close));
      end = close < 0 ? n : close + 3;
    } else if (PI_START.test(head)) {
      const close = find("?>", lt + 2);
      end = close < 0 ? atNextGt(lt) : close + 2;
    } else if (DECLARATION.test(head)) {
      end = declarationEnd(lt);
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
