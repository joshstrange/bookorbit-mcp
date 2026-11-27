import { test } from "node:test";
import assert from "node:assert/strict";
import { json, recordingClient, tools } from "./helpers.js";

const destination = { libraryId: 7, libraryName: "Synthetic Library", folderId: 8 };
const live = { provider: "hardcover", providerId: "hc-1", title: "Synthetic One" };
const cached = {
  provider: "openLibrary",
  providerId: "OL1W",
  title: "Synthetic Two",
  cache: { fetchedAt: "2026-11-20T00:00:00.000Z", stale: true },
};
const available = {
  ownedBookId: null,
  existingRequestId: null,
  existingRequestStatus: null,
  alreadySubscribed: false,
};

function sse(...events: unknown[]) {
  return new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(""), {
    headers: { "content-type": "text/event-stream" },
  });
}
function upstream(path: string) {
  if (path === "/book-requests/default-destinations")
    return json({ ebook: destination, audiobook: destination, comic: destination });
  if (path.startsWith("/metadata-fetch/stream?")) return sse(live, cached);
  if (path === "/book-requests/availability") return json([available, available]);
  if (path.startsWith("/authors/metadata/search?"))
    return json([
      { provider: "hardcover", name: "Synthetic Author" },
      {
        provider: "openLibrary",
        name: "Synthetic Author",
        cache: { fetchedAt: "2026-11-20T00:00:00.000Z", stale: false },
      },
    ]);
  throw new Error(`unexpected ${path}`);
}
const params = (path: string) => new URLSearchParams(path.split("?")[1]);

test("fresh asks providers live and resultsPerProvider is forwarded only when set", async () => {
  const { client, requests } = recordingClient(upstream);
  const { call } = tools(client);
  await call("search_requestable_books", { query: "Synthetic" });
  await call("search_requestable_books", {
    query: "Synthetic",
    fresh: true,
    resultsPerProvider: 10,
    limit: 20,
  });
  await call("search_requestable_books", { query: "Synthetic", fresh: false });
  const streams = requests
    .filter((r) => r.path.startsWith("/metadata-fetch/stream?"))
    .map((r) => params(r.path));
  assert.equal(streams[0].get("cache"), null);
  assert.equal(streams[0].get("resultsPerProvider"), null);
  assert.equal(streams[1].get("cache"), "refresh");
  assert.equal(streams[1].get("resultsPerProvider"), "10");
  assert.equal(streams[2].get("cache"), null);
  await assert.rejects(() =>
    call("search_requestable_books", { query: "Synthetic", resultsPerProvider: 21 }),
  );
});

test("request search reports which candidates the metadata cache answered", async () => {
  const { client } = recordingClient(upstream);
  const { data } = await tools(client).call("search_requestable_books", {
    query: "Synthetic",
  });
  assert.equal(data.fresh, false);
  assert.equal(data.cacheHits, 1);
  assert.equal(data.results[0].cache, null);
  assert.deepEqual(data.results[1].cache, {
    fetchedAt: "2026-11-20T00:00:00.000Z",
    stale: true,
  });
});

test("a malformed cache marker does not drop the candidate", async () => {
  const { client } = recordingClient((path) =>
    path.startsWith("/metadata-fetch/stream?")
      ? sse({ ...cached, cache: { fetchedAt: 5 } })
      : path === "/book-requests/availability"
        ? json([available])
        : upstream(path),
  );
  const { data } = await tools(client).call("search_requestable_books", {
    query: "Synthetic",
  });
  assert.equal(data.count, 1);
  assert.equal(data.results[0].cache, null);
});

test("author metadata search takes fresh and counts cache hits", async () => {
  const { client, requests } = recordingClient(upstream);
  const { call } = tools(client);
  const { data } = await call("search_author_metadata", { q: "Synthetic", fresh: true });
  assert.equal(params(requests[0].path).get("cache"), "refresh");
  assert.equal(data.cacheHits, 1);
  assert.equal(data.candidates.length, 2);
  await call("search_author_metadata", { q: "Synthetic" });
  assert.equal(params(requests[1].path).get("cache"), null);
});
