import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

/** The built login entry points, offline: usage, and a missing BOOKORBIT_URL. */
const root = fileURLToPath(new URL("../../", import.meta.url));
const run = promisify(execFile);

async function cli(args: string[], env: Record<string, string> = {}) {
  const sandbox = await mkdtemp(join(tmpdir(), "bookorbit-login-cli-"));
  try {
    return await run(process.execPath, args, {
      cwd: sandbox,
      env: { PATH: process.env.PATH ?? "", HOME: sandbox, ...env },
      timeout: 10_000,
    }).then(
      ({ stdout, stderr }) => ({ code: 0, stdout, stderr }),
      (error: { code: number; stdout: string; stderr: string }) => error,
    );
  } finally {
    await rm(sandbox, { recursive: true, force: true });
  }
}

for (const entry of [["dist/server.js", "login"], ["dist/login.js"]]) {
  test(`${entry.join(" ")} --help prints the usage on stderr`, async () => {
    assert.ok(existsSync(join(root, entry[0])), "run npm run build first");
    const result = await cli([join(root, entry[0]), ...entry.slice(1), "--help"]);
    assert.equal(result.code, 0);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /^Usage: bookorbit-mcp login/);
  });
}

test("login without BOOKORBIT_URL fails with exit code 1", async () => {
  const result = await cli([join(root, "dist/login.js")]);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /bookorbit-mcp login: BOOKORBIT_URL is required/);
});
