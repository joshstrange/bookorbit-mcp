import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

/** The record keeps at most this many annotations; the oldest are dropped first. */
export const MAX_RECORDED_NOTES = 10_000;

/** Where the record lives: beside the text cache, outside the swept `v2/` tree. */
export const annotationNotesFile = (cacheDir: string) =>
  join(cacheDir, "annotation-notes.json");

/** How an annotation's note compares with the one this MCP wrote. */
export type NoteCheck = "same" | "changed" | "unknown";

const digest = (value: string) => createHash("sha256").update(value).digest("hex");
/** No note and an empty note are the same thing to a reader. */
const noteDigest = (note: string | null | undefined) => digest(note ?? "");

/**
 * What note this MCP wrote on each annotation it created, so
 * delete_annotation can tell whether the user has edited it since. BookOrbit
 * has no reliable edit time for this: the paginated annotation list omits
 * `updatedAt`, and the list that has it computes reader positions first,
 * which writes. Only a SHA-256 of the note is kept, keyed by server and
 * annotation id (ids are unique per server), in one JSON file in CACHE_DIR
 * (`annotation-notes.json`), or in memory without a file.
 *
 * Losing the record only makes delete_annotation refuse more: an annotation
 * with no record is deletable only while it has no note. Writes are atomic,
 * serialized within the process and re-read the file first, so processes
 * sharing a cache directory rarely lose an entry, and then only fail closed.
 */
export class AnnotationNotes {
  private memory = new Map<string, string>();
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly file?: string) {}

  /** Record the note (or none) this MCP wrote on a new annotation. */
  remember(server: string, annotationId: number, note: string | null | undefined) {
    return this.update((notes) => {
      const key = this.key(server, annotationId);
      notes.delete(key);
      notes.set(key, noteDigest(note));
      for (const oldest of notes.keys()) {
        if (notes.size <= MAX_RECORDED_NOTES) break;
        notes.delete(oldest);
      }
    });
  }

  /** Drop a deleted annotation's record. */
  forget(server: string, annotationId: number) {
    return this.update((notes) => {
      notes.delete(this.key(server, annotationId));
    });
  }

  /** Whether `note` is the note this MCP wrote, a changed one, or unrecorded. */
  async check(
    server: string,
    annotationId: number,
    note: string | null | undefined,
  ): Promise<NoteCheck> {
    const recorded = (await this.load()).get(this.key(server, annotationId));
    if (recorded === undefined) return "unknown";
    return recorded === noteDigest(note) ? "same" : "changed";
  }

  private key(server: string, annotationId: number) {
    return `${digest(server)}:${annotationId}`;
  }

  private async load(): Promise<Map<string, string>> {
    if (!this.file) return this.memory;
    let raw: string;
    try {
      raw = await readFile(this.file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return new Map();
      throw error;
    }
    try {
      const parsed = JSON.parse(raw) as { version?: unknown; notes?: unknown };
      if (parsed.version !== 1 || typeof parsed.notes !== "object" || !parsed.notes)
        return new Map();
      return new Map(
        Object.entries(parsed.notes).filter(
          (entry): entry is [string, string] => typeof entry[1] === "string",
        ),
      );
    } catch {
      // A corrupt record is no record: deletes of noted annotations are refused.
      return new Map();
    }
  }

  private update(change: (notes: Map<string, string>) => void): Promise<void> {
    const run = this.queue.then(async () => {
      const notes = await this.load();
      change(notes);
      if (!this.file) return;
      await mkdir(dirname(this.file), { recursive: true });
      const pending = `${this.file}.${randomUUID()}.tmp`;
      try {
        await writeFile(
          pending,
          JSON.stringify({ version: 1, notes: Object.fromEntries(notes) }),
        );
        await rename(pending, this.file);
      } catch (error) {
        await rm(pending, { force: true });
        throw error;
      }
    });
    this.queue = run.catch(() => undefined);
    return run;
  }
}
