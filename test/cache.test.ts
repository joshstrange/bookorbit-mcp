import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  utimes,
  writeFile,
} from "node:fs/promises";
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

// --- sweep -----------------------------------------------------------------

const HOUR = 60 * 60 * 1000;

async function tree(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true, recursive: true });
  return entries
    .map((entry) => join(entry.parentPath, entry.name).slice(dir.length + 1))
    .sort();
}

/** The fingerprint directory holding an identity's generations. */
async function generationsOf(dir: string, id: typeof identity): Promise<string[]> {
  const before = new Set(await tree(dir));
  const probe = new BookCache(dir);
  await probe.write(id, snapshot("probe"));
  const added = (await tree(dir)).filter((path) => !before.has(path));
  const current = added.find((path) => path.endsWith("/current"))!;
  const fingerprintDir = join(dir, current.slice(0, -"/current".length));
  await rm(fingerprintDir, { recursive: true, force: true });
  return [fingerprintDir];
}

async function sweepDir(t: import("node:test").TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "bookorbit-sweep-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test("the sweep deletes old generations that are not current and keeps the current one", async (t) => {
  const dir = await sweepDir(t);
  const [fingerprintDir] = await generationsOf(dir, identity);
  const clock = { now: 0 };
  const cache = new BookCache(dir, () => clock.now);
  await cache.write(identity, snapshot("first"));
  const [first] = (await readdir(fingerprintDir)).filter((name) => name !== "current");
  clock.now = 20 * HOUR;
  await cache.write(identity, snapshot("second"));
  const current = await readFile(join(fingerprintDir, "current"), "utf8");
  clock.now = 25 * HOUR;
  await cache.write(identity, snapshot("third"));
  const third = await readFile(join(fingerprintDir, "current"), "utf8");

  const stats = await cache.sweep([identity.parserVersion]);
  assert.equal(stats.removed, 1, "only the generation older than 24 hours");
  const left = await readdir(fingerprintDir);
  assert.ok(!left.includes(first));
  assert.ok(left.includes(current), "a superseded generation under 24 hours old is kept");
  assert.ok(left.includes(third));
  assert.equal((await cache.read(identity))!.texts[0], "third");

  // Expired, but its pointer was written moments ago (by file time): kept.
  clock.now = 500 * HOUR;
  await cache.sweep([identity.parserVersion]);
  assert.ok((await readdir(fingerprintDir)).includes(third));
  assert.equal(await readFile(join(fingerprintDir, "current"), "utf8"), third);
});

test("the sweep deletes parser-version directories other than the current ones", async (t) => {
  const dir = await sweepDir(t);
  const cache = new BookCache(dir);
  const epub = { ...identity, parserVersion: "toc-v3" };
  const pdf = { ...identity, parserVersion: "pdf-v1" };
  const stale = { ...identity, parserVersion: "toc-v2" };
  const otherBook = { ...identity, bookId: 2, parserVersion: "toc-v1" };
  for (const id of [epub, pdf, stale]) await cache.write(id, snapshot(id.parserVersion));
  await cache.write(otherBook, {
    ...snapshot("other"),
    parsed: { ...snapshot("other").parsed, bookId: 2 },
  });
  await writeFile(join(dir, "1.json"), "legacy");

  const stats = await cache.sweep(["toc-v3", "pdf-v1"]);
  assert.equal(stats.removed, 2);
  assert.equal((await cache.read(epub))!.texts[0], "toc-v3");
  assert.equal((await cache.read(pdf))!.texts[0], "pdf-v1");
  assert.equal(await cache.read(stale), null);
  assert.equal(await cache.read(otherBook), null);
  assert.ok(
    (await readdir(dir)).includes("1.json"),
    "legacy caches outside v2 are left alone",
  );
});

/** A cache whose clock is real time plus `offsetMs`, so file times and `createdAt` agree. */
const shifted = (dir: string, offset: { ms: number }) =>
  new BookCache(dir, () => Date.now() + offset.ms);

/** Backdate a fingerprint directory's `current` pointer by `ms`. */
async function agePointer(fingerprintDir: string, ms: number) {
  const old = new Date(Date.now() - ms);
  await utimes(join(fingerprintDir, "current"), old, old);
}

test("an expired current generation and its old pointer are deleted, then the emptied fingerprint directory", async (t) => {
  const dir = await sweepDir(t);
  const [fingerprintDir] = await generationsOf(dir, identity);
  const offset = { ms: -25 * HOUR };
  const cache = shifted(dir, offset);
  await cache.write(identity, snapshot("expired"));
  await agePointer(fingerprintDir, 25 * HOUR);
  offset.ms = 0;
  assert.equal(await cache.read(identity), null, "read() already refuses it");

  const stats = await cache.sweep([identity.parserVersion]);
  assert.equal(stats.removed, 3, "the generation, its pointer and the directory");
  await assert.rejects(readdir(fingerprintDir), { code: "ENOENT" });
  assert.equal(await cache.read(identity), null);
  // The next write simply publishes a new generation.
  await cache.write(identity, snapshot("rebuilt"));
  assert.equal((await cache.read(identity))!.texts[0], "rebuilt");
});

test("a fresh current generation is never deleted, even when its pointer file is old", async (t) => {
  const dir = await sweepDir(t);
  const [fingerprintDir] = await generationsOf(dir, identity);
  const cache = new BookCache(dir);
  await cache.write(identity, snapshot("fresh"));
  await agePointer(fingerprintDir, 48 * HOUR);
  assert.equal((await cache.sweep([identity.parserVersion])).removed, 0);
  assert.equal((await cache.read(identity))!.texts[0], "fresh");
});

test("an expired current generation whose pointer is under 24 hours old is kept", async (t) => {
  const dir = await sweepDir(t);
  const [fingerprintDir] = await generationsOf(dir, identity);
  const offset = { ms: -25 * HOUR };
  const cache = shifted(dir, offset);
  await cache.write(identity, snapshot("expired"));
  offset.ms = 0;
  assert.equal((await cache.sweep([identity.parserVersion])).removed, 0);
  assert.ok((await readdir(fingerprintDir)).includes("current"));
});

test("a changed file's old fingerprint directory is removed once its content expires", async (t) => {
  const dir = await sweepDir(t);
  const before = { ...identity, fingerprint: "file-before-replacement" };
  const after = { ...identity, fingerprint: "file-after-replacement" };
  const [beforeDir] = await generationsOf(dir, before);
  const [afterDir] = await generationsOf(dir, after);
  const offset = { ms: -30 * HOUR };
  const cache = shifted(dir, offset);
  await cache.write(before, snapshot("old file"));
  await agePointer(beforeDir, 30 * HOUR);
  offset.ms = 0;
  await cache.write(after, snapshot("new file"));

  await cache.sweep([identity.parserVersion]);
  await assert.rejects(readdir(beforeDir), { code: "ENOENT" });
  assert.equal((await cache.read(after))!.texts[0], "new file");
  assert.ok((await readdir(afterDir)).includes("current"));
});

test("an expired current is deleted but its directory kept while a build is in progress there", async (t) => {
  const dir = await sweepDir(t);
  const [fingerprintDir] = await generationsOf(dir, identity);
  const offset = { ms: -25 * HOUR };
  const cache = shifted(dir, offset);
  await cache.write(identity, snapshot("expired"));
  await agePointer(fingerprintDir, 25 * HOUR);
  offset.ms = 0;
  const pending = "00000000-0000-4000-8000-000000000009";
  await mkdir(join(fingerprintDir, pending));

  assert.equal((await cache.sweep([identity.parserVersion])).removed, 2);
  assert.deepEqual(await readdir(fingerprintDir), [pending]);
});

test("a recent unpublished generation is kept and an abandoned one is deleted", async (t) => {
  const dir = await sweepDir(t);
  const [fingerprintDir] = await generationsOf(dir, identity);
  const cache = new BookCache(dir);
  await cache.write(identity, snapshot("published"));
  const pending = join(fingerprintDir, "00000000-0000-4000-8000-000000000001");
  const abandoned = join(fingerprintDir, "00000000-0000-4000-8000-000000000002");
  const pointer = join(fingerprintDir, "00000000-0000-4000-8000-000000000003.current");
  for (const path of [pending, abandoned]) {
    await mkdir(path);
    await writeFile(join(path, "section-000.json"), "{}");
  }
  await writeFile(pointer, "x");
  const old = new Date(Date.now() - 48 * HOUR);
  await utimes(abandoned, old, old);
  await utimes(pointer, old, old);

  await cache.sweep([identity.parserVersion]);
  const left = await readdir(fingerprintDir);
  assert.ok(left.includes("00000000-0000-4000-8000-000000000001"), "a build in progress");
  assert.ok(!left.includes("00000000-0000-4000-8000-000000000002"));
  assert.ok(!left.includes("00000000-0000-4000-8000-000000000003.current"));
  assert.equal((await cache.read(identity))!.texts[0], "published");
});

test("the sweep stops after its entry budget", async (t) => {
  const dir = await sweepDir(t);
  const cache = new BookCache(dir);
  for (let book = 1; book <= 5; book++)
    await cache.write(
      { ...identity, bookId: book, parserVersion: "old" },
      { ...snapshot("x"), parsed: { ...snapshot("x").parsed, bookId: book } },
    );
  const stats = await cache.sweep(["new"], { maxEntries: 4 });
  assert.ok(stats.removed < 5, `removed ${stats.removed}`);
  assert.equal(stats.complete, false);
  const rest = await cache.sweep(["new"]);
  assert.equal(stats.removed + rest.removed, 5);
  assert.equal(rest.complete, true);
});

test("a missing cache directory sweeps nothing", async (t) => {
  const dir = await sweepDir(t);
  const cache = new BookCache(join(dir, "missing"));
  assert.deepEqual(await cache.sweep(["toc-v3"]), { removed: 0, complete: true });
});

test("background sweeps are throttled and their errors are logged, never thrown", async (t) => {
  const dir = await sweepDir(t);
  const errors = t.mock.method(console, "error", () => undefined);
  // `v2` is a file, so listing it fails with ENOTDIR.
  await writeFile(join(dir, "v2"), "not a directory");
  const cache = new BookCache(dir);
  await cache.sweepInBackground(["toc-v3"]);
  assert.equal(errors.mock.callCount(), 1);
  assert.match(
    String(errors.mock.calls[0].arguments[0]),
    /^bookorbit-mcp: cache cleanup failed \(ENOTDIR\)/,
  );

  await rm(join(dir, "v2"));
  await cache.write({ ...identity, parserVersion: "old" }, snapshot("old"));
  await cache.sweepInBackground(["toc-v3"]);
  assert.equal(
    (await cache.read({ ...identity, parserVersion: "old" })) !== null,
    true,
    "throttled",
  );
  assert.equal(errors.mock.callCount(), 1);
});
