import { parentPort, workerData } from "node:worker_threads";
import {
  extractPdfText,
  PdfLimitError,
  PdfReadError,
  type PdfTextLimits,
  type PdfWorkerReply,
} from "./pdf-text.js";

/**
 * Worker-thread entry for `extractPdfTextInWorker`: extract one PDF's text
 * off the main thread, post the result or a typed error, and exit.
 */
const { data, limits } = workerData as { data: Uint8Array; limits: PdfTextLimits };
let reply: PdfWorkerReply;
try {
  reply = { ok: true, result: await extractPdfText(data, limits) };
} catch (error) {
  reply =
    error instanceof PdfLimitError
      ? { ok: false, kind: "limit", message: error.detail }
      : error instanceof PdfReadError
        ? { ok: false, kind: "read", message: error.message }
        : {
            ok: false,
            kind: "other",
            message: String((error as Error)?.message ?? error),
          };
}
parentPort!.postMessage(reply);
