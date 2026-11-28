import { parse as parseHtml } from "node-html-parser";

/**
 * A small, strict XML parser producing the DOM a browser's XML parser builds
 * for an EPUB content or package document: every text node is kept
 * (whitespace included), line endings are normalized to LF, CDATA is a text
 * node, and comments, processing instructions and the DOCTYPE are dropped.
 * Text is decoded, so offsets are those of the DOM (UTF-16 code units).
 *
 * BookOrbit's web reader (foliate-js) parses XHTML with DOMParser and falls
 * back to HTML parsing when the document is not well-formed or has no
 * namespace. Anything that would take that fallback is an `XmlError` here,
 * because HTML parsing can build a different tree and so different CFIs.
 */

export interface XmlNode {
  type: "root" | "element" | "text" | "cdata";
  /** Element qualified name, as written (e.g. `p`, `svg:svg`). */
  name?: string;
  localName?: string;
  namespaceURI?: string | null;
  attribs?: Record<string, string>;
  /** Text and CDATA content, decoded. */
  data?: string;
  parent: XmlNode | null;
  /** Elements, text and CDATA only: what epubcfi.js indexes. */
  children: XmlNode[];
}

export interface XmlDocument {
  root: XmlNode;
  documentElement: XmlNode;
  /** The DOCTYPE's public identifier, when there is one. */
  publicId: string | null;
}

export class XmlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "XmlError";
  }
}

const XML_ENTITIES: Record<string, string> = {
  lt: "<",
  gt: ">",
  amp: "&",
  quot: '"',
  apos: "'",
};
const NAME = /[^\s/>=]+/y;
const SPACE = /\s*/y;
const REFERENCE = /&(?:#x([0-9a-fA-F]+)|#([0-9]+)|([A-Za-z][A-Za-z0-9]*));/y;

/**
 * Browsers resolve HTML named entities in XHTML only when the DOCTYPE names an
 * XHTML DTD (Chromium and Firefox load a built-in entity table for those
 * public identifiers). Without one, `&nbsp;` is a fatal XML error.
 */
function isXhtmlPublicId(publicId: string | null): boolean {
  return publicId !== null && /\bDTD XHTML\b/.test(publicId);
}

const namedEntityCache = new Map<string, string | null>();
/** One HTML named reference, decoded with node-html-parser's table, or null. */
function htmlNamedEntity(name: string): string | null {
  const cached = namedEntityCache.get(name);
  if (cached !== undefined) return cached;
  const reference = `&${name};`;
  const decoded = parseHtml(`<i>${reference}</i>`).text;
  // A real reference decodes to one or two code points; an unknown one stays
  // literal or decodes only a legacy prefix (`&notanentity;` → `¬anentity;`).
  const value = decoded !== reference && [...decoded].length <= 2 ? decoded : null;
  namedEntityCache.set(name, value);
  return value;
}

export function parseXml(source: string): XmlDocument {
  const src = source.replace(/\r\n?/g, "\n");
  const root: XmlNode = { type: "root", parent: null, children: [] };
  const stack: XmlNode[] = [root];
  /** Namespace bindings in scope, one map per open element. */
  const scopes: Array<Map<string, string>> = [
    new Map([["xml", "http://www.w3.org/XML/1998/namespace"]]),
  ];
  let publicId: string | null = null;
  let documentElement: XmlNode | undefined;
  let pos = 0;

  const fail = (what: string): never => {
    const line = src.slice(0, pos).split("\n").length;
    throw new XmlError(`${what} (line ${line})`);
  };
  const decode = (raw: string): string => {
    let out = "";
    let at = 0;
    for (;;) {
      const amp = raw.indexOf("&", at);
      if (amp === -1) return out + raw.slice(at);
      out += raw.slice(at, amp);
      REFERENCE.lastIndex = amp;
      const match = REFERENCE.exec(raw);
      if (!match) return fail("a bare & that is not a character or entity reference");
      const [whole, hex, dec, name] = match;
      if (hex !== undefined || dec !== undefined) {
        const code = parseInt(hex ?? dec, hex !== undefined ? 16 : 10);
        if (code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff) || code === 0)
          fail(`an invalid character reference ${whole}`);
        out += String.fromCodePoint(code);
      } else if (XML_ENTITIES[name] !== undefined) {
        out += XML_ENTITIES[name];
      } else {
        const value = isXhtmlPublicId(publicId) ? htmlNamedEntity(name) : null;
        if (value === null)
          fail(
            isXhtmlPublicId(publicId)
              ? `an unknown entity ${whole}`
              : `the named entity ${whole} without an XHTML DOCTYPE`,
          );
        out += value;
      }
      at = amp + whole.length;
    }
  };
  const append = (node: XmlNode) => {
    const parent = stack[stack.length - 1];
    if (parent === root && node.type !== "element") {
      // Only whitespace may sit outside the document element; it is not part of the DOM.
      if (/\S/.test(node.data ?? "")) fail("text outside the document element");
      return;
    }
    node.parent = parent;
    parent.children.push(node);
  };
  const skipTo = (terminator: string, what: string) => {
    const end = src.indexOf(terminator, pos);
    if (end === -1) fail(`an unterminated ${what}`);
    pos = end + terminator.length;
  };

  while (pos < src.length) {
    if (src[pos] !== "<") {
      const next = src.indexOf("<", pos);
      const end = next === -1 ? src.length : next;
      const raw = src.slice(pos, end);
      if (raw.includes("]]>")) fail("]]> in text");
      append({ type: "text", data: decode(raw), parent: null, children: [] });
      pos = end;
    } else if (src.startsWith("<!--", pos)) {
      skipTo("-->", "comment");
    } else if (src.startsWith("<![CDATA[", pos)) {
      const start = pos + 9;
      skipTo("]]>", "CDATA section");
      if (stack.length === 1) fail("a CDATA section outside the document element");
      append({
        type: "cdata",
        data: src.slice(start, pos - 3),
        parent: null,
        children: [],
      });
    } else if (src.startsWith("<?", pos)) {
      skipTo("?>", "processing instruction");
    } else if (src.startsWith("<!DOCTYPE", pos)) {
      const start = pos;
      let depth = 0;
      let quote: string | null = null;
      for (pos += 9; pos < src.length; pos++) {
        const ch = src[pos];
        if (quote) {
          if (ch === quote) quote = null;
        } else if (ch === '"' || ch === "'") quote = ch;
        else if (ch === "[") depth++;
        else if (ch === "]") depth--;
        else if (ch === ">" && depth <= 0) break;
      }
      if (pos >= src.length) fail("an unterminated DOCTYPE");
      pos++;
      const declared = /^<!DOCTYPE\s+[^\s[>]+\s+PUBLIC\s+(?:"([^"]*)"|'([^']*)')/.exec(
        src.slice(start, pos),
      );
      publicId = declared ? (declared[1] ?? declared[2]) : null;
    } else if (src.startsWith("</", pos)) {
      pos += 2;
      NAME.lastIndex = pos;
      const name = NAME.exec(src)?.[0];
      if (!name) fail("an end tag without a name");
      pos += name!.length;
      SPACE.lastIndex = pos;
      pos += SPACE.exec(src)![0].length;
      if (src[pos] !== ">") fail(`a malformed end tag </${name}`);
      pos++;
      const open = stack[stack.length - 1];
      if (stack.length === 1 || open.name !== name)
        fail(
          `the end tag </${name}> does not close ${open.name ? `<${open.name}>` : "an element"}`,
        );
      stack.pop();
      scopes.pop();
    } else {
      pos++;
      NAME.lastIndex = pos;
      const name = NAME.exec(src)?.[0];
      if (!name) fail("a < that does not start a tag");
      pos += name!.length;
      const attribs: Record<string, string> = {};
      let selfClosing = false;
      for (;;) {
        SPACE.lastIndex = pos;
        const space = SPACE.exec(src)![0].length;
        pos += space;
        if (src.startsWith("/>", pos)) {
          selfClosing = true;
          pos += 2;
          break;
        }
        if (src[pos] === ">") {
          pos++;
          break;
        }
        if (!space || pos >= src.length) fail(`a malformed start tag <${name}`);
        NAME.lastIndex = pos;
        const attr = NAME.exec(src)?.[0];
        if (!attr) fail(`a malformed attribute in <${name}>`);
        pos += attr!.length;
        SPACE.lastIndex = pos;
        pos += SPACE.exec(src)![0].length;
        if (src[pos] !== "=") fail(`the attribute ${attr} in <${name}> has no value`);
        pos++;
        SPACE.lastIndex = pos;
        pos += SPACE.exec(src)![0].length;
        const quote = src[pos];
        if (quote !== '"' && quote !== "'") fail(`an unquoted attribute ${attr}`);
        const end = src.indexOf(quote, pos + 1);
        if (end === -1) fail(`an unterminated attribute ${attr}`);
        const raw = src.slice(pos + 1, end);
        if (raw.includes("<")) fail(`a < in the attribute ${attr}`);
        if (attr! in attribs) fail(`a repeated attribute ${attr} in <${name}>`);
        // XML attribute-value normalization: literal whitespace becomes a space.
        attribs[attr!] = decode(raw.replace(/[\t\n]/g, " "));
        pos = end + 1;
      }
      const scope = new Map(scopes[scopes.length - 1]);
      for (const [attr, value] of Object.entries(attribs)) {
        if (attr === "xmlns") scope.set("", value);
        else if (attr.startsWith("xmlns:")) scope.set(attr.slice(6), value);
      }
      const colon = name!.indexOf(":");
      const prefix = colon === -1 ? "" : name!.slice(0, colon);
      const element: XmlNode = {
        type: "element",
        name: name!,
        localName: colon === -1 ? name! : name!.slice(colon + 1),
        namespaceURI: scope.get(prefix) || null,
        attribs,
        parent: null,
        children: [],
      };
      if (stack.length === 1) {
        if (documentElement) fail("a second document element");
        documentElement = element;
      }
      append(element);
      if (!selfClosing) {
        stack.push(element);
        scopes.push(scope);
      }
    }
  }
  if (stack.length > 1) fail(`<${stack[stack.length - 1].name}> is never closed`);
  if (!documentElement) fail("no document element");
  return { root, documentElement: documentElement!, publicId };
}
