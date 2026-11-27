import { test } from "node:test";
import assert from "node:assert/strict";
import { json, recordingClient, tools } from "./helpers.js";

const entry = (fileId: number, percentage = 0) => ({
  fileId,
  percentage,
  updatedAt: percentage ? "2026-11-20T12:00:00.000Z" : null,
  text: {
    cfi: percentage ? "epubcfi(/6/8!/4/2/1:0)" : null,
    page: null,
    updatedAt: null,
  },
  narration: {
    seconds: null,
    fragment: null,
    sectionIndex: null,
    percentage: null,
    updatedAt: null,
  },
  kobo: { source: null, type: null, value: null, contentPercent: null },
  koreader: null,
});

function upstream(path: string) {
  const query = new URLSearchParams(path.split("?")[1]);
  if (query.get("fileId") === "404")
    return json({ statusCode: 404, message: "No file with id 404" }, 404);
  if (query.get("fileId"))
    return json({ items: [entry(Number(query.get("fileId")), 37.5)] });
  return json({
    items: Array.from({ length: 30 }, (_, i) => entry(500 + i, i === 0 ? 37.5 : 0)),
  });
}

test("grouped progress sends exactly one of bookId or fileId", async () => {
  const { client, requests } = recordingClient(upstream);
  assert.equal((await client.listReadingProgress({ bookId: 3 })).items.length, 30);
  assert.equal(
    (await client.listReadingProgress({ fileId: 501 })).items[0].percentage,
    37.5,
  );
  assert.deepEqual(
    requests.map((r) => r.path),
    ["/reading-progress?bookId=3", "/reading-progress?fileId=501"],
  );
  await assert.rejects(client.listReadingProgress({}), /exactly one/);
  await assert.rejects(
    client.listReadingProgress({ bookId: 3, fileId: 501 }),
    /exactly one/,
  );
  assert.equal(requests.length, 2);
  const bad = recordingClient(() =>
    json({ items: [{ ...entry(1), percentage: "half" }] }),
  );
  await assert.rejects(bad.client.listReadingProgress({ bookId: 3 }), /percentage/);
});

test("list_reading_progress pages every file and labels percentages as 0-100", async () => {
  const { client } = recordingClient(upstream);
  const { call, configs } = tools(client);
  const first = (await call("list_reading_progress", { bookId: 3 })).data;
  assert.equal(first.bookId, 3);
  assert.equal(first.total, 30);
  assert.equal(first.page, 1);
  assert.equal(first.pageSize, 25);
  assert.equal(first.files.length, 25);
  assert.deepEqual(first.files[0], { ...entry(500, 37.5) });
  const second = (await call("list_reading_progress", { bookId: 3, page: 2 })).data;
  assert.equal(second.files.length, 5);
  assert.equal(second.files[0].fileId, 525);
  const one = (await call("list_reading_progress", { fileId: 501 })).data;
  assert.equal(one.fileId, 501);
  assert.equal(one.files[0].percentage, 37.5);
  const description = configs.get("list_reading_progress")!.description ?? "";
  assert.match(description, /0-100/);
  assert.match(description, /get_reading_progress/);
  const neither = await call("list_reading_progress", {});
  assert.equal(neither.result.isError, true);
  assert.match(neither.text, /exactly one/);
  const missing = await call("list_reading_progress", { fileId: 404 });
  assert.match(missing.text, /Hint: .*get_book/);
  assert.equal(configs.get("list_reading_progress")!.annotations?.readOnlyHint, true);
  assert.match(configs.get("get_reading_progress")!.description ?? "", /0-100/);
});
