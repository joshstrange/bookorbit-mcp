import { z } from "zod";
import { isMetadataProviderKey } from "./metadata-providers.js";

/** Public query vocabulary audited against BookOrbit v3.12.0 query.ts and group-rule.validator.ts. */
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
  authorGender: ["includesAny", "excludesAll", "isEmpty", "isNotEmpty"],
  narrator: ["includesAny", "includesAll", "excludesAll", "isEmpty", "isNotEmpty"],
  storyArc: ["includesAny", "includesAll", "excludesAll", "isEmpty", "isNotEmpty"],
  genre: ["includesAny", "includesAll", "excludesAll", "isEmpty", "isNotEmpty"],
  tag: ["includesAny", "includesAll", "excludesAll", "isEmpty", "isNotEmpty"],
  collection: ["includesAny", "excludesAll", "isEmpty", "isNotEmpty"],
  library: ["includesAny", "excludesAll"],
  format: ["includesAny", "excludesAll"],
  storyGuide: ["isMissing", "isPresent"],
  fileSize: ["eq", "notEq", "gt", "gte", "lt", "lte", "between", "isEmpty", "isNotEmpty"],
  publishedDate: [
    "before",
    "after",
    "between",
    "withinLast",
    "moreThanAgo",
    "isEmpty",
    "isNotEmpty",
  ],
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
  originalPublishedYear: [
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
  addedAt: ["before", "after", "between", "withinLast", "moreThanAgo"],
  startedAt: [
    "before",
    "after",
    "between",
    "withinLast",
    "moreThanAgo",
    "isEmpty",
    "isNotEmpty",
  ],
  finishedAt: [
    "before",
    "after",
    "between",
    "withinLast",
    "moreThanAgo",
    "isEmpty",
    "isNotEmpty",
  ],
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
  seriesStatus: ["isUpNext", "hasGaps"],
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
  "originalPublishedYear",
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
/** `format` rule values: file formats plus the read-along and plain EPUB edition keys. */
export const BOOK_FILTER_FORMATS = [
  "epub",
  "kepub",
  "pdf",
  "cbz",
  "cbr",
  "cb7",
  "mobi",
  "azw3",
  "azw",
  "fb2",
  "djvu",
  "m4b",
  "mp3",
  "m4a",
  "opus",
  "ogg",
  "flac",
  "epub:readalong",
  "epub:plain",
] as const;
export const AUTHOR_GENDERS = ["female", "male", "non_binary"] as const;
/** Fields whose list operators take names; BookOrbit refuses a scalar or a blank name. */
const nameListFields = new Set(["narrator", "storyArc"]);
const nameListOperators = new Set(["includesAny", "includesAll", "excludesAll"]);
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
  "moreThanAgo",
  "isTrue",
  "isFalse",
]);

export interface QueryRule {
  type: "rule";
  field: string;
  operator: string;
  value?: string | number | string[] | number[];
  valueTo?: string | number;
  /** "any", a built-in provider key, or an external provider's key. */
  provider?: string;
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
  collapseLinked?: boolean;
}

/** moreThanAgo takes days: a non-negative number or numeric string, as upstream accepts. */
function isDayCount(value: unknown): boolean {
  const n = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  return typeof n === "number" && Number.isFinite(n) && n >= 0;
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
      .string()
      .refine(
        (v) => v === "any" || isMetadataProviderKey(v),
        "Unknown rating provider: use any, a built-in key such as openLibrary, or an external provider's lowercase key",
      )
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
      if (r.operator === "moreThanAgo" && !isDayCount(r.value))
        issue("value", "moreThanAgo requires a non-negative day count");
    } else if (dateFields.has(r.field) && dateOperators.has(r.operator)) {
      if (!validDate(r.value)) issue("value", "A valid date is required");
      if (r.operator === "between" && !validDate(r.valueTo))
        issue("valueTo", "A valid end date is required");
    } else if (dateFields.has(r.field) && r.operator === "moreThanAgo") {
      if (!isDayCount(r.value))
        issue("value", "moreThanAgo requires a non-negative day count");
    } else if (
      r.field === "authorGender" &&
      (r.operator === "includesAny" || r.operator === "excludesAll")
    ) {
      if (
        !Array.isArray(r.value) ||
        r.value.some((v) => !(AUTHOR_GENDERS as readonly unknown[]).includes(v))
      )
        issue("value", `Author gender values must be from: ${AUTHOR_GENDERS.join(", ")}`);
    } else if (nameListFields.has(r.field) && nameListOperators.has(r.operator)) {
      if (
        !Array.isArray(r.value) ||
        r.value.some((v) => typeof v !== "string" || !v.trim())
      )
        issue("value", `${r.field} rules require a list of names`);
    } else if (r.field === "rating" && !["isEmpty", "isNotEmpty"].includes(r.operator)) {
      // BookOrbit compares an integer column, so a fractional value is a server error.
      if (!Number.isInteger(r.value))
        issue(
          "value",
          "Rating rules compare whole stars, with a half star rounded up: use a whole number (5 also matches 4.5)",
        );
    } else if (r.field === "format") {
      if (
        !Array.isArray(r.value) ||
        r.value.some((v) => !(BOOK_FILTER_FORMATS as readonly unknown[]).includes(v))
      )
        issue("value", `Format values must be from: ${BOOK_FILTER_FORMATS.join(", ")}`);
    }
  });

/**
 * Filter bounds. Depth five matches BookOrbit's own limit. BookOrbit does not
 * cap rule counts; hand-built and smart-scope filters use a handful of rules,
 * so 50 per group and 200 rules and groups in total leave ample room while
 * keeping one tool call's validation and upstream query small.
 */
const MAX_FILTER_DEPTH = 5;
const MAX_GROUP_RULES = 50;
const MAX_FILTER_NODES = 200;

function groupSchema(depth: number): z.ZodType<GroupRule> {
  const child = depth === 1 ? ruleSchema : z.union([ruleSchema, groupSchema(depth - 1)]);
  return z
    .object({
      type: z.literal("group"),
      join: z.enum(["AND", "OR"]),
      rules: z.array(child).min(1).max(MAX_GROUP_RULES),
    })
    .strict() as z.ZodType<GroupRule>;
}

/** Every rule and group in a filter, including the root group. */
function countFilterNodes(node: QueryRule | GroupRule): number {
  if (node.type !== "group") return 1;
  return 1 + node.rules.reduce((sum, child) => sum + countFilterNodes(child), 0);
}

const filterSchema = groupSchema(MAX_FILTER_DEPTH).superRefine((filter, ctx) => {
  if (countFilterNodes(filter) > MAX_FILTER_NODES)
    ctx.addIssue({
      code: "custom",
      message: `A filter may hold at most ${MAX_FILTER_NODES} rules and groups in total`,
    });
});
const sortSchema = z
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
  .max(5);
const pageSchema = z.number().int().min(1).default(1).describe("1-based page number.");
const sizeSchema = z.number().int().min(1).max(100).default(25);
function offsetWithinLimit(q: { page: number; size: number }, ctx: z.RefinementCtx) {
  if ((q.page - 1) * q.size > 1_000_000)
    ctx.addIssue({
      code: "custom",
      path: ["page"],
      message: "Query pagination offset must not exceed 1,000,000 rows",
    });
}

export const queryBooksInputShape = {
  q: z
    .string()
    .max(200)
    .optional()
    .describe("Search text; filters and sorting can be used without q."),
  filter: filterSchema
    .optional()
    .describe(
      "Nested AND/OR groups containing field/operator/value rules; maximum depth five, at most 50 rules per group and 200 rules and groups in total. Custom fields use custom:<fieldId>.",
    ),
  sort: sortSchema.default([{ field: "addedAt", dir: "desc" }]),
  page: pageSchema,
  size: sizeSchema,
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
  collapseLinked: z
    .boolean()
    .optional()
    .describe(
      "Fold linked editions into one card (the edition the user read last, else the lead); total counts cards and bookTotal books.",
    ),
};
export const queryBooksInputSchema = z
  .object(queryBooksInputShape)
  .strict()
  .superRefine(offsetWithinLimit);

/** POST /smart-scopes/{id}/books/query: the scope's saved filter is ANDed with `filter`. */
export const smartScopeBooksInputShape = {
  q: z.string().max(200).optional().describe("Search text within the scope."),
  filter: filterSchema
    .optional()
    .describe(
      "Optional query_books filter. BookOrbit ANDs it with the scope's saved filter, so it can only narrow the scope.",
    ),
  sort: sortSchema
    .optional()
    .describe("query_books sort. Omit or pass [] to use the scope's saved default sort."),
  page: pageSchema,
  size: sizeSchema,
  collapseLinked: queryBooksInputShape.collapseLinked,
};
export const smartScopeBooksInputSchema = z
  .object(smartScopeBooksInputShape)
  .strict()
  .superRefine(offsetWithinLimit);
export type SmartScopeBooksInput = z.input<typeof smartScopeBooksInputSchema>;

/** POST /libraries/{id}/books/facets: only `q` and `filter` affect the counts. */
export const libraryFacetsInputShape = {
  q: queryBooksInputShape.q,
  filter: filterSchema
    .optional()
    .describe(
      "Optional query_books filter. Root-level format rules narrow total but not the per-format counts.",
    ),
};
export const libraryFacetsInputSchema = z.object(libraryFacetsInputShape).strict();
export type LibraryFacetsInput = z.input<typeof libraryFacetsInputSchema>;
