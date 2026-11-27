import { test } from "node:test";
import assert from "node:assert/strict";
import { json, recordingClient, tools } from "./helpers.js";

const item = {
  id: 55,
  userId: 3,
  requesterUsername: "synthetic-reader",
  requesterName: "Synthetic Reader",
  title: "Synthetic Title",
  subtitle: null,
  authors: ["Synthetic Author"],
  seriesName: "Synthetic Series",
  seriesIndex: 2,
  isbn10: null,
  isbn13: "9780000000002",
  publishedYear: 2020,
  language: "en",
  coverUrl: null,
  providerKey: "hardcover",
  providerId: "hc-1",
  metadataSources: [],
  mediaKind: "ebook",
  status: "needs_review",
  preferredFormats: ["epub"],
  note: null,
  targetLibraryId: 1,
  targetLibraryName: "Synthetic Library",
  targetFolderId: null,
  decidedByUserId: 1,
  decidedByUsername: "synthetic-admin",
  decidedByName: "Synthetic Admin",
  decidedAt: "2026-11-02T00:00:00.000Z",
  decisionNote: null,
  matchedBookId: null,
  bookDockFileId: null,
  selfServe: false,
  fulfillerUserId: null,
  statusReason: "edition_mismatch",
  failureCode: null,
  failureMeta: null,
  subscribers: [{ userId: 4, username: "synthetic-friend", name: "Friend" }],
  download: {
    id: 1,
    requestId: 55,
    status: "needs_review",
    progressPercent: 100,
    releaseTitle: "synthetic release",
    errorMessage: null,
  },
  dismissed: false,
  companionRequestId: null,
  targetBookId: null,
  createdAt: "2026-11-01T00:00:00.000Z",
  updatedAt: "2026-11-03T00:00:00.000Z",
};
const viewCounts = {
  active: 5,
  needs_action: 2,
  in_progress: 1,
  finished: 2,
  closed: 0,
  hidden: 1,
  awaitingManualPick: 0,
};

function upstream(path: string) {
  const route = path.split("?")[0];
  if (route === "/book-requests") return json({ items: [item], total: 30 });
  if (route === "/book-requests/view-counts") return json(viewCounts);
  if (route === "/book-requests/55") return json(item);
  if (route === "/book-requests/404")
    return json({ statusCode: 404, message: "Book request not found" }, 404);
  throw new Error(`unexpected ${path}`);
}

test("my requests use one-based pages, the limit parameter and never send requesterUserId", async () => {
  const { client, requests } = recordingClient(upstream);
  const page = await client.listMyBookRequests({
    page: 2,
    pageSize: 10,
    view: "needs_action",
    q: "synthetic",
    status: "pending",
    mediaKind: "ebook",
    sortBy: "createdAt",
    sortDir: "desc",
    requesterUserId: 9,
  } as never);
  assert.equal(page.page, 2);
  assert.equal(page.pageSize, 10);
  assert.equal(page.total, 30);
  assert.equal(page.items[0].status, "needs_review");
  await client.getBookRequestViewCounts({ q: "synthetic", status: "pending" });
  assert.equal((await client.getBookRequest(55)).id, 55);
  assert.deepEqual(
    requests.map((r) => r.path),
    [
      "/book-requests?page=2&limit=10&view=needs_action&q=synthetic&status=pending&mediaKind=ebook&sortBy=createdAt&sortDir=desc",
      "/book-requests/view-counts?q=synthetic&status=pending",
      "/book-requests/55",
    ],
  );
  assert.ok(requests.every((r) => !r.path.includes("requesterUserId")));
  await assert.rejects(client.listMyBookRequests({ pageSize: 101 }), /pageSize/);
});

test("request items accept unknown status, reason and media values but reject malformed ones", async () => {
  const novel = recordingClient(() =>
    json({
      items: [
        { ...item, status: "on_hold", statusReason: "future_reason", mediaKind: "comic" },
      ],
      total: 1,
    }),
  );
  assert.equal((await novel.client.listMyBookRequests()).items[0].status, "on_hold");
  const bad = recordingClient(() => json({ items: [{ ...item, id: "x" }], total: 1 }));
  await assert.rejects(bad.client.listMyBookRequests(), /id/);
});

test("list_my_book_requests returns trimmed requests with per-view counts", async () => {
  const { client, requests } = recordingClient(upstream);
  const { call, configs } = tools(client);
  const { data } = await call("list_my_book_requests", { view: "in_progress", q: "syn" });
  assert.deepEqual(requests.map((r) => r.path).sort(), [
    "/book-requests/view-counts?q=syn",
    "/book-requests?page=1&limit=25&view=in_progress&q=syn",
  ]);
  assert.equal(data.total, 30);
  assert.equal(data.page, 1);
  assert.equal(data.pageSize, 25);
  assert.equal(data.hasMore, true);
  assert.deepEqual(data.viewCounts, viewCounts);
  const request = data.requests[0];
  assert.equal(request.requestId, 55);
  assert.equal(request.status, "needs_review");
  assert.equal(request.statusReason, "edition_mismatch");
  assert.equal(request.seriesIndex, 2);
  assert.equal(request.subscriberCount, 1);
  assert.deepEqual(request.download, {
    status: "needs_review",
    progressPercent: 100,
    errorMessage: null,
  });
  assert.equal(request.subscribers, undefined);
  assert.equal(request.coverUrl, undefined);
  assert.equal(request.decidedByUsername, undefined);
  await assert.rejects(() => call("list_my_book_requests", { view: "everything" }));
  const description = configs.get("list_my_book_requests")!.description ?? "";
  assert.match(description, /subscribe/);
  assert.equal(
    configs.get("list_my_book_requests")!.inputSchema.requesterUserId,
    undefined,
  );
});

test("get_book_request returns one request and points a 404 at the list", async () => {
  const { client } = recordingClient(upstream);
  const { call, configs } = tools(client);
  const { data } = await call("get_book_request", { requestId: 55 });
  assert.equal(data.requestId, 55);
  assert.equal(data.title, "Synthetic Title");
  const missing = await call("get_book_request", { requestId: 404 });
  assert.equal(missing.result.isError, true);
  assert.match(missing.text, /Hint: .*list_my_book_requests/);
  for (const name of ["list_my_book_requests", "get_book_request"]) {
    assert.equal(configs.get(name)!.annotations?.readOnlyHint, true, name);
    assert.equal(configs.get(name)!.annotations?.openWorldHint, false, name);
  }
});
