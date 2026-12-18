import { createHash, randomBytes } from "node:crypto";

/** The formats `create_upload_url` accepts: the two this MCP can also read. */
export const UPLOAD_FORMATS = ["epub", "pdf"] as const;
export type UploadFormat = (typeof UPLOAD_FORMATS)[number];

/** How long an upload URL can be used to start an upload. */
export const UPLOAD_TTL_MS = 15 * 60 * 1000;
/** Largest file accepted; BookOrbit's own limit applies too when it is lower. */
export const MAX_UPLOAD_BYTES = 256 * 1024 * 1024;
/** Unused, unexpired URLs kept at once. */
const MAX_PENDING = 100;

/** What one upload URL allows: one file, with this name, into this library. */
export interface UploadTarget {
  libraryId: number;
  folderId?: number;
  filename: string;
  format: UploadFormat;
  maxBytes: number;
}

interface Ticket {
  target: UploadTarget;
  expiresAt: number;
  inUse: boolean;
}

/** The format a filename's extension names, or undefined when it is neither EPUB nor PDF. */
export function uploadFormatOf(filename: string): UploadFormat | undefined {
  const extension = /[^.]\.([^.]+)$/.exec(filename)?.[1]?.toLowerCase();
  return UPLOAD_FORMATS.find((format) => format === extension);
}

const digest = (token: string) => createHash("sha256").update(token).digest("hex");

/**
 * One-time upload URLs, held in memory and lost on restart. The random token in
 * the URL is the only credential for the upload route, so only its hash is
 * kept and neither the token nor the URL is ever logged.
 */
export class UploadTickets {
  private readonly tickets = new Map<string, Ticket>();

  /** `publicUrl` is MCP_PUBLIC_URL without a trailing slash. */
  constructor(
    readonly publicUrl: string,
    private readonly ttlMs = UPLOAD_TTL_MS,
  ) {}

  create(target: UploadTarget): { url: string; expiresAt: Date } {
    const now = Date.now();
    for (const [key, ticket] of this.tickets)
      if (!ticket.inUse && ticket.expiresAt <= now) this.tickets.delete(key);
    if (this.tickets.size >= MAX_PENDING)
      throw new Error(
        `${MAX_PENDING} upload URLs are already waiting to be used; use them or wait for them to expire.`,
      );
    const token = randomBytes(32).toString("base64url");
    const expiresAt = now + this.ttlMs;
    this.tickets.set(digest(token), { target, expiresAt, inUse: false });
    return { url: `${this.publicUrl}/upload/${token}`, expiresAt: new Date(expiresAt) };
  }

  /**
   * Claim a URL for one upload, so a second request cannot use it. `release`
   * makes it usable again (nothing reached BookOrbit); `consume` ends it.
   */
  claim(
    token: string,
  ): { target: UploadTarget; release(): void; consume(): void } | undefined {
    const key = digest(token);
    const ticket = this.tickets.get(key);
    if (!ticket || ticket.inUse || ticket.expiresAt <= Date.now()) return undefined;
    ticket.inUse = true;
    return {
      target: ticket.target,
      release: () => {
        ticket.inUse = false;
      },
      consume: () => {
        this.tickets.delete(key);
      },
    };
  }
}
