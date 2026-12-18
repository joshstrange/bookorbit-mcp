import { createWriteStream } from "node:fs";
import { mkdtemp, open, rm } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import {
  BookOrbitError,
  WriteNotSentError,
  type BookOrbitClient,
} from "./bookorbit-client.js";
import { DRAIN_AFTER_REFUSAL_MS, drainFor, sendJson } from "./http-util.js";
import { errorText } from "./tool-utils.js";
import type { UploadFormat, UploadTickets } from "./upload-tickets.js";

/** A refusal made here, before anything is sent to BookOrbit. */
class UploadRefusedError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const SIGNATURES: Record<UploadFormat, Buffer> = {
  epub: Buffer.from("PK\x03\x04", "latin1"),
  pdf: Buffer.from("%PDF-", "latin1"),
};

const tooLarge = (maxBytes: number) =>
  new UploadRefusedError(413, `The file is larger than the ${maxBytes}-byte limit.`);

/** Write the body to `path`, stopping at `maxBytes`; returns its size. */
async function receive(
  req: IncomingMessage,
  path: string,
  maxBytes: number,
): Promise<number> {
  if (Number(req.headers["content-length"]) > maxBytes) throw tooLarge(maxBytes);
  let size = 0;
  const limit = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      size += chunk.length;
      callback(size > maxBytes ? tooLarge(maxBytes) : null, chunk);
    },
  });
  // Iterating with destroyOnReturn off keeps the socket open for the refusal.
  await pipeline(
    req.iterator({ destroyOnReturn: false }),
    limit,
    createWriteStream(path, { mode: 0o600 }),
  );
  return size;
}

/** The same first-bytes check BookOrbit makes, before sending it the file. */
async function checkSignature(path: string, format: UploadFormat): Promise<void> {
  const want = SIGNATURES[format];
  const file = await open(path, "r");
  try {
    const { bytesRead, buffer } = await file.read(
      Buffer.alloc(want.length),
      0,
      want.length,
      0,
    );
    if (bytesRead < want.length || !buffer.equals(want))
      throw new UploadRefusedError(
        400,
        `The body is not ${format === "pdf" ? "a PDF" : "an EPUB"} file. Send the file's bytes as the whole request body (curl -T), not as a form (curl -F).`,
      );
  } finally {
    await file.close();
  }
}

/**
 * `PUT /upload/<token>`: receive one file for a URL from `create_upload_url`
 * and pass it to BookOrbit. The file is written to a private temporary
 * directory first, so it can be checked, and sent again after a 401, without
 * holding it in memory. The URL stays usable until a file is sent to BookOrbit.
 */
export function createUploadHandler(
  client: BookOrbitClient,
  tickets: UploadTickets,
): (req: IncomingMessage, res: ServerResponse, token: string) => Promise<void> {
  return async (req, res, token) => {
    const refuse = async (status: number, body: object, headers = {}) => {
      // Let the sender finish (or give up) so it can read the answer.
      await drainFor(req, DRAIN_AFTER_REFUSAL_MS);
      res.on("finish", () => req.destroy());
      sendJson(res, status, { ok: false, ...body }, { connection: "close", ...headers });
    };
    if (req.method !== "PUT") {
      await refuse(405, { error: "Use PUT (curl -T)." }, { allow: "PUT" });
      return;
    }
    const claim = tickets.claim(token);
    if (!claim) {
      await refuse(404, {
        error:
          "This upload URL is unknown, expired, in use or already used; get a new one from create_upload_url.",
        urlStillValid: false,
      });
      return;
    }
    const { target } = claim;
    let urlStillValid = true;
    let dir: string | undefined;
    let answer: { status: number; body: object } | undefined;
    try {
      dir = await mkdtemp(join(tmpdir(), "bookorbit-mcp-upload-"));
      const path = join(dir, "file");
      const size = await receive(req, path, target.maxBytes);
      if (size === 0) throw new UploadRefusedError(400, "The request body is empty.");
      await checkSignature(path, target.format);

      urlStillValid = false;
      const { book } = await client.uploadBook({ ...target, path });
      answer = {
        status: 201,
        body: {
          ok: true,
          bookId: book.bookId,
          libraryId: target.libraryId,
          filename: book.filename,
          format: book.format,
          sizeBytes: book.sizeBytes,
          note: "BookOrbit reads the file's metadata in the background, so the title and authors can take a moment to appear.",
        },
      };
    } catch (error) {
      if (error instanceof UploadRefusedError) {
        answer = {
          status: error.status,
          body: { error: error.message, urlStillValid },
        };
      } else if (!req.destroyed || req.complete) {
        if (error instanceof WriteNotSentError) urlStillValid = true;
        // BookOrbit's own 401 is this server's problem, not the sender's.
        const status =
          error instanceof BookOrbitError && error.status >= 400 && error.status !== 401
            ? error.status
            : 502;
        answer = { status, body: { error: errorText(error), urlStillValid } };
      }
    } finally {
      if (urlStillValid) claim.release();
      else claim.consume();
      if (dir) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
    // Answer only now, so a sender that retries at once finds the URL free.
    if (!answer) return; // the sender went away
    if (answer.status === 201) sendJson(res, 201, answer.body);
    else await refuse(answer.status, answer.body);
  };
}
