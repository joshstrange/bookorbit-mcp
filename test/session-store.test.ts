import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { chmod, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FileHandle } from "node:fs/promises";
import {
  SessionStore,
  readSessionFileSync,
  syncDirectory,
  type StoredSession,
} from "../src/session-store.js";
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
    [
      JSON.stringify({ ...syntheticSession(), accessToken: "synthetic-access\nSECRET" }),
      /accessToken/,
    ],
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

test("after the rename, the parent directory is fsynced, with the new file in place", async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, "sso-session.json");
  const synced: Array<{ dir: string; savedAt: string }> = [];
  class Recording extends SessionStore {
    protected override async syncParent(parent: string): Promise<void> {
      const state = await this.read();
      synced.push({
        dir: parent,
        savedAt: state.status === "ok" ? state.session.savedAt : "",
      });
      await super.syncParent(parent);
    }
  }
  const session: StoredSession = syntheticSession({
    savedAt: "2026-11-27T05:00:00.000Z",
  });
  await new Recording(path).save(session);
  assert.deepEqual(synced, [{ dir, savedAt: "2026-11-27T05:00:00.000Z" }]);
});

test("a directory fsync failure after the rename is 'saved, durability not confirmed': logged, not thrown", async (t) => {
  const errors = t.mock.method(console, "error", () => undefined);
  const dir = await tempDir(t);
  const path = join(dir, "sso-session.json");
  class FailingSync extends SessionStore {
    protected override async syncParent(): Promise<void> {
      throw Object.assign(new Error("synthetic I/O error"), { code: "EIO" });
    }
  }
  const store = new FailingSync(path);
  await store.save(syntheticSession({ refreshToken: "synthetic-refresh-9" }));
  const state = await store.read();
  assert.equal(state.status, "ok");
  assert.equal(
    state.status === "ok" && state.session.refreshToken,
    "synthetic-refresh-9",
  );
  assert.deepEqual(
    errors.mock.calls.map((call) => call.arguments),
    [
      [
        `bookorbit-mcp: saved the SSO session to ${path}, but could not flush its ` +
          "directory (EIO), so the save may not survive a power loss.",
      ],
    ],
  );
  assert.deepEqual(await readdir(dir), ["sso-session.json"], "no temporary file left");
});

test("syncDirectory opens the directory read-only, syncs and closes it", async () => {
  const calls: string[] = [];
  const handle = {
    sync: async () => void calls.push("sync"),
    close: async () => void calls.push("close"),
  } as unknown as FileHandle;
  await syncDirectory("/synthetic/dir", async (path, flags) => {
    calls.push(`open ${String(path)} ${flags}`);
    return handle;
  });
  assert.deepEqual(calls, ["open /synthetic/dir r", "sync", "close"]);
});

test("syncDirectory ignores platforms that refuse a directory fsync, but not other errors", async () => {
  const failing = (code: string, at: "open" | "sync") => {
    const error = Object.assign(new Error(code), { code });
    let closed = false;
    return {
      closed: () => closed,
      open: async () => {
        if (at === "open") throw error;
        return {
          sync: async () => {
            throw error;
          },
          close: async () => void (closed = true),
        } as unknown as FileHandle;
      },
    };
  };
  for (const code of ["EISDIR", "EPERM", "EINVAL"])
    for (const at of ["open", "sync"] as const) {
      const fake = failing(code, at);
      await syncDirectory("/synthetic/dir", fake.open);
      if (at === "sync") assert.ok(fake.closed(), "the handle is closed");
    }
  const eio = failing("EIO", "sync");
  await assert.rejects(syncDirectory("/synthetic/dir", eio.open), /EIO/);
  assert.ok(eio.closed());
});
