import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { BookOrbitClient } from "./bookorbit-client.js";
import { guard, ok } from "./tool-utils.js";
import {
  MAX_UPLOAD_BYTES,
  UPLOAD_TTL_MS,
  uploadFormatOf,
  type UploadTickets,
} from "./upload-tickets.js";

const id = z.number().int().positive();

export const createUploadUrlInputShape = {
  libraryId: id.describe("The library to add the book to, from list_libraries."),
  filename: z
    .string()
    .trim()
    .min(1)
    .max(255)
    // eslint-disable-next-line no-control-regex
    .refine((name) => !/[/\\\x00-\x1f\x7f]/.test(name), "Pass a file name, not a path")
    .refine(
      (name) => uploadFormatOf(name) !== undefined,
      "Only .epub and .pdf files can be uploaded; convert other formats first",
    )
    .describe(
      "The name to store the file under, ending in .epub or .pdf. BookOrbit may rename it by the library's naming pattern.",
    ),
  folderId: id
    .optional()
    .describe("One of the library's folders. Default: its first folder."),
};

/** Uploading, available only in HTTP mode with MCP_PUBLIC_URL set. */
export function registerUploadTools(
  server: McpServer,
  client: BookOrbitClient,
  tickets: UploadTickets,
): void {
  server.registerTool(
    "create_upload_url",
    {
      title: "Create an upload URL",
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      description:
        "WRITE: Get a one-time URL for adding one EPUB or PDF file to a BookOrbit library. " +
        "Nothing is added until you send the file's bytes to the URL with an HTTP PUT from a machine that has the file, for example curl -T; never put file contents in a tool call. " +
        "The PUT's JSON response gives the new bookId, which add_books_to_collection accepts. " +
        `The URL works for one file and expires after ${UPLOAD_TTL_MS / 60_000} minutes; anyone who has it can use it, so do not share it. ` +
        "After a failed PUT, urlStillValid says whether the same URL can be used again. If the response was lost or says the outcome could not be confirmed, look for the book with search_books before uploading it again. " +
        "Needs BookOrbit's library_upload permission and editor access to the library.",
      inputSchema: createUploadUrlInputShape,
    },
    async ({ libraryId, filename, folderId }) =>
      guard(async () => {
        const format = uploadFormatOf(filename)!;
        const capabilities = await client.getUploadCapabilities();
        if (!capabilities.canUploadToLibrary)
          throw new Error(
            "This BookOrbit account cannot upload books; ask an admin to grant it the library_upload permission (an API key must also be granted it).",
          );
        const library = capabilities.libraries.find((entry) => entry.id === libraryId);
        if (!library)
          throw new Error(
            `Library ${libraryId} was not found or this account cannot add books to it: BookOrbit needs editor access to the library, and viewer access is not enough. ${
              capabilities.libraries.length
                ? `It can upload to: ${capabilities.libraries.map((entry) => `${entry.id} ${entry.name}`).join(", ")}.`
                : "It has editor access to no library."
            }`,
          );
        const allowed = library.allowedFormats
          .map((entry) => entry.trim().toLowerCase())
          .filter(Boolean);
        if (allowed.length && !allowed.includes(format))
          throw new Error(
            `The library "${library.name}" does not allow .${format} files (allowed: ${allowed.join(", ")}).`,
          );
        if (
          folderId !== undefined &&
          !library.folders.some((folder) => folder.id === folderId)
        )
          throw new Error(
            `Folder ${folderId} is not in the library "${library.name}" (its folders: ${library.folders.map((folder) => `${folder.id} ${folder.name}`).join(", ") || "none"}).`,
          );
        const maxBytes = Math.min(MAX_UPLOAD_BYTES, capabilities.maxFileSizeBytes);
        const { url, expiresAt } = tickets.create({
          libraryId,
          folderId,
          filename,
          format,
          maxBytes,
        });
        return ok({
          uploadUrl: url,
          method: "PUT",
          command: `curl -sS -T "<path to the file>" "${url}"`,
          expiresAt: expiresAt.toISOString(),
          maxBytes,
          libraryId,
          libraryName: library.name,
          filename,
        });
      }),
  );
}
