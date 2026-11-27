import { test } from "node:test";
import assert from "node:assert/strict";
import { isRetryableRequest } from "../src/bookorbit-client.js";
import { json, recordingClient, tools } from "./helpers.js";

const facets = {
  total: 42,
  libraryTotal: 300,
  formats: [
    { format: "epub", count: 40 },
    { format: "epub:plain", count: 38 },
    { format: "pdf", count: 3 },
  ],
};
const filter = {
  type: "group",
  join: "AND",
  rules: [{ type: "rule", field: "format", operator: "includesAny", value: ["epub"] }],
};

test("library facets POST only the query and filter", async () => {
  const { client, requests } = recordingClient(() => json(facets, 201));
  assert.deepEqual(await client.getLibraryFacets(3, { q: "syn", filter }), facets);
  await client.getLibraryFacets(3);
  assert.deepEqual(requests, [
    { method: "POST", path: "/libraries/3/books/facets", body: { q: "syn", filter } },
    { method: "POST", path: "/libraries/3/books/facets", body: {} },
  ]);
  await assert.rejects(
    client.getLibraryFacets(3, { filter: { type: "group", join: "XOR", rules: [] } }),
  );
  await assert.rejects(client.getLibraryFacets(0), /libraryId/);
  assert.equal(requests.length, 2);
  const bad = recordingClient(() => json({ ...facets, formats: [{ format: "epub" }] }));
  await assert.rejects(bad.client.getLibraryFacets(3), /count/);
});

test("the facets POST is read-only and retried like the other query POSTs", async () => {
  assert.equal(isRetryableRequest("POST", "/libraries/3/books/facets"), true);
  assert.equal(isRetryableRequest("POST", "/libraries/3/books"), false);
  let calls = 0;
  const { client } = recordingClient(() =>
    ++calls === 1 ? json({}, 503) : json(facets),
  );
  assert.equal((await client.getLibraryFacets(3)).total, 42);
  assert.equal(calls, 2);
});

test("get_library_facets returns bounded per-format counts", async () => {
  const { client, requests } = recordingClient(() => json(facets, 201));
  const { call, configs } = tools(client);
  const { data } = await call("get_library_facets", { libraryId: 3, filter });
  assert.deepEqual(requests[0].body, { filter });
  assert.deepEqual(data, { libraryId: 3, ...facets });
  const config = configs.get("get_library_facets")!;
  assert.equal(config.annotations?.readOnlyHint, true);
  assert.match(config.description ?? "", /books, not cards/);
  await assert.rejects(() =>
    call("get_library_facets", { libraryId: 3, filter: { type: "group", rules: [] } }),
  );
});
