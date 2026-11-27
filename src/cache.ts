import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { ParsedBook } from "./types.js";

export interface CacheIdentity {
  namespace: string;
  bookId: number;
  fileId: number;
  fingerprint: string;
  parserVersion: string;
}

export interface CachedBook {
  parsed: ParsedBook;
  texts: string[];
}

const MAX_AGE_MS = 24 * 60 * 60 * 1000;
const nonnegativeInteger = z.number().int().nonnegative();
const pageNumber = z.number().int().positive();
const parsedSchema = z.object({
  bookId: z.number().int().positive(),
  fileId: z.number().int().positive(),
  // EPUB caches written before PDF support have no format.
  format: z.enum(["epub", "pdf"]).default("epub"),
  title: z.string(),
  author: z.string(),
  totalChars: nonnegativeInteger,
  pageCount: pageNumber.optional(),
  emptyPages: z.array(pageNumber).optional(),
  sections: z.array(
    z.object({
      index: nonnegativeInteger,
      label: z.string(),
      spineHref: z.string(),
      startAnchor: z.string().nullable(),
      endAnchor: z.string().nullable(),
      charCount: nonnegativeInteger,
      wordCount: nonnegativeInteger,
      pageStart: pageNumber.optional(),
      pageEnd: pageNumber.optional(),
    }),
  ),
});
const envelopeSchema = z.object({
  createdAt: z.number().finite(),
  fingerprint: z.string(),
  parsed: parsedSchema,
});
const textSchema = z.object({ text: z.string(), sha256: z.string() });

function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/** Immutable generations are published by atomically replacing a small pointer.
 * A reader keeps its generation for the entire read, including every section.
 * Old book-only caches are outside this layout and are never read or removed.
 */
export class BookCache {
  constructor(
    private readonly baseDir: string,
    private readonly now: () => number = Date.now,
  ) {}

  private bookDir(identity: CacheIdentity): string {
    return join(
      this.baseDir,
      "v2",
      digest(identity.namespace),
      String(identity.bookId),
      String(identity.fileId),
      digest(identity.parserVersion),
      digest(identity.fingerprint),
    );
  }

  async read(identity: CacheIdentity): Promise<CachedBook | null> {
    const dir = this.bookDir(identity);
    try {
      const generation = await readFile(join(dir, "current"), "utf8");
      if (!/^[a-f0-9-]{36}$/.test(generation)) return null;
      const published = join(dir, generation);
      const envelope = envelopeSchema.safeParse(
        JSON.parse(await readFile(join(published, "book.json"), "utf8")),
      );
      if (!envelope.success) return null;
      const { parsed, createdAt, fingerprint } = envelope.data;
      if (
        fingerprint !== identity.fingerprint ||
        parsed.bookId !== identity.bookId ||
        parsed.fileId !== identity.fileId ||
        this.now() - createdAt > MAX_AGE_MS ||
        createdAt > this.now()
      )
        return null;
      const texts: string[] = [];
      for (const [index, section] of parsed.sections.entries()) {
        if (section.index !== index) return null;
        const record = textSchema.safeParse(
          JSON.parse(
            await readFile(
              join(published, `section-${String(index).padStart(3, "0")}.json`),
              "utf8",
            ),
          ),
        );
        if (
          !record.success ||
          record.data.sha256 !== digest(record.data.text) ||
          record.data.text.length !== section.charCount
        )
          return null;
        texts.push(record.data.text);
      }
      if (texts.reduce((sum, text) => sum + text.length, 0) !== parsed.totalChars)
        return null;
      return { parsed, texts };
    } catch (err) {
      if (err instanceof SyntaxError || (err as NodeJS.ErrnoException)?.code === "ENOENT")
        return null;
      throw err;
    }
  }

  async write(identity: CacheIdentity, book: CachedBook): Promise<void> {
    const dir = this.bookDir(identity);
    const generation = randomUUID();
    const pending = join(dir, generation);
    const pointer = join(dir, `${generation}.current`);
    await mkdir(pending, { recursive: true });
    try {
      await Promise.all(
        book.texts.map((text, index) =>
          writeFile(
            join(pending, `section-${String(index).padStart(3, "0")}.json`),
            JSON.stringify({ text, sha256: digest(text) }),
            "utf8",
          ),
        ),
      );
      await writeFile(
        join(pending, "book.json"),
        JSON.stringify({
          createdAt: this.now(),
          fingerprint: identity.fingerprint,
          parsed: book.parsed,
        }),
        "utf8",
      );
      await writeFile(pointer, generation, "utf8");
      await rename(pointer, join(dir, "current"));
    } catch (err) {
      await rm(pointer, { force: true });
      await rm(pending, { recursive: true, force: true });
      throw err;
    }
  }
}
