import { z } from "zod";
import { isDateKey } from "./query-schema.js";

export const positiveId = z.number().int().positive();
const direction = z.enum(["asc", "desc"]).optional();
export const dateInput = z
  .union([
    z.string().datetime({ offset: true }),
    z.string().refine(isDateKey, "Use a valid YYYY-MM-DD calendar date"),
  ])
  .optional();
const csvList = (limit: number) =>
  z
    .array(z.string().min(1))
    .min(1)
    .refine(
      (values) => values.join(",").length <= limit,
      `Comma-separated values must fit within ${limit} characters`,
    )
    .optional();
export const pageInputShape = {
  page: z.number().int().positive().default(1),
  pageSize: z.number().int().min(1).max(100).default(25),
};
const collapseLinked = z
  .boolean()
  .optional()
  .describe("Fold linked editions into one card; bookTotal then counts the books.");
const browseShape = {
  page: z.number().int().positive().default(1),
  size: z.number().int().min(1).max(100).default(25),
};
const annotationFilters = {
  ...pageInputShape,
  search: z.string().max(200).optional(),
  chapter: z.string().max(500).optional(),
  dateFrom: dateInput,
  dateTo: dateInput,
  hasNote: z.boolean().optional(),
  needsReview: z.boolean().optional(),
  sortDir: direction,
};
export const annotationHubInputShape = {
  ...annotationFilters,
  bookId: positiveId.optional(),
  colors: csvList(300),
  styles: csvList(100),
  origins: csvList(60),
  status: z.enum(["active", "trashed"]).optional(),
  sortBy: z.enum(["createdAt", "book", "color", "origin"]).optional(),
};
export const bookAnnotationInputShape = {
  ...annotationFilters,
  colors: csvList(500),
  bookFileId: positiveId.optional(),
  sortBy: z.enum(["position", "createdAt"]).optional(),
};
export const annotatedBooksInputShape = {
  q: z.string().trim().max(200).optional(),
  limit: z.number().int().min(1).max(50).default(20),
  status: z.enum(["active", "trashed"]).optional(),
  selectedId: positiveId.optional(),
};
export const seriesInputShape = {
  ...browseShape,
  q: z.string().trim().max(500).optional(),
  libraryId: positiveId.optional(),
  sort: z
    .enum(["relevance", "name", "bookCount", "lastAddedAt", "readProgress"])
    .optional(),
  order: direction,
  completionStatus: z
    .enum(["not_started", "in_progress", "complete", "has_gaps"])
    .optional(),
  author: z.string().trim().max(500).optional(),
};
export const seriesBooksInputShape = {
  ...browseShape,
  libraryId: positiveId.optional(),
  sort: z.enum(["seriesIndex", "title", "addedAt"]).optional(),
  order: direction,
  unit: z
    .enum(["volume", "chapter"])
    .optional()
    .describe(
      "volume: volumes and unclassified books. chapter: chapters and issues. Omit for all.",
    ),
  collapseLinked,
};
export const authorInputShape = {
  ...browseShape,
  q: z.string().trim().max(500).optional(),
  libraryId: positiveId.optional(),
  sort: z
    .enum(["relevance", "name", "sortName", "bookCount", "lastAddedAt", "lastEnrichedAt"])
    .optional(),
  order: direction,
  hasPhoto: z.boolean().optional(),
  hasSortName: z.boolean().optional(),
  addedWithinDays: z.number().int().min(1).max(365).optional(),
  minBookCount: z.number().int().min(1).optional(),
};
export const authorBooksInputShape = {
  ...browseShape,
  libraryId: positiveId.optional(),
  sort: z.enum(["title", "publishedYear", "addedAt"]).optional(),
  order: direction,
  collapseSeries: z.boolean().optional(),
  collapseLinked,
};
export const sessionInputShape = {
  ...pageInputShape,
  dateFrom: dateInput,
  dateTo: dateInput,
  format: z.string().max(20).optional(),
  sortBy: z
    .enum(["startedAt", "durationSeconds", "progressDelta", "endProgress"])
    .optional(),
  sortDir: direction,
};
