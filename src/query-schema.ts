import { z } from "zod";

/** Public query vocabulary audited against BookOrbit v3.2.0 query.ts and query validators. */
const fieldOperators: Record<string, readonly string[]> = {
  title: [
    "contains",
    "notContains",
    "startsWith",
    "endsWith",
    "eq",
    "notEq",
    "isEmpty",
    "isNotEmpty",
  ],
  publisher: [
    "contains",
    "notContains",
    "eq",
    "notEq",
    "includesAny",
    "excludesAll",
    "isEmpty",
    "isNotEmpty",
  ],
  language: ["eq", "notEq", "includesAny", "excludesAll", "isEmpty", "isNotEmpty"],
  series: [
    "contains",
    "notContains",
    "eq",
    "notEq",
    "includesAny",
    "excludesAll",
    "isEmpty",
    "isNotEmpty",
  ],
  author: ["includesAny", "includesAll", "excludesAll", "isEmpty", "isNotEmpty"],
  genre: ["includesAny", "includesAll", "excludesAll", "isEmpty", "isNotEmpty"],
  tag: ["includesAny", "includesAll", "excludesAll", "isEmpty", "isNotEmpty"],
  collection: ["includesAny", "excludesAll", "isEmpty", "isNotEmpty"],
  library: ["includesAny", "excludesAll"],
  format: ["includesAny", "excludesAll"],
  fileSize: ["eq", "notEq", "gt", "gte", "lt", "lte", "between", "isEmpty", "isNotEmpty"],
  publishedDate: ["before", "after", "between", "withinLast", "isEmpty", "isNotEmpty"],
  publishedYear: [
    "eq",
    "notEq",
    "gt",
    "gte",
    "lt",
    "lte",
    "between",
    "isEmpty",
    "isNotEmpty",
  ],
  seriesIndex: [
    "eq",
    "notEq",
    "gt",
    "gte",
    "lt",
    "lte",
    "between",
    "isEmpty",
    "isNotEmpty",
  ],
  pageCount: ["gt", "gte", "lt", "lte", "between", "isEmpty", "isNotEmpty"],
  addedAt: ["before", "after", "between", "withinLast"],
  startedAt: ["before", "after", "between", "withinLast", "isEmpty", "isNotEmpty"],
  finishedAt: ["before", "after", "between", "withinLast", "isEmpty", "isNotEmpty"],
  fileAvailability: ["isMissing", "isPresent"],
  rating: ["eq", "gt", "gte", "lt", "lte", "isEmpty", "isNotEmpty"],
  communityRating: [
    "eq",
    "notEq",
    "gt",
    "gte",
    "lt",
    "lte",
    "between",
    "isEmpty",
    "isNotEmpty",
  ],
  communityRatingCount: [
    "eq",
    "notEq",
    "gt",
    "gte",
    "lt",
    "lte",
    "between",
    "isEmpty",
    "isNotEmpty",
  ],
  readProgress: ["isUnread", "isInProgress", "isFinished"],
  readStatus: ["includesAny", "excludesAll", "isEmpty", "isNotEmpty"],
  description: ["isEmpty", "isNotEmpty"],
  isbn: ["isEmpty", "isNotEmpty", "eq"],
  metadataScore: ["gt", "gte", "lt", "lte", "between", "isEmpty", "isNotEmpty"],
  cover: ["isMissing", "isPresent"],
  audioCover: ["isMissing", "isPresent"],
  lockStatus: ["isLocked", "isUnlocked"],
  seriesStatus: ["isUpNext"],
};
const sortFields = [
  "relevance",
  "author",
  "title",
  "series",
  "seriesIndex",
  "addedAt",
  "updatedAt",
  "publishedDate",
  "publishedYear",
  "pageCount",
  "rating",
  "publisher",
  "fileSize",
  "readProgress",
  "readStatus",
  "format",
  "lastReadAt",
  "startedAt",
  "finishedAt",
  "random",
  "language",
  "metadataScore",
];
const customFieldPattern = /^custom:[1-9]\d{0,8}$/;
const dateFields = new Set(["addedAt", "startedAt", "finishedAt", "publishedDate"]);
const dateOperators = new Set(["before", "after", "between"]);
const customOperators = new Set([
  "contains",
  "notContains",
  "startsWith",
  "endsWith",
  "eq",
  "notEq",
  "isEmpty",
  "isNotEmpty",
  "gt",
  "gte",
  "lt",
  "lte",
  "between",
  "before",
  "after",
  "withinLast",
  "isTrue",
  "isFalse",
]);

export interface QueryRule {
  type: "rule";
  field: string;
  operator: string;
  value?: string | number | string[] | number[];
  valueTo?: string | number;
  provider?:
    | "any"
    | "hardcover"
    | "goodreads"
    | "google"
    | "openLibrary"
    | "itunes"
    | "ranobedb"
    | "amazon"
    | "audible";
}
export interface GroupRule {
  type: "group";
  join: "AND" | "OR";
  rules: Array<QueryRule | GroupRule>;
}
export interface SortSpec {
  field: string;
  dir: "asc" | "desc";
}
export interface QueryBooksInput {
  q?: string;
  filter?: GroupRule;
  sort?: SortSpec[];
  page?: number;
  size?: number;
  randomSeed?: number;
  collapseSeries?: boolean;
}

/** Calendar keys, not timestamps: reject normalized-overflow dates such as February 30. */
export function isDateKey(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
function validDate(value: unknown): boolean {
  if (typeof value === "number")
    return Number.isFinite(value) && Number.isFinite(new Date(value).getTime());
  if (typeof value !== "string") return false;
  const v = value.trim();
  if (isDateKey(v)) return true;
  const m =
    /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.exec(
      v,
    );
  return Boolean(
    m &&
    isDateKey(m[1]) &&
    Number(m[2]) <= 23 &&
    Number(m[3]) <= 59 &&
    Number(m[4]) <= 59 &&
    Number.isFinite(Date.parse(v)),
  );
}

const ruleSchema = z
  .object({
    type: z.literal("rule"),
    field: z
      .string()
      .refine(
        (v) => Object.hasOwn(fieldOperators, v) || customFieldPattern.test(v),
        "Unknown filter field",
      ),
    operator: z.string(),
    value: z
      .union([
        z.string(),
        z.number().finite(),
        z.array(z.string().min(1)).min(1).max(20),
        z.array(z.number().finite()).min(1).max(20),
      ])
      .optional(),
    valueTo: z.union([z.string(), z.number().finite()]).optional(),
    provider: z
      .enum([
        "any",
        "hardcover",
        "goodreads",
        "google",
        "openLibrary",
        "itunes",
        "ranobedb",
        "amazon",
        "audible",
      ])
      .optional(),
  })
  .strict()
  .superRefine((r, ctx) => {
    const issue = (path: string, message: string) =>
      ctx.addIssue({ code: "custom", path: [path], message });
    const custom = customFieldPattern.test(r.field);
    if (
      !(custom
        ? customOperators.has(r.operator)
        : fieldOperators[r.field]?.includes(r.operator))
    )
      issue("operator", "Operator is not valid for this field");
    if (r.provider && !["communityRating", "communityRatingCount"].includes(r.field))
      issue("provider", "Provider is only supported on community rating rules");
    if (custom) {
      if (Array.isArray(r.value)) issue("value", "Custom fields require a scalar value");
      if (["gt", "gte", "lt", "lte"].includes(r.operator) && typeof r.value !== "number")
        issue("value", "Numeric comparison requires a number");
      if (["before", "after"].includes(r.operator) && !validDate(r.value))
        issue("value", "Date comparison requires a valid date");
      if (
        r.operator === "between" &&
        !(typeof r.value === "number"
          ? typeof r.valueTo === "number"
          : validDate(r.value) && validDate(r.valueTo))
      )
        issue("valueTo", "Custom ranges require two numbers or two dates");
    } else if (dateFields.has(r.field) && dateOperators.has(r.operator)) {
      if (!validDate(r.value)) issue("value", "A valid date is required");
      if (r.operator === "between" && !validDate(r.valueTo))
        issue("valueTo", "A valid end date is required");
    }
  });

function groupSchema(depth: number): z.ZodType<GroupRule> {
  const child = depth === 1 ? ruleSchema : z.union([ruleSchema, groupSchema(depth - 1)]);
  return z
    .object({
      type: z.literal("group"),
      join: z.enum(["AND", "OR"]),
      rules: z.array(child).min(1),
    })
    .strict() as z.ZodType<GroupRule>;
}

export const queryBooksInputShape = {
  q: z
    .string()
    .max(200)
    .optional()
    .describe("Search text; filters and sorting can be used without q."),
  filter: groupSchema(5)
    .optional()
    .describe(
      "Nested AND/OR groups containing field/operator/value rules; maximum depth five. Custom fields use custom:<fieldId>.",
    ),
  sort: z
    .array(
      z
        .object({
          field: z
            .string()
            .refine(
              (v) => sortFields.includes(v) || customFieldPattern.test(v),
              "Unsupported root sort field (collectionOrder requires a collection context)",
            ),
          dir: z.enum(["asc", "desc"]),
        })
        .strict(),
    )
    .max(5)
    .default([{ field: "addedAt", dir: "desc" }]),
  page: z.number().int().min(1).default(1).describe("1-based page number."),
  size: z.number().int().min(1).max(100).default(25),
  randomSeed: z
    .number()
    .int()
    .min(0)
    .max(2147483647)
    .optional()
    .describe(
      "Reuse the same seed across random-sorted pages. Omitted seeds use the server's daily per-user ordering.",
    ),
  collapseSeries: z.boolean().optional(),
};
export const queryBooksInputSchema = z
  .object(queryBooksInputShape)
  .strict()
  .superRefine((q, ctx) => {
    if ((q.page - 1) * q.size > 1_000_000)
      ctx.addIssue({
        code: "custom",
        path: ["page"],
        message: "Query pagination offset must not exceed 1,000,000 rows",
      });
  });
