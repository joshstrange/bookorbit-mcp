import { test } from "node:test";
import assert from "node:assert/strict";
import { isRetryableRequest } from "../src/bookorbit-client.js";
import { json, recordingClient, tools } from "./helpers.js";

const collection = {
  id: 42,
  userId: 7,
  name: "Summer reading",
  icon: "FolderOpen",
  description: "Beach picks",
  isPublic: false,
  isOwner: true,
  coverAspectRatio: "2/3",
  syncToKobo: false,
  displayOrder: 0,
  bookCount: 3,
  createdAt: "2026-11-27T12:00:00.000Z",
  updatedAt: "2026-11-27T12:00:00.000Z",
};
const shaped = {
  collectionId: 42,
  name: "Summer reading",
  icon: "FolderOpen",
  description: "Beach picks",
  isPublic: false,
  isOwner: true,
  bookCount: 3,
  coverAspectRatio: "2/3",
  syncToKobo: false,
  displayOrder: 0,
  createdAt: "2026-11-27T12:00:00.000Z",
  updatedAt: "2026-11-27T12:00:00.000Z",
};
const noContent = () => new Response(null, { status: 204 });

const WRITES: Array<[string, Record<string, unknown>, string, string]> = [
  ["create_collection", { name: "Summer reading" }, "POST", "/collections"],
  ["update_collection", { collectionId: 42, isPublic: true }, "PATCH", "/collections/42"],
  ["delete_collection", { collectionId: 42 }, "DELETE", "/collections/42"],
  [
    "add_books_to_collection",
    { collectionId: 42, bookIds: [1] },
    "POST",
    "/collections/42/books",
  ],
  [
    "remove_books_from_collection",
    { collectionId: 42, bookIds: [1] },
    "DELETE",
    "/collections/42/books",
  ],
];

test("create_collection posts a trimmed name, a default icon and optional fields", async () => {
  const { client, requests } = recordingClient(() => json(collection, 201));
  const { call } = tools(client);
  const { data } = await call("create_collection", {
    name: "  Summer reading ",
    description: "Beach picks",
    isPublic: false,
  });
  assert.deepEqual(requests[0], {
    method: "POST",
    path: "/collections",
    body: {
      name: "Summer reading",
      icon: "FolderOpen",
      description: "Beach picks",
      isPublic: false,
    },
  });
  assert.deepEqual(data, { httpStatus: 201, collection: shaped });

  await call("create_collection", { name: "Sci-fi", icon: "custom:rocket-ship" });
  assert.deepEqual(requests[1].body, { name: "Sci-fi", icon: "custom:rocket-ship" });
});

test("create_collection validates its input before sending", async () => {
  const { client, requests } = recordingClient(() => json(collection, 201));
  const { call } = tools(client);
  for (const args of [
    { name: "" },
    { name: "   " },
    { name: "x".repeat(256) },
    { name: "Ok", icon: "custom:Bad_Icon" },
    { name: "Ok", icon: "x".repeat(101) },
    { name: "Ok", description: "x".repeat(1001) },
  ])
    await assert.rejects(call("create_collection", args), JSON.stringify(args));
  assert.equal(requests.length, 0);
});

test("a duplicate collection name is a 409 with a hint, sent once", async () => {
  const { client, requests } = recordingClient(() =>
    json({ statusCode: 409, message: "A collection with this name already exists" }, 409),
  );
  const out = await tools(client).call("create_collection", { name: "Summer reading" });
  assert.equal(out.result.isError, true);
  assert.match(out.text, /BookOrbit error \(409\) on \/collections/);
  assert.match(out.text, /Hint: .*exact.*name.*list_collections/);
  assert.equal(requests.length, 1);
});

test("an unexpected create response is reported without hiding that it was accepted", async () => {
  const { client } = recordingClient(() => json({ ok: true }, 201));
  const out = await tools(client).call("create_collection", { name: "Summer reading" });
  assert.equal(out.result.isError, true);
  assert.match(out.text, /accepted.*unexpected response.*list_collections/);
});

test("update_collection sends only the given fields and refuses an empty update", async () => {
  const { client, requests } = recordingClient(() =>
    json({ ...collection, description: null }),
  );
  const { call } = tools(client);
  const { data } = await call("update_collection", {
    collectionId: 42,
    description: null,
    name: "Summer 2026",
  });
  assert.deepEqual(requests[0], {
    method: "PATCH",
    path: "/collections/42",
    body: { name: "Summer 2026", description: null },
  });
  assert.equal(data.httpStatus, 200);
  assert.equal(data.collection.description, null);

  const empty = await call("update_collection", { collectionId: 42 });
  assert.equal(empty.result.isError, true);
  assert.match(empty.text, /at least one/);
  await assert.rejects(call("update_collection", { collectionId: 42, name: null }));
  await assert.rejects(call("update_collection", { collectionId: 42, isPublic: null }));
  assert.equal(requests.length, 1);
});

test("delete_collection reports a 404 as not found or already deleted", async () => {
  const deleted = recordingClient(noContent);
  const ok = await tools(deleted.client).call("delete_collection", { collectionId: 42 });
  assert.deepEqual(deleted.requests, [{ method: "DELETE", path: "/collections/42" }]);
  assert.deepEqual(ok.data, { httpStatus: 204, collectionId: 42, deleted: true });

  const gone = recordingClient(() =>
    json({ statusCode: 404, message: "Collection not found" }, 404),
  );
  const out = await tools(gone.client).call("delete_collection", { collectionId: 42 });
  assert.equal(out.result.isError, true);
  assert.match(
    out.text,
    /BookOrbit error \(404\) on \/collections\/42: Collection not found/,
  );
  assert.match(out.text, /not found or already deleted/);
  assert.equal(gone.requests.length, 1);
});

test("another user's collection is read-only and the 403 says so", async () => {
  const { client } = recordingClient(() =>
    json({ statusCode: 403, message: "Cannot modify this collection" }, 403),
  );
  const { call } = tools(client);
  for (const [name, args] of WRITES.slice(1)) {
    const out = await call(name, args);
    assert.equal(out.result.isError, true, name);
    assert.match(out.text, /Hint: .*owner.*public.*read-only/, name);
  }
});

test("add and remove send de-duplicated bookIds as JSON and return the updated collection", async () => {
  const headers: Array<string | null> = [];
  const { client, requests } = recordingClient((_path, init) => {
    headers.push(new Headers(init.headers).get("content-type"));
    return init.method === "POST"
      ? json(collection, 201)
      : json({ ...collection, bookCount: 1 });
  });
  const { call } = tools(client);
  const added = await call("add_books_to_collection", {
    collectionId: 42,
    bookIds: [101, 102, 101, 103],
  });
  const removed = await call("remove_books_from_collection", {
    collectionId: 42,
    bookIds: [102, 103, 103],
  });
  assert.deepEqual(requests, [
    { method: "POST", path: "/collections/42/books", body: { bookIds: [101, 102, 103] } },
    { method: "DELETE", path: "/collections/42/books", body: { bookIds: [102, 103] } },
  ]);
  assert.deepEqual(headers, ["application/json", "application/json"]);
  assert.equal(added.data.httpStatus, 201);
  assert.deepEqual(added.data.bookIds, [101, 102, 103]);
  assert.deepEqual(added.data.collection, shaped);
  assert.match(added.data.note, /does not say which/);
  assert.equal(removed.data.httpStatus, 200);
  assert.equal(removed.data.collection.bookCount, 1);

  const ids = Array.from({ length: 51 }, (_, index) => index + 1);
  for (const name of ["add_books_to_collection", "remove_books_from_collection"]) {
    await assert.rejects(call(name, { collectionId: 42, bookIds: ids }));
    await assert.rejects(call(name, { collectionId: 42, bookIds: [] }));
    await assert.rejects(call(name, { collectionId: 0, bookIds: [1] }));
  }
  assert.equal(requests.length, 2);
});

test("an unknown book in add or remove gets the book-id hint, not the collection one", async () => {
  const { client } = recordingClient(() =>
    json({ statusCode: 404, message: "One or more books were not found" }, 404),
  );
  const out = await tools(client).call("add_books_to_collection", {
    collectionId: 42,
    bookIds: [999],
  });
  assert.match(out.text, /Hint: .*bookId/);
  assert.doesNotMatch(out.text, /already deleted/);
});

test("collection writes are never retried and report an unconfirmed outcome", async (t) => {
  t.mock.method(console, "error", () => undefined);
  for (const [, , method, path] of WRITES)
    assert.equal(isRetryableRequest(method, path), false, `${method} ${path}`);
  for (const [name, args] of WRITES)
    for (const reply of [502, 503, 504, "network"] as const) {
      const { client, requests } = recordingClient(() => {
        if (reply === "network") throw new TypeError("connection lost");
        return json({ message: "gateway" }, reply);
      });
      const out = await tools(client).call(name, args);
      assert.equal(out.result.isError, true, `${name} ${reply}`);
      assert.match(out.text, /Could not confirm/, `${name} ${reply}`);
      assert.match(out.text, /list_collections|get_collection/, `${name} ${reply}`);
      assert.equal(requests.length, 1, `${name} ${reply}`);
    }
});

test("collection writes carry their annotations and WRITE descriptions", () => {
  const { configs } = tools(recordingClient(noContent).client);
  const expected: Record<string, [boolean, boolean]> = {
    create_collection: [false, false],
    update_collection: [true, true],
    delete_collection: [true, true],
    add_books_to_collection: [false, true],
    remove_books_from_collection: [true, true],
  };
  for (const [name, [destructiveHint, idempotentHint]] of Object.entries(expected)) {
    const config = configs.get(name)!;
    assert.deepEqual(
      config.annotations,
      { readOnlyHint: false, destructiveHint, idempotentHint, openWorldHint: false },
      name,
    );
    assert.match(config.description ?? "", /^WRITE:/, name);
    assert.match(config.description ?? "", /owner/, name);
  }
});
