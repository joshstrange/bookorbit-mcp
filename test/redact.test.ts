import { test } from "node:test";
import assert from "node:assert/strict";
import { redactCredentials, redactNetworkMessage } from "../src/redact.js";
import { errorText } from "../src/tool-utils.js";
import { BookOrbitClient } from "../src/bookorbit-client.js";
import { tools } from "./helpers.js";

function within(ms: number, fn: () => unknown): void {
  const start = performance.now();
  fn();
  const elapsed = performance.now() - start;
  assert.ok(elapsed < ms, `took ${elapsed.toFixed(0)} ms (limit ${ms} ms)`);
}

test("redaction stays fast on a 1 MiB message full of quotes and header-error text", () => {
  const mib = 1024 * 1024;
  for (const unit of [
    '"',
    ': "a',
    'is an invalid header value ": "',
    "Bearer ",
    "Headers.set: ",
  ]) {
    const hostile = unit.repeat(Math.ceil(mib / unit.length));
    within(1000, () => redactCredentials(hostile));
    within(1000, () => redactNetworkMessage(hostile));
    within(1000, () => errorText(new Error(hostile)));
  }
});

test("an invalid-header error never shows the quoted value, even with quotes inside it", () => {
  for (const message of [
    'Headers.set: "Bearer abc\ndef" is an invalid header value.',
    'Headers.append: "Bearer ab"c\ndef" is an invalid header value.',
    'Headers.set: "x\ny" is an invalid header name.',
  ]) {
    const out = redactCredentials(message);
    assert.doesNotMatch(out, /abc|def|ab"c|x\ny/, out);
    assert.match(out, /header (value|name) was invalid/);
  }
});

test("a very long error message is shortened before it reaches tool text", () => {
  const out = errorText(new Error("x".repeat(100_000)));
  assert.ok(out.length < 10_000, `length ${out.length}`);
  assert.match(out, /truncated/);
});

test("Bearer and Basic redact one credential-shaped word, not the rest of the message", () => {
  assert.equal(
    redactCredentials("Chapter 3 Basic Training could not be placed: quote not found"),
    "Chapter 3 Basic Training could not be placed: quote not found",
  );
  assert.equal(
    redactCredentials(
      "sent Authorization: Bearer abcdefghijklmnop0123 then failed: reason here",
    ),
    "sent Authorization: Bearer [redacted] then failed: reason here",
  );
  assert.equal(
    redactCredentials("Basic dXNlcjpwYXNzd29yZA== rejected"),
    "Basic [redacted] rejected",
  );
});

test("a credential the client refuses to send makes a write report not sent", async () => {
  const client = new BookOrbitClient({
    baseUrl: "https://bookorbit.invalid",
    token: "synthetic\ntoken-value",
    retryDelayMs: 0,
    fetchImpl: (async () => {
      throw new Error("must not be called");
    }) as typeof fetch,
  });
  const { call } = tools(client);
  const out = await call("set_rating", { bookIds: [1], rating: 3 });
  assert.equal(out.result.isError, true);
  assert.match(out.text, /not sent/i);
  assert.doesNotMatch(out.text, /may or may not|Could not confirm/);
  assert.doesNotMatch(out.text, /token-value/);
});
