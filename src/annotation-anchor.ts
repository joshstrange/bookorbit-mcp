import { BLOCK_TAGS, SKIP_TAGS } from "./html-to-text.js";
import { parseXml, XmlError, type XmlNode } from "./xml-dom.js";

/**
 * Place a quoted passage in an EPUB chapter as the range CFI BookOrbit's web
 * reader would store for the same selection.
 *
 * The reader (BookOrbit v3.10.0, `client/public/assets/foliate/view.js`
 * `getCFI`) joins the spine item's CFI from the package document
 * (`epub.js` `CFI.fromElements($$itemref)`) with `CFI.fromRange(range)` over
 * the chapter's XML DOM, both from the vendored foliate-js `epubcfi.js`. The
 * functions below port that file's child indexing (`indexChildNodes`),
 * `nodeToParts`, `buildRange`, `fromElements`, `parse` and `partsToNode`
 * exactly; BookOrbit's server mirrors the same file in
 * `server/src/modules/position-converter/cfi.utils.ts`.
 */

export class AnchorError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AnchorError";
  }
}

export interface QuoteAnchor {
  /** The full range CFI, e.g. `epubcfi(/6/4!/4/2,/1:0,/1:9)`. */
  cfi: string;
  /**
   * The passage as the reader's own selection of this range would store it
   * (`range.toString()`), whitespace collapsed to single spaces.
   */
  text: string;
  /** Which match was used (1-based) and how many the section has. */
  occurrence: number;
  occurrences: number;
}

export interface AnchorOptions {
  quote: string;
  /** The spine item's CFI from `spineItemCfi`. */
  spineCfi: string;
  /** The MCP section's anchor range in this file (`null`: file start or end). */
  startAnchor: string | null;
  endAnchor: string | null;
  occurrence?: number;
}

// --- epubcfi.js port -------------------------------------------------------

interface Part {
  index: number;
  id?: string;
  offset?: number | null;
}
type Indexed = XmlNode | XmlNode[] | null | "before" | "after" | "first" | "last";

const isText = (node: unknown): node is XmlNode =>
  typeof node === "object" &&
  node !== null &&
  !Array.isArray(node) &&
  ((node as XmlNode).type === "text" || (node as XmlNode).type === "cdata");
const isElement = (node: unknown): node is XmlNode =>
  typeof node === "object" &&
  node !== null &&
  !Array.isArray(node) &&
  (node as XmlNode).type === "element";

const escapeCfi = (value: string) => value.replace(/[\^[\](),;=]/g, "^$&");
const CFI_PATTERN = /^epubcfi\((.*)\)$/;
const wrap = (value: string) => (CFI_PATTERN.test(value) ? value : `epubcfi(${value})`);
const unwrap = (value: string) => CFI_PATTERN.exec(value)?.[1] ?? value;

/** Child nodes as `[element, text, element, …]` with virtual before/first/last/after. */
function indexChildNodes(node: XmlNode): Indexed[] {
  const nodes = node.children.reduce<Indexed[]>((arr, child) => {
    const last = arr[arr.length - 1];
    if (!last) arr.push(child);
    else if (isText(child)) {
      if (Array.isArray(last)) last.push(child);
      else if (isText(last)) arr[arr.length - 1] = [last, child];
      else arr.push(child);
    } else if (isElement(last)) arr.push(null, child);
    else arr.push(child);
    return arr;
  }, []);
  if (isElement(nodes[0])) nodes.unshift("first");
  if (isElement(nodes[nodes.length - 1])) nodes.push("last");
  nodes.unshift("before");
  nodes.push("after");
  return nodes;
}

function nodeToParts(node: XmlNode, offset: number | null, docElement: XmlNode): Part[] {
  const parent = node.parent;
  if (!parent) throw new AnchorError("cannot build a CFI for a node without a parent");
  const indexed = indexChildNodes(parent);
  const index = indexed.findIndex((x) =>
    Array.isArray(x) ? x.some((n) => n === node) : x === node,
  );
  const chunk = indexed[index];
  if (Array.isArray(chunk) && offset !== null) {
    let sum = 0;
    for (const x of chunk) {
      if (x === node) {
        sum += offset;
        break;
      }
      sum += x.data?.length ?? 0;
    }
    offset = sum;
  }
  const id = isElement(node) ? node.attribs?.id || undefined : undefined;
  const part: Part = { id, index, offset };
  return (
    parent !== docElement ? nodeToParts(parent, null, docElement).concat(part) : [part]
  ).filter((x) => x.index !== -1);
}

function partToString({ index, id, offset }: Part): string {
  return (
    `/${index}` +
    (id ? `[${escapeCfi(id)}]` : "") +
    (offset != null && index % 2 ? `:${offset}` : "")
  );
}
const partsToString = (parts: Part[]) => parts.map(partToString).join("");

/** `buildRange` for two local paths in one document. */
function buildRange(from: Part[], to: Part[]): string {
  const parent: Part[] = [];
  const start: Part[] = [];
  const end: Part[] = [];
  let pushToParent = true;
  for (let i = 0; i < Math.max(from.length, to.length); i++) {
    const a = from[i];
    const b = to[i];
    pushToParent &&= a?.index === b?.index && !a?.offset && !b?.offset;
    if (pushToParent) parent.push(a);
    else {
      if (a) start.push(a);
      if (b) end.push(b);
    }
  }
  return wrap(`${partsToString(parent)},${partsToString(start)},${partsToString(end)}`);
}

const joinIndirection = (...cfis: string[]) => wrap(cfis.map(unwrap).join("!"));

type Token = [string, string | number];

function tokenize(str: string): Token[] {
  const tokens: Token[] = [];
  let state: string | null = null;
  let escape = false;
  let value = "";
  const push = (token: Token) => {
    tokens.push(token);
    state = null;
    value = "";
  };
  const cat = (ch: string) => {
    value += ch;
    escape = false;
  };
  for (const ch of Array.from(str.trim()).concat("")) {
    if (ch === "^" && !escape) {
      escape = true;
      continue;
    }
    if (state === "!") push(["!", ""]);
    else if (state === ",") push([",", ""]);
    else if (state === "/" || state === ":") {
      if (/\d/.test(ch)) {
        cat(ch);
        continue;
      }
      push([state, parseInt(value, 10)]);
    } else if (state === "[") {
      if (ch === "]" && !escape) push(["[", value]);
      else cat(ch);
      continue;
    }
    if (ch === "/" || ch === ":" || ch === "[" || ch === "!" || ch === ",") state = ch;
  }
  return tokens;
}

function parseParts(tokens: Token[]): Part[] {
  const parts: Part[] = [];
  let state: string | null = null;
  for (const [type, val] of tokens) {
    if (type === "/") parts.push({ index: val as number });
    else {
      const last = parts[parts.length - 1];
      if (type === ":") last.offset = val as number;
      else if (type === "[" && state === "/" && val) last.id = val as string;
    }
    state = type;
  }
  return parts;
}

function splitAt(tokens: Token[], type: string): Token[][] {
  const groups: Token[][] = [[]];
  for (const token of tokens)
    if (token[0] === type) groups.push([]);
    else groups[groups.length - 1].push(token);
  return groups;
}

/** The document-local start and end paths of a range CFI (after the spine step). */
function parseRange(cfi: string): { spine: Part[]; start: Part[]; end: Part[] } {
  const [parent, start, end] = splitAt(tokenize(unwrap(cfi)), ",").map((group) =>
    splitAt(group, "!").map(parseParts),
  );
  if (!parent || !start || !end || parent.length !== 2)
    throw new AnchorError(`not a range CFI with one spine step: ${cfi}`);
  return {
    spine: parent[0],
    start: parent[1].concat(start[0]),
    end: parent[1].concat(end[0]),
  };
}

/** `partsToNode`: the text node and offset a path names (id shortcut included). */
function partsToNode(
  docElement: XmlNode,
  parts: Part[],
): { node: XmlNode; offset: number } | null {
  const { id } = parts[parts.length - 1];
  if (id) {
    const el = findById(docElement, id);
    if (el) return { node: el, offset: 0 };
  }
  let node: Indexed | undefined = docElement;
  for (const { index } of parts) {
    node = isElement(node) ? indexChildNodes(node)[index] : undefined;
    if (typeof node === "string" || node == null) return null;
  }
  const offset = parts[parts.length - 1].offset ?? 0;
  if (!Array.isArray(node)) return isText(node) ? { node, offset } : null;
  let sum = 0;
  for (const n of node) {
    const length = n.data?.length ?? 0;
    if (sum + length >= offset) return { node: n, offset: offset - sum };
    sum += length;
  }
  return null;
}

function findById(node: XmlNode, id: string): XmlNode | null {
  if (isElement(node) && node.attribs?.id === id) return node;
  for (const child of node.children) {
    const found = findById(child, id);
    if (found) return found;
  }
  return null;
}

// --- package document --------------------------------------------------------

const OPF_NS = "http://www.idpf.org/2007/opf";

/**
 * The CFI of the spine's `ordinal`-th itemref with `idref`, as `epub.js`
 * computes `resources.cfis` with `CFI.fromElements($$itemref)`: the spine's
 * own step (with its id) under `<package>`, then the itemref's (with its id).
 */
export function spineItemCfi(opfXml: string, idref: string, ordinal = 0): string {
  let doc;
  try {
    doc = parseXml(opfXml);
  } catch (error) {
    if (error instanceof XmlError)
      throw new AnchorError(
        `the package document is not well-formed XML: ${error.message}`,
      );
    throw error;
  }
  const pkg = doc.documentElement;
  // epub.js matches by namespace only when <package> itself is in the OPF namespace.
  const useNs = pkg.namespaceURI === OPF_NS;
  const named = (el: XmlNode, name: string) =>
    el.type === "element" &&
    el.localName === name &&
    (!useNs || el.namespaceURI === OPF_NS);
  const spine = pkg.children.find((el) => named(el, "spine"));
  if (!spine) throw new AnchorError("the package document has no <spine>");
  const itemrefs = spine.children.filter((el) => named(el, "itemref"));
  const target = itemrefs.filter((el) => el.attribs?.idref === idref)[ordinal];
  if (!target) throw new AnchorError(`the package spine has no itemref for "${idref}"`);
  const parts = nodeToParts(spine, null, pkg);
  const index = indexChildNodes(spine).findIndex((node) => node === target);
  const id = target.attribs?.id || undefined;
  return wrap(partsToString(parts.concat({ id, index })));
}

// --- the text stream ----------------------------------------------------------

/** Characters folded for matching only; the stored text keeps the book's own. */
const FOLD: Record<string, string> = {
  "‘": "'",
  "’": "'",
  "‚": "'",
  "‛": "'",
  "′": "'",
  "“": '"',
  "”": '"',
  "„": '"',
  "‟": '"',
  "″": '"',
};
/** Invisible characters dropped from both sides when matching. */
const IGNORED = new Set(["­", "​", "‌", "‍", "⁠"]);

/**
 * The section's text as matched, with whitespace collapsed: `haystack[i]` is
 * folded, or " " for a collapsed run, and comes from `nodes[node[i]]` at
 * UTF-16 offset `offset[i]` (node -1 for a collapsed run). Two typed arrays
 * instead of an object per character keep a large chapter's footprint small.
 */
interface SectionStream {
  haystack: string;
  nodes: XmlNode[];
  node: Int32Array;
  offset: Int32Array;
}

type StreamToken =
  { kind: "text"; node: XmlNode } | { kind: "break" } | { kind: "anchor"; id: string };

/** The same token walk as `htmlToText`, keeping each text node. */
function streamTokens(node: XmlNode, out: StreamToken[]): void {
  for (const child of node.children) {
    if (child.type !== "element") {
      if (child.data) out.push({ kind: "text", node: child });
      continue;
    }
    const tag = child.name!.toUpperCase();
    if (SKIP_TAGS.has(tag)) continue;
    const id = child.attribs?.id;
    if (id) out.push({ kind: "anchor", id });
    if (tag === "BR") {
      out.push({ kind: "break" });
      continue;
    }
    const block = BLOCK_TAGS.has(tag);
    if (block) out.push({ kind: "break" });
    streamTokens(child, out);
    if (block) out.push({ kind: "break" });
  }
}

/** JavaScript's `\s`, one UTF-16 code unit at a time, without a regex per character. */
function isSpace(code: number): boolean {
  return (
    (code >= 0x09 && code <= 0x0d) ||
    code === 0x20 ||
    code === 0xa0 ||
    code === 0x1680 ||
    (code >= 0x2000 && code <= 0x200a) ||
    code === 0x2028 ||
    code === 0x2029 ||
    code === 0x202f ||
    code === 0x205f ||
    code === 0x3000 ||
    code === 0xfeff
  );
}

/** The section's characters with whitespace collapsed, each mapped to its text node. */
function sectionStream(
  docElement: XmlNode,
  startAnchor: string | null,
  endAnchor: string | null,
): SectionStream {
  const tokens: StreamToken[] = [];
  streamTokens(docElement, tokens);
  let from = 0;
  if (startAnchor) {
    const i = tokens.findIndex((t) => t.kind === "anchor" && t.id === startAnchor);
    if (i >= 0) from = i;
  }
  let to = tokens.length;
  if (endAnchor) {
    const i = tokens.findIndex(
      (t, at) => at > from && t.kind === "anchor" && t.id === endAnchor,
    );
    if (i >= 0) to = i;
  }
  const section = tokens.slice(from, to);
  let capacity = 0;
  for (const token of section)
    if (token.kind === "text") capacity += token.node.data!.length;
  // Each character, plus at most one collapsed space before it.
  const node = new Int32Array(capacity * 2);
  const offset = new Int32Array(capacity * 2);
  const nodes: XmlNode[] = [];
  const chunks: string[] = [];
  let length = 0;
  let space = false;
  for (const token of section) {
    if (token.kind === "break") space = true;
    if (token.kind !== "text") continue;
    const data = token.node.data!;
    const index = nodes.push(token.node) - 1;
    let chunk = "";
    for (let at = 0; at < data.length; at++) {
      const code = data.charCodeAt(at);
      if (isSpace(code)) {
        space = true;
        continue;
      }
      const ch = data[at];
      if (IGNORED.has(ch)) continue;
      if (space && length) {
        chunk += " ";
        node[length] = -1;
        length++;
      }
      space = false;
      chunk += FOLD[ch] ?? ch;
      node[length] = index;
      offset[length] = at;
      length++;
    }
    chunks.push(chunk);
  }
  return {
    haystack: chunks.join(""),
    nodes,
    node: node.subarray(0, length),
    offset: offset.subarray(0, length),
  };
}

/** More matches than this and the quote is refused as too common. */
export const MAX_QUOTE_MATCHES = 1000;

/**
 * Start positions of `needle` in `haystack`, overlapping ones included, or
 * null past MAX_QUOTE_MATCHES. Stopping there bounds the search: each match
 * costs at most the needle's length to confirm.
 */
export function findMatches(haystack: string, needle: string): number[] | null {
  const matches: number[] = [];
  for (
    let at = haystack.indexOf(needle);
    at !== -1;
    at = haystack.indexOf(needle, at + 1)
  ) {
    if (matches.length === MAX_QUOTE_MATCHES) return null;
    matches.push(at);
  }
  return matches;
}

/** The quote as it is matched: folded, invisible characters dropped, whitespace collapsed. */
export function normalizeQuote(quote: string): string {
  return Array.from(quote.replace(/\s+/g, " ").trim())
    .filter((ch) => !IGNORED.has(ch))
    .map((ch) => FOLD[ch] ?? ch)
    .join("")
    .replace(/ {2,}/g, " ")
    .trim();
}

function parseChapter(xhtml: string) {
  let doc;
  try {
    doc = parseXml(xhtml);
  } catch (error) {
    if (error instanceof XmlError)
      throw new AnchorError(
        error.unsupported
          ? `this chapter has ${error.message}, so the MCP cannot compute a position the reader would place reliably`
          : `this chapter is not well-formed XHTML (${error.message}), so BookOrbit's reader parses it as HTML and the MCP cannot compute a position it would place reliably`,
      );
    throw error;
  }
  // foliate-js re-parses as HTML when the root element has no namespace.
  if (!doc.documentElement.namespaceURI)
    throw new AnchorError(
      "this chapter's root element has no XML namespace, so BookOrbit's reader parses it as HTML and the MCP cannot compute a position it would place reliably",
    );
  return doc;
}

/** Find `quote` in one MCP section of a chapter file and build its range CFI. */
export function anchorQuote(xhtml: string, options: AnchorOptions): QuoteAnchor {
  const needle = normalizeQuote(options.quote);
  if (!needle) throw new AnchorError("the quote is empty");
  const doc = parseChapter(xhtml);
  const stream = sectionStream(
    doc.documentElement,
    options.startAnchor,
    options.endAnchor,
  );
  const matches = findMatches(stream.haystack, needle);
  if (matches === null)
    throw new AnchorError(
      `the quote appears more than ${MAX_QUOTE_MATCHES} times in this chapter; use a longer quote`,
    );
  if (matches.length === 0)
    throw new AnchorError(
      "the quote was not found in this chapter. Copy the passage exactly as get_chapter or get_book_text returned it (whitespace, curly quotes and soft hyphens may differ), and check the chapter index",
    );
  const occurrence = options.occurrence;
  if (occurrence !== undefined && !(Number.isInteger(occurrence) && occurrence >= 1))
    throw new AnchorError("occurrence must be a whole number from 1");
  if (occurrence === undefined && matches.length > 1)
    throw new AnchorError(
      `the quote appears ${matches.length} times in this chapter; pass occurrence (1-${matches.length}) or a longer quote`,
    );
  if (occurrence !== undefined && occurrence > matches.length)
    throw new AnchorError(
      `occurrence ${occurrence} is out of range: the quote appears ${matches.length} time${matches.length === 1 ? "" : "s"} in this chapter`,
    );
  const n = occurrence ?? 1;
  const at = matches[n - 1];
  // A match never starts or ends on a collapsed space: the needle is trimmed.
  const point = (i: number, end: boolean) => ({
    node: stream.nodes[stream.node[i]],
    offset: stream.offset[i] + (end ? 1 : 0),
  });
  const first = point(at, false);
  const last = point(at + needle.length - 1, true);
  const docElement = doc.documentElement;
  const local = buildRange(
    nodeToParts(first.node, first.offset, docElement),
    nodeToParts(last.node, last.offset, docElement),
  );
  const cfi = joinIndirection(options.spineCfi, local);
  const text = rangeText(docElement, first, last);
  // Resolve the CFI string back the way the reader does: it must cover
  // exactly the range the quote was matched at.
  if (text === null || resolveInDocument(docElement, cfi) !== text)
    throw new AnchorError("the computed CFI does not resolve back to the quote");
  return { cfi, text, occurrence: n, occurrences: matches.length };
}

/**
 * The text between two points as the reader's `range.toString()` returns it
 * (every text node in between, in document order), whitespace collapsed:
 * what BookOrbit stores as `text` for a selection made in its reader.
 */
function rangeText(
  docElement: XmlNode,
  from: { node: XmlNode; offset: number },
  to: { node: XmlNode; offset: number },
): string | null {
  const textNodes: XmlNode[] = [];
  const walk = (node: XmlNode) => {
    for (const child of node.children)
      if (child.type === "element") walk(child);
      else textNodes.push(child);
  };
  walk(docElement);
  const i = textNodes.indexOf(from.node);
  const j = textNodes.indexOf(to.node);
  if (i === -1 || j === -1 || j < i) return null;
  let raw = "";
  for (let k = i; k <= j; k++) {
    const data = textNodes[k].data ?? "";
    raw += data.slice(k === i ? from.offset : 0, k === j ? to.offset : data.length);
  }
  return raw.replace(/\s+/g, " ").trim();
}

/**
 * The text a range CFI covers in this chapter, resolved with `partsToNode`
 * as the reader resolves it (see `rangeText`); null when it does not resolve
 * to text.
 */
export function resolveCfiText(xhtml: string, cfi: string): string | null {
  return resolveInDocument(parseChapter(xhtml).documentElement, cfi);
}

function resolveInDocument(docElement: XmlNode, cfi: string): string | null {
  const { start, end } = parseRange(cfi);
  const from = partsToNode(docElement, start);
  const to = partsToNode(docElement, end);
  if (!from || !to) return null;
  return rangeText(docElement, from, to);
}
