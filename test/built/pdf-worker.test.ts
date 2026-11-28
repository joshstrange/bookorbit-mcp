import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { makePdf } from "../pdf-fixture.js";

/**
 * The BUILT PDF extraction (`npm run build` first) in a plain Node process,
 * without tsx: dist/pdf-text.js must start the compiled dist/pdf-worker.js.
 */
const root = fileURLToPath(new URL("../../", import.meta.url));
const run = promisify(execFile);

test("dist/pdf-text.js extracts a synthetic PDF in the compiled worker, without tsx", async (t) => {
  const worker = join(root, "dist", "pdf-worker.js");
  assert.ok(existsSync(worker), `${worker} is missing; run npm run build first`);
  const sandbox = await mkdtemp(join(tmpdir(), "bookorbit-built-pdf-"));
  t.after(() => rm(sandbox, { recursive: true, force: true }));
  const pdf = join(sandbox, "synthetic.pdf");
  await writeFile(pdf, makePdf({ pages: [["Built worker text."], []] }));
  const script = `
    import { readFileSync } from "node:fs";
    const { extractPdfTextInWorker } = await import(${JSON.stringify(pathToFileURL(join(root, "dist", "pdf-text.js")).href)});
    const result = await extractPdfTextInWorker(
      new Uint8Array(readFileSync(${JSON.stringify(pdf)})),
      { maxPages: 10, maxTextChars: 10_000 },
      { timeoutMs: 30_000 },
    );
    process.stdout.write(JSON.stringify(result));
  `;
  // A script file, not --input-type with -e: workers inherit the parent's execArgv.
  await writeFile(join(sandbox, "extract.mjs"), script);
  const { stdout, stderr } = await run(process.execPath, ["extract.mjs"], {
    cwd: sandbox,
    env: { PATH: process.env.PATH ?? "", HOME: sandbox },
    timeout: 30_000,
  });
  assert.equal(stderr, "");
  const result = JSON.parse(stdout);
  assert.equal(result.pageCount, 2);
  assert.deepEqual(result.emptyPages, [2]);
  assert.deepEqual(result.texts, ["[Page 1]\nBuilt worker text.", "[Page 2]\n"]);
});
