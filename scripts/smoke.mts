/** Read-only v3.14.0 API compatibility smoke. Logs statuses, never library data/text. */
import { existsSync } from "node:fs";
import { BookOrbitClient } from "../src/bookorbit-client.js";
import { loadConfig } from "../src/config.js";
import { LIBRARY_STAT_KINDS, USER_STAT_KINDS } from "../src/types.js";

if (existsSync(".env")) process.loadEnvFile?.(".env");
const api = new BookOrbitClient(loadConfig().client);
async function check<T>(name: string, fn: () => Promise<T>): Promise<T> {
  const result = await fn();
  console.log(`${name}: OK`);
  return result;
}

await check("native-auth-and-identity", () => api.getCacheNamespace());
await check("search", () => api.searchLibrary("book", { limit: 1 }));
await check("shelf", () => api.getBookShelf("recently-added", { limit: 1 }));
await check("annotations", () => api.listAnnotations({ pageSize: 1 }));
await check("custom-fields", () => api.listCustomMetadataFields());
await check("currently-reading", () => api.listCurrentlyReading());
await check("library-overview", () => api.getLibraryOverview());
for (const kind of LIBRARY_STAT_KINDS)
  await check(kind, () => api.getLibraryStatistic(kind));
const statInputs = {
  "reading-day": { day: new Date().toISOString().slice(0, 10) },
  "stopped-books": { stage: "before-25" },
} as const;
for (const kind of USER_STAT_KINDS)
  await check(kind, () =>
    api.getUserStatistic(kind, statInputs[kind as keyof typeof statInputs]),
  );
await check("reading-history", () => api.getReadingHistory({ pageSize: 1 }));
await check("reading-history-summary", () => api.getReadingHistorySummary());
const timeline = await check("reading-timeline", () =>
  api.getReadingTimeline({ limit: 1 }),
);
if (timeline.days.length)
  await check("reading-timeline-day", () =>
    api.getReadingTimelineDay(timeline.days[0].day),
  );
const books = await check("epub-query", () =>
  api.queryBooks({
    filter: {
      type: "group",
      join: "AND",
      rules: [
        { type: "rule", field: "format", operator: "includesAny", value: ["epub"] },
      ],
    },
    sort: [{ field: "fileSize", dir: "asc" }],
    size: 1,
  }),
);
if (books.items.length) {
  const bookId = books.items[0].id;
  const detail = await check("book-detail", () => api.getBook(bookId));
  const file = detail.files.find((file) => file.format === "epub");
  if (!file) throw new Error("EPUB query returned a book with no attached EPUB.");
  const info = await check("epub-info", () => api.getEpubInfo(bookId, file.id));
  const spine = info.spine.find((item) => item.mediaType === "application/xhtml+xml");
  if (spine)
    await check("epub-xhtml", () => api.getEpubFile(bookId, spine.href, file.id));
  await check("book-annotations", () => api.getAnnotations(bookId, { pageSize: 1 }));
  await check("bookmarks", () => api.getBookmarks(bookId));
  await check("reading-attempts", () => api.getReadingAttempts(bookId, { pageSize: 1 }));
  await check("reading-sessions", () => api.getReadingSessions(bookId, { pageSize: 1 }));
} else {
  console.log("EPUB content checks: skipped (no accessible primary EPUB)");
}
console.log("API compatibility smoke passed.");
