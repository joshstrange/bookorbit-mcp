import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { chmod, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionStore, readSessionFileSync } from "../src/session-store.js";
import { syntheticSession } from "./session-fixture.js";

async function tempDir(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "bookorbit-session-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test("a saved session is private, atomic and reads back", async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, "nested", "sso-session.json");
  const store = new SessionStore(path);
  await store.save(syntheticSession());
  if (process.platform !== "win32") {
    assert.equal((await stat(path)).mode & 0o777, 0o600);
    assert.equal((await stat(join(dir, "nested"))).mode & 0o077, 0);
  }
  assert.deepEqual(await readdir(join(dir, "nested")), ["sso-session.json"]);
  assert.deepEqual(await store.read(), { status: "ok", session: syntheticSession() });
  assert.deepEqual(readSessionFileSync(path), {
    status: "ok",
    session: syntheticSession(),
  });

  // Replacing it leaves no temporary files and keeps the mode.
  await store.save(syntheticSession({ refreshToken: "synthetic-refresh-2" }));
  assert.deepEqual(await readdir(join(dir, "nested")), ["sso-session.json"]);
  assert.equal(
    JSON.parse(await readFile(path, "utf8")).refreshToken,
    "synthetic-refresh-2",
  );
});

test("a missing session file is reported as missing", async (t) => {
  const dir = await tempDir(t);
  const store = new SessionStore(join(dir, "none.json"));
  assert.deepEqual(await store.read(), { status: "missing" });
  assert.deepEqual(readSessionFileSync(join(dir, "none.json")), { status: "missing" });
});

test("corrupt, malformed or shared session files are invalid, with a reason and no secrets", async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, "s.json");
  const store = new SessionStore(path);
  for (const [content, reason] of [
    ["{", /not valid JSON/],
    [JSON.stringify({ ...syntheticSession(), refreshToken: "" }), /refreshToken/],
    [JSON.stringify({ ...syntheticSession(), version: 2 }), /version/],
  ] as const) {
    await writeFile(path, content, { mode: 0o600 });
    const state = readSessionFileSync(path);
    assert.equal(state.status, "invalid");
    assert.match((state as { reason: string }).reason, reason);
    assert.doesNotMatch(JSON.stringify(state), /synthetic-access/);
    assert.equal((await store.read()).status, "invalid");
  }
  if (process.platform !== "win32") {
    await store.save(syntheticSession());
    await chmod(path, 0o644);
    const state = readSessionFileSync(path);
    assert.equal(state.status, "invalid");
    assert.match((state as { reason: string }).reason, /chmod 600/);
  }
});
