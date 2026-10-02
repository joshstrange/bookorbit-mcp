import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { BookCache } from "../src/cache.js";

const identity = {
  namespace: "server-and-user",
  bookId: 1,
  fileId: 9,
  fingerprint: "metadata-revision",
  parserVersion: "toc-v2",
};
function snapshot(text: string) {
  return {
    parsed: {
      bookId: 1,
      fileId: 9,
      title: "Synthetic",
      author: "Synthetic",
      totalChars: text.length,
      sections: [
        {
          index: 0,
          label: "Chapter",
          spineHref: "one.xhtml",
          startAnchor: null,
          endAnchor: null,
          charCount: text.length,
          wordCount: 1,
        },
      ],
    },
    texts: [text],
  };
}

test("published snapshots stay complete while their replacement is being written", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "bookorbit-cache-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const cache = new BookCache(dir);
  await cache.write(identity, snapshot("old"));
  const next = "new".repeat(300000);
  let finished = false;
  const writing = cache.write(identity, snapshot(next)).finally(() => {
    finished = true;
  });
  while (!finished) {
    const read = await cache.read(identity);
    assert.ok(read, "an already published snapshot must remain readable");
    assert.ok(read.texts[0] === "old" || read.texts[0] === next);
    assert.equal(read.parsed.totalChars, read.texts[0].length);
  }
  await writing;
  assert.equal((await cache.read(identity))!.texts[0], next);
});

test("legacy book-only cache is ignored without deleting it", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "bookorbit-cache-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const legacy = join(dir, "1.json");
  await writeFile(legacy, JSON.stringify(snapshot("legacy").parsed));
  const cache = new BookCache(dir);
  assert.equal(await cache.read(identity), null);
  await cache.write(identity, snapshot("current"));
  assert.equal(JSON.parse(await readFile(legacy, "utf8")).title, "Synthetic");
  assert.ok((await readdir(dir)).includes("1.json"));
});
