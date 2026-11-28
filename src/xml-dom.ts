import { parse as parseHtml } from "node-html-parser";
import { SaxesParser } from "saxes";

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
 * Well-formedness (XML 1.0 and Namespaces in XML, as Chromium's libxml2
 * enforces them) is checked first by `saxes`, a conformant namespace-aware
 * parser; the tree below is built only for a document it accepts.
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
  /**
   * True for markup a browser accepts that this parser does not handle (an
   * internal DTD subset, very deep nesting); false when the document is not
   * well-formed, so a browser's XML parser rejects it.
   */
  readonly unsupported: boolean;
  constructor(message: string, { unsupported = false } = {}) {
    super(message);
    this.name = "XmlError";
    this.unsupported = unsupported;
  }
}

/**
 * The DOCTYPE public identifiers for which Chromium resolves HTML named
 * entities (`&nbsp;`) in an XML document: an exact, case-sensitive match
 * (Blink's XMLDocumentParser, checked against Chromium 1248). Any other
 * DOCTYPE makes `&nbsp;` a fatal error, so the reader falls back to HTML.
 */
export const XHTML_ENTITY_PUBLIC_IDS: ReadonlySet<string> = new Set([
  "-//W3C//DTD XHTML 1.0 Transitional//EN",
  "-//W3C//DTD XHTML 1.1//EN",
  "-//W3C//DTD XHTML 1.0 Strict//EN",
  "-//W3C//DTD XHTML 1.0 Frameset//EN",
  "-//W3C//DTD XHTML Basic 1.0//EN",
  "-//W3C//DTD XHTML 1.1 plus MathML 2.0//EN",
  "-//W3C//DTD XHTML 1.1 plus MathML 2.0 plus SVG 1.1//EN",
  "-//W3C//DTD MathML 2.0//EN",
  "-//WAPFORUM//DTD XHTML Mobile 1.0//EN",
  "-//WAPFORUM//DTD XHTML Mobile 1.1//EN",
  "-//WAPFORUM//DTD XHTML Mobile 1.2//EN",
]);

/**
 * Elements nested deeper than this are refused as unsupported. Chromium's
 * own limit is 5,000; real books stay far below 1,000, and the CFI code
 * walks the tree recursively.
 */
export const MAX_ELEMENT_DEPTH = 1000;

const XML_ENTITIES: Readonly<Record<string, string>> = {
  lt: "<",
  gt: ">",
  amp: "&",
  quot: '"',
  apos: "'",
};
const NAME = /[^\s/>=]+/y;
const SPACE = /\s*/y;
const REFERENCE = /&(?:#x([0-9a-fA-F]+)|#([0-9]+)|([A-Za-z][A-Za-z0-9]*));/y;

/** Chromium resolves HTML named entities only for an exact XHTML public identifier. */
function isXhtmlPublicId(publicId: string | null): boolean {
  return publicId !== null && XHTML_ENTITY_PUBLIC_IDS.has(publicId);
}

const NAME_START =
  ":A-Z_a-z\\u00C0-\\u00D6\\u00D8-\\u00F6\\u00F8-\\u02FF\\u0370-\\u037D\\u037F-\\u1FFF" +
  "\\u200C-\\u200D\\u2070-\\u218F\\u2C00-\\u2FEF\\u3001-\\uD7FF\\uF900-\\uFDCF\\uFDF0-\\uFFFD" +
  "\\u{10000}-\\u{EFFFF}";
// Combining marks first: after another character ESLint reads them as one.
const NAME_CHAR = `\\u0300-\\u036F${NAME_START}\\-.0-9\\u00B7\\u203F-\\u2040`;
const S = "[ \\t\\r\\n]+";
const PUBID = "[ \\r\\na-zA-Z0-9\\-'()+,./:=?;!*#@$_%]";
const SYSTEM_LITERAL = `(?:"[^"]*"|'[^']*')`;
/**
 * A DOCTYPE without an internal subset (XML 1.0 production [28]), as the
 * text between `<!DOCTYPE` and `>`: its name, then SYSTEM or PUBLIC with
 * the literals. One of the two capture groups is the public identifier.
 */
const DOCTYPE = new RegExp(
  `^${S}[${NAME_START}][${NAME_CHAR}]*` +
    `(?:${S}(?:SYSTEM${S}${SYSTEM_LITERAL}|PUBLIC${S}(?:"(${PUBID}*)"|'(${PUBID.replace("'", "")}*)')${S}${SYSTEM_LITERAL}))?` +
    "[ \\t\\r\\n]*$",
  "u",
);

/**
 * Check `source` the way Chromium's XML parser does, throwing the first
 * error; returns the DOCTYPE's public identifier (null without one).
 * `saxes` enforces XML 1.0 (the Char and Name productions, comments,
 * processing instructions, the XML declaration only at the very start, one
 * DOCTYPE before the root, references) and Namespaces in XML (bound
 * prefixes, no `xmlns:p=""`, no duplicate expanded attribute names). The
 * DOCTYPE's own syntax and the HTML entity table are checked here.
 */
function checkWellFormed(source: string): string | null {
  const parser = new SaxesParser({ xmlns: true, position: true });
  let publicId: string | null = null;
  const name = new RegExp(`^[${NAME_START}][${NAME_CHAR}]*$`, "u");
  // Every reference is resolved here: the five XML entities, and HTML named
  // entities only under one of Chromium's XHTML public identifiers. An object
  // lookup would also find `&toString;` on Object.prototype.
  parser.ENTITIES = new Proxy(Object.create(null) as Record<string, string>, {
    get: (_, entity) => {
      if (typeof entity !== "string") return undefined;
      const value = Object.hasOwn(XML_ENTITIES, entity)
        ? XML_ENTITIES[entity]
        : isXhtmlPublicId(publicId)
          ? htmlNamedEntity(entity)
          : null;
      if (value !== null) return value;
      // Not a name: saxes reports the malformed reference itself.
      if (!name.test(entity)) return undefined;
      throw new XmlError(
        isXhtmlPublicId(publicId)
          ? `an unknown entity &${entity};`
          : `the named entity &${entity}; without an XHTML DOCTYPE`,
      );
    },
  });
  parser.on("error", (error) => {
    throw new XmlError(error.message.replace(/\.$/, ""));
  });
  parser.on("doctype", (text) => {
    const declared = DOCTYPE.exec(text);
    if (!declared) {
      if (/^[^"']*(?:(?:"[^"]*"|'[^']*')[^"']*)*\[/.test(text))
        throw new XmlError("an internal DTD subset, which the MCP does not evaluate", {
          unsupported: true,
        });
      throw new XmlError("a malformed DOCTYPE");
    }
    publicId = declared[1] ?? declared[2] ?? null;
  });
  parser.write(source).close();
  return publicId;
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
  const declaredPublicId = checkWellFormed(source);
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
      } else if (Object.hasOwn(XML_ENTITIES, name)) {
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
      if (publicId !== declaredPublicId) fail("an unexpected DOCTYPE");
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
      if (stack.length > MAX_ELEMENT_DEPTH)
        throw new XmlError(`elements nested more than ${MAX_ELEMENT_DEPTH} deep`, {
          unsupported: true,
        });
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
