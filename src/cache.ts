import { createHash, randomUUID } from "node:crypto";
import type { Dirent } from "node:fs";
import {
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  rmdir,
  stat,
  writeFile,
} from "node:fs/promises";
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
/** Background sweeps run at most this often per cache. */
const SWEEP_INTERVAL_MS = 60 * 60 * 1000;
/** Directory entries one sweep visits at most; the next sweep starts over. */
const SWEEP_MAX_ENTRIES = 100_000;
const GENERATION_NAME = /^[a-f0-9-]{36}$/;
const POINTER_NAME = /^[a-f0-9-]{36}\.current$/;

export interface SweepResult {
  /** Parser-version directories, generations, pointer files and empty fingerprint directories deleted. */
  removed: number;
  /** False when the entry budget ran out before the whole cache was visited. */
  complete: boolean;
}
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

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException)?.code === "ENOENT";
}

/** Immutable generations are published by atomically replacing a small pointer.
 * A reader keeps its generation for the entire read, including every section.
 * Old book-only caches are outside this layout and are never read or removed.
 * `sweep` deletes what no reader can use any more.
 */
export class BookCache {
  private sweeping: Promise<void> | undefined;
  private lastSweep = -Infinity;

  constructor(
    private readonly baseDir: string,
    private readonly now: () => number = Date.now,
  ) {}

  /**
   * Delete unusable cache data under `v2`: every parser-version directory
   * not in `keepParserVersions`, and, in the kept ones, generations older
   * than the 24-hour expiry (by their `createdAt`, or the directory's mtime
   * for an unfinished build), plus stray pointer files that old. The
   * generation `current` points at is deleted only when both it and the
   * `current` pointer are past the expiry, so `read()` already refuses it
   * and no writer has just published it; a fresh `current` is never deleted.
   * A fingerprint directory left empty is removed, so a file that changed
   * (a new fingerprint) leaves nothing behind once its old text expires. A
   * reader racing the sweep can only miss and rebuild: whatever it deletes
   * is expired or unpublished. At most `maxEntries` entries are visited.
   */
  async sweep(
    keepParserVersions: readonly string[],
    { maxEntries = SWEEP_MAX_ENTRIES }: { maxEntries?: number } = {},
  ): Promise<SweepResult> {
    const keep = new Set(keepParserVersions.map(digest));
    let budget = maxEntries;
    let removed = 0;
    const remove = async (path: string) => {
      await rm(path, { recursive: true, force: true });
      removed++;
    };
    const list = async (dir: string): Promise<Dirent[]> => {
      try {
        return await readdir(dir, { withFileTypes: true });
      } catch (error) {
        if (isMissing(error)) return [];
        throw error;
      }
    };
    const expired = async (path: string, generation: boolean): Promise<boolean> => {
      let since: number | undefined;
      if (generation)
        try {
          const created = JSON.parse(
            await readFile(join(path, "book.json"), "utf8"),
          )?.createdAt;
          if (typeof created === "number") since = created;
        } catch {
          // Unfinished or damaged: fall back to the directory's age.
        }
      try {
        since ??= (await stat(path)).mtimeMs;
      } catch (error) {
        if (isMissing(error)) return false;
        throw error;
      }
      return this.now() - since > MAX_AGE_MS;
    };
    const readPointer = async (dir: string): Promise<string | undefined> => {
      try {
        return (await readFile(join(dir, "current"), "utf8")).trim();
      } catch (error) {
        if (isMissing(error)) return undefined;
        throw error;
      }
    };
    const exists = async (path: string): Promise<boolean> => {
      try {
        await stat(path);
        return true;
      } catch (error) {
        if (isMissing(error)) return false;
        throw error;
      }
    };
    const sweepFingerprint = async (dir: string): Promise<boolean> => {
      const current = await readPointer(dir);
      for (const entry of await list(dir)) {
        if (budget-- <= 0) return false;
        const path = join(dir, entry.name);
        if (entry.isDirectory() && GENERATION_NAME.test(entry.name)) {
          if (entry.name !== current && (await expired(path, true))) await remove(path);
        } else if (entry.isFile() && POINTER_NAME.test(entry.name)) {
          if (await expired(path, false)) await remove(path);
        }
      }
      // The current generation, once read() refuses it (over 24 hours old) and
      // its pointer is that old too, so no writer has just published it. A
      // pointer naming a missing or invalid generation is refused as well.
      const pointer = join(dir, "current");
      if (current !== undefined && (await expired(pointer, false))) {
        const generation = GENERATION_NAME.test(current) ? join(dir, current) : undefined;
        const unreadable = !generation || !(await exists(generation));
        if (unreadable || (await expired(generation, true))) {
          if (generation && !unreadable) await remove(generation);
          // A writer that published meanwhile replaced the pointer: keep its one.
          if ((await readPointer(dir)) === current) await remove(pointer);
        }
      }
      // A fingerprint directory left empty (a file that has since changed, or
      // expired text) goes too; one a writer is filling is not empty.
      if ((await list(dir)).length === 0)
        try {
          await rmdir(dir);
          removed++;
        } catch (error) {
          const code = (error as NodeJS.ErrnoException)?.code;
          if (code !== "ENOENT" && code !== "ENOTEMPTY" && code !== "EEXIST") throw error;
        }
      return true;
    };
    // v2/<namespace>/<book>/<file>/<parser version>/<fingerprint>/<generation>
    const walk = async (dir: string, depth: number): Promise<boolean> => {
      for (const entry of await list(dir)) {
        if (budget-- <= 0) return false;
        if (!entry.isDirectory()) continue;
        const path = join(dir, entry.name);
        if (depth === 3 && !keep.has(entry.name)) await remove(path);
        else if (!(await (depth === 4 ? sweepFingerprint(path) : walk(path, depth + 1))))
          return false;
      }
      return true;
    };
    const complete = await walk(join(this.baseDir, "v2"), 0);
    return { removed, complete };
  }

  /**
   * `sweep`, at most once an hour, for callers that do not wait for it: a
   * failure is one stderr line, never an error, and the text cache keeps
   * working. Resolves when that sweep (or the one already running) is done.
   */
  sweepInBackground(keepParserVersions: readonly string[]): Promise<void> {
    if (this.sweeping) return this.sweeping;
    if (Date.now() - this.lastSweep < SWEEP_INTERVAL_MS) return Promise.resolve();
    this.lastSweep = Date.now();
    this.sweeping = this.sweep(keepParserVersions)
      .then(
        () => undefined,
        (error: unknown) => {
          const reason =
            (error as NodeJS.ErrnoException)?.code ?? (error as Error)?.message ?? error;
          console.error(
            `bookorbit-mcp: cache cleanup failed (${reason}); the text cache still works.`,
          );
        },
      )
      .finally(() => {
        this.sweeping = undefined;
      });
    return this.sweeping;
  }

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
