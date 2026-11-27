/**
 * A tiny synthetic PDF writer for tests: Helvetica text pages, an optional
 * outline (explicit or named destinations) and correct xref offsets. Every
 * fixture is generated from these inputs; no real document is committed.
 */
export interface OutlineItem {
  title: string;
  /** 1-based page number; omit (with no `named`) for an entry with no destination. */
  page?: number;
  /** Use a named destination (/Dests) instead of an explicit one. */
  named?: boolean;
  /** Point at an object that is not a page, to exercise broken outlines. */
  broken?: boolean;
  children?: OutlineItem[];
}

export interface PdfSpec {
  /** Lines of text per page; an empty array is a page with no text. */
  pages: string[][];
  outline?: OutlineItem[];
}

function escapeText(text: string): string {
  return text.replace(/[\\()]/g, (c) => `\\${c}`);
}

export function makePdf(spec: PdfSpec): Uint8Array {
  const objects: string[] = [];
  const add = (body: string) => {
    objects.push(body);
    return objects.length;
  };
  const reserve = () => add("");
  const set = (id: number, body: string) => (objects[id - 1] = body);

  const catalog = reserve();
  const pagesId = reserve();
  const font = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  const pageIds: number[] = [];
  for (const lines of spec.pages) {
    const ops = lines
      .map((line, i) => `BT /F1 12 Tf 72 ${720 - i * 16} Td (${escapeText(line)}) Tj ET`)
      .join("\n");
    const content = add(
      `<< /Length ${Buffer.byteLength(ops, "latin1")} >>\nstream\n${ops}\nendstream`,
    );
    pageIds.push(
      add(
        `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 612 792] ` +
          `/Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${content} 0 R >>`,
      ),
    );
  }
  set(
    pagesId,
    `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageIds.length} >>`,
  );

  const named: string[] = [];
  const dest = (item: OutlineItem): string => {
    if (item.broken) return `/Dest [${font} 0 R /Fit]`;
    if (item.page === undefined) return "";
    const target = `[${pageIds[item.page - 1]} 0 R /Fit]`;
    if (!item.named) return `/Dest ${target}`;
    const name = `dest${named.length}`;
    named.push(`/${name} ${target}`);
    return `/Dest /${name}`;
  };
  const writeItems = (
    items: OutlineItem[],
    parent: number,
  ): { first: number; last: number } => {
    const ids = items.map(() => reserve());
    items.forEach((item, i) => {
      const kids = item.children?.length ? writeItems(item.children, ids[i]) : undefined;
      set(
        ids[i],
        `<< /Title (${escapeText(item.title)}) /Parent ${parent} 0 R ${dest(item)}` +
          (i > 0 ? ` /Prev ${ids[i - 1]} 0 R` : "") +
          (i < ids.length - 1 ? ` /Next ${ids[i + 1]} 0 R` : "") +
          (kids
            ? ` /First ${kids.first} 0 R /Last ${kids.last} 0 R /Count ${item.children!.length}`
            : "") +
          " >>",
      );
    });
    return { first: ids[0], last: ids[ids.length - 1] };
  };
  let outlines = "";
  if (spec.outline?.length) {
    const root = reserve();
    const { first, last } = writeItems(spec.outline, root);
    set(
      root,
      `<< /Type /Outlines /First ${first} 0 R /Last ${last} 0 R /Count ${spec.outline.length} >>`,
    );
    outlines = ` /Outlines ${root} 0 R`;
  }
  const dests = named.length ? ` /Dests << ${named.join(" ")} >>` : "";
  set(catalog, `<< /Type /Catalog /Pages ${pagesId} 0 R${outlines}${dests} >>`);

  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(Buffer.byteLength(out, "latin1"));
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out, "latin1");
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) out += `${String(offset).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(out, "latin1"));
}
