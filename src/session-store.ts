import { randomUUID } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import {
  mkdir,
  open,
  readFile,
  rename,
  rm,
  stat,
  type FileHandle,
} from "node:fs/promises";
import { dirname } from "node:path";
import { z } from "zod";
import { bearerTokenSchema } from "./api-schemas.js";

/**
 * A native BookOrbit session from `bookorbit-mcp login` (SSO), persisted so
 * the rotating refresh token survives restarts. It holds credentials: the
 * file is mode 0600, written atomically, and never logged.
 */
export const storedSessionSchema = z.object({
  version: z.literal(1),
  /** The normalized BOOKORBIT_URL the session belongs to. */
  baseUrl: z.string().url(),
  userId: z.number().int().positive(),
  username: z.string().nullable().optional(),
  sessionId: z.number().int().positive(),
  accessToken: bearerTokenSchema,
  accessTokenExpiresAt: z.string().datetime(),
  refreshToken: z.string().min(1),
  refreshTokenExpiresAt: z.string().datetime(),
  /** When this copy was written; the newest copy wins between processes. */
  savedAt: z.string().datetime(),
  /**
   * Set when BookOrbit rejected this session's refresh token and the server
   * fell back to the password; such a file is skipped at startup. A new
   * `bookorbit-mcp login` writes a file without it.
   */
  rejectedAt: z.string().datetime().optional(),
});
export type StoredSession = z.infer<typeof storedSessionSchema>;

export type SessionFileState =
  | { status: "missing" }
  | { status: "invalid"; reason: string }
  | { status: "ok"; session: StoredSession };

function parse(raw: string, mode: number): SessionFileState {
  if (process.platform !== "win32" && mode & 0o077)
    return {
      status: "invalid",
      reason: "it is readable by other users; run chmod 600 on it",
    };
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return { status: "invalid", reason: "it is not valid JSON" };
  }
  const result = storedSessionSchema.safeParse(json);
  if (!result.success)
    return {
      status: "invalid",
      // Field names only: never echo a value, which could be a token.
      reason: `it is malformed (${[...new Set(result.error.issues.map((issue) => issue.path.join(".") || "root"))].join(", ")})`,
    };
  return { status: "ok", session: result.data };
}

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException)?.code === "ENOENT";
}

/** Read a session file at startup (configuration is synchronous). */
export function readSessionFileSync(path: string): SessionFileState {
  try {
    return parse(readFileSync(path, "utf8"), statSync(path).mode);
  } catch (error) {
    if (isMissing(error)) return { status: "missing" };
    return {
      status: "invalid",
      reason: `it cannot be read (${(error as NodeJS.ErrnoException).code ?? "error"})`,
    };
  }
}

/** Platforms (and file systems) that cannot fsync a directory refuse with one of these. */
const UNSUPPORTED_DIRECTORY_SYNC = new Set(["EISDIR", "EPERM", "EINVAL"]);

/**
 * fsync a directory, so a rename inside it survives a power loss. Platforms
 * that refuse a directory fsync (EISDIR, EPERM, EINVAL; Windows among them)
 * are ignored; any other error is thrown.
 */
export async function syncDirectory(
  dir: string,
  openDirectory: (path: string, flags: string) => Promise<FileHandle> = open,
): Promise<void> {
  const unsupported = (error: unknown) =>
    UNSUPPORTED_DIRECTORY_SYNC.has((error as NodeJS.ErrnoException)?.code ?? "");
  let handle: FileHandle;
  try {
    handle = await openDirectory(dir, "r");
  } catch (error) {
    if (unsupported(error)) return;
    throw error;
  }
  try {
    await handle.sync();
  } catch (error) {
    if (!unsupported(error)) throw error;
  } finally {
    await handle.close();
  }
}

export class SessionStore {
  constructor(readonly path: string) {}

  /** Make the rename durable; a test hook. */
  protected async syncParent(dir: string): Promise<void> {
    await syncDirectory(dir);
  }

  async read(): Promise<SessionFileState> {
    try {
      const [raw, info] = await Promise.all([
        readFile(this.path, "utf8"),
        stat(this.path),
      ]);
      return parse(raw, info.mode);
    } catch (error) {
      if (isMissing(error)) return { status: "missing" };
      return {
        status: "invalid",
        reason: `it cannot be read (${(error as NodeJS.ErrnoException).code ?? "error"})`,
      };
    }
  }

  /**
   * Write the session atomically: a private temporary file in the same
   * directory, flushed to disk, renamed over the old one, then the directory
   * flushed, so after a power loss the file is not the old copy whose
   * refresh token BookOrbit has already rotated. Once the rename has
   * succeeded the session is saved: a failed directory flush only means
   * durability is not confirmed, so it is one stderr line (the path and the
   * error code, never the contents), not an error.
   */
  async save(session: StoredSession): Promise<void> {
    const body = JSON.stringify(storedSessionSchema.parse(session));
    await mkdir(dirname(this.path), { recursive: true, mode: 0o700 });
    const temp = `${this.path}.${randomUUID()}.tmp`;
    try {
      const handle = await open(temp, "wx", 0o600);
      try {
        await handle.writeFile(body, "utf8");
        await handle.sync();
      } finally {
        await handle.close();
      }
      await rename(temp, this.path);
      try {
        await this.syncParent(dirname(this.path));
      } catch (error) {
        console.error(
          `bookorbit-mcp: saved the SSO session to ${this.path}, but could not flush its ` +
            `directory (${(error as NodeJS.ErrnoException)?.code ?? (error as Error)?.message}), ` +
            "so the save may not survive a power loss.",
        );
      }
    } finally {
      await rm(temp, { force: true });
    }
  }
}
