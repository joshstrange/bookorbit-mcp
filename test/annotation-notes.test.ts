import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AnnotationNotes,
  annotationNotesFile,
  MAX_RECORDED_NOTES,
} from "../src/annotation-notes.js";

const SERVER = "https://bookorbit.invalid";

test("a recorded note is the same only while it is unchanged; none equals empty", async () => {
  const notes = new AnnotationNotes();
  await notes.remember(SERVER, 1, "Mine.");
  await notes.remember(SERVER, 2, null);
  assert.equal(await notes.check(SERVER, 1, "Mine."), "same");
  assert.equal(await notes.check(SERVER, 1, "Mine, edited."), "changed");
  assert.equal(await notes.check(SERVER, 2, ""), "same");
  assert.equal(await notes.check(SERVER, 2, "Added later."), "changed");
  assert.equal(await notes.check(SERVER, 3, null), "unknown");
  // Annotation ids are per server.
  assert.equal(await notes.check("https://other.invalid", 1, "Mine."), "unknown");
  await notes.forget(SERVER, 1);
  assert.equal(await notes.check(SERVER, 1, "Mine."), "unknown");
});

test("the file keeps only digests, and a corrupt one counts as no record", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "bookorbit-notes-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = annotationNotesFile(join(dir, "nested"));
  await new AnnotationNotes(file).remember(SERVER, 9, "A private thought.");
  const raw = await readFile(file, "utf8");
  assert.doesNotMatch(raw, /private thought|bookorbit\.invalid/);
  assert.equal(
    await new AnnotationNotes(file).check(SERVER, 9, "A private thought."),
    "same",
  );
  await writeFile(file, "{not json");
  assert.equal(
    await new AnnotationNotes(file).check(SERVER, 9, "A private thought."),
    "unknown",
  );
  await new AnnotationNotes(file).remember(SERVER, 10, null);
  assert.equal(await new AnnotationNotes(file).check(SERVER, 10, null), "same");
});

test("the record is bounded: the oldest entries go first", async () => {
  const notes = new AnnotationNotes();
  for (let id = 1; id <= MAX_RECORDED_NOTES + 5; id++)
    await notes.remember(SERVER, id, null);
  assert.equal(await notes.check(SERVER, 5, null), "unknown");
  assert.equal(await notes.check(SERVER, 6, null), "same");
  assert.equal(await notes.check(SERVER, MAX_RECORDED_NOTES + 5, null), "same");
});
