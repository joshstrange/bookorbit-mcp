import { test } from "node:test";
import assert from "node:assert/strict";
import { isRetryableRequest } from "../src/bookorbit-client.js";
import { json, recordingClient, tools } from "./helpers.js";

const noContent = () => new Response(null, { status: 204 });
const PATH = "/books/bulk-set-rating";

test("set_rating posts de-duplicated bookIds and an explicit rating, null to clear", async () => {
  const { client, requests } = recordingClient(noContent);
  const { call } = tools(client);
  const { data } = await call("set_rating", { bookIds: [5, 6, 5, 6], rating: 4 });
  assert.deepEqual(requests[0], {
    method: "POST",
    path: PATH,
    body: { bookIds: [5, 6], rating: 4 },
  });
  assert.equal(data.httpStatus, 204);
  assert.deepEqual(data.bookIds, [5, 6]);
  assert.equal(data.rating, 4);
  assert.match(data.note, /locked/);
  assert.match(data.note, /get_book/);

  const cleared = await call("set_rating", { bookIds: [5], rating: null });
  assert.deepEqual(requests[1].body, { bookIds: [5], rating: null });
  assert.ok(Object.hasOwn(requests[1].body as object, "rating"));
  assert.equal(cleared.data.rating, null);
});

test("set_rating accepts only whole stars 1-5 or null, and at most 50 books", async () => {
  const { client, requests } = recordingClient(noContent);
  const { call } = tools(client);
  const ids = Array.from({ length: 51 }, (_, index) => index + 1);
  for (const args of [
    { bookIds: [1], rating: 0 },
    { bookIds: [1], rating: 6 },
    { bookIds: [1], rating: 3.5 },
    { bookIds: [1] },
    { bookIds: [], rating: 3 },
    { bookIds: ids, rating: 3 },
  ])
    await assert.rejects(call("set_rating", args), JSON.stringify(args));
  await assert.rejects(client.setRating({ bookIds: [1] } as never), /rating/);
  assert.equal(requests.length, 0);
});

test("a missing library_edit_metadata permission explains that ratings still need it", async () => {
  const { client, requests } = recordingClient(() =>
    json({ statusCode: 403, message: "Missing permission: library_edit_metadata" }, 403),
  );
  const { call } = tools(client);
  const out = await call("set_rating", { bookIds: [1], rating: 5 });
  assert.equal(out.result.isError, true);
  assert.match(out.text, /BookOrbit error \(403\) on \/books\/bulk-set-rating/);
  assert.match(out.text, /Hint: .*library_edit_metadata.*(per-user|personal)/);
  assert.equal(requests.length, 1);
});

test("set_rating is never retried and reports an unconfirmed outcome", async (t) => {
  t.mock.method(console, "error", () => undefined);
  assert.equal(isRetryableRequest("POST", PATH), false);
  for (const reply of [502, 503, 504, "network"] as const) {
    const { client, requests } = recordingClient(() => {
      if (reply === "network") throw new TypeError("connection lost");
      return json({ message: "gateway" }, reply);
    });
    const { call } = tools(client);
    const out = await call("set_rating", { bookIds: [1], rating: 2 });
    assert.equal(out.result.isError, true, String(reply));
    assert.match(out.text, /Could not confirm/, String(reply));
    assert.match(out.text, /get_book/, String(reply));
    assert.equal(requests.length, 1, String(reply));
  }
});

test("a 4xx on set_rating means nothing was written", async () => {
  const { client } = recordingClient(() =>
    json({ message: "One or more books were not found" }, 404),
  );
  const out = await tools(client).call("set_rating", { bookIds: [9], rating: 1 });
  assert.match(out.text, /Hint: .*bookId/);
  assert.match(out.text, /atomic.*no rating changed/);
});

test("set_rating is annotated as a destructive, idempotent, closed-world write", () => {
  const { configs } = tools(recordingClient(noContent).client);
  const config = configs.get("set_rating")!;
  assert.deepEqual(config.annotations, {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: false,
  });
  const description = config.description ?? "";
  assert.match(description, /^WRITE:/);
  assert.match(description, /library_edit_metadata/);
  assert.match(description, /locked/);
  assert.match(description, /skipped/);
  assert.match(description, /null clears/);
});
