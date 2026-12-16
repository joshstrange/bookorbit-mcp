import { test } from "node:test";
import assert from "node:assert/strict";
import { queryBooksInputSchema } from "../src/query-schema.js";

const rule = { type: "rule", field: "title", operator: "contains", value: "orbit" };
const group = { type: "group", join: "AND", rules: [rule] };

test("book query defaults produce a bounded first page and deterministic sort", () => {
  assert.deepEqual(queryBooksInputSchema.parse({}), {
    page: 1,
    size: 25,
    sort: [{ field: "addedAt", dir: "desc" }],
  });
});

test("book queries accept nested and custom typed filters and preserve the random seed", () => {
  const filter = {
    type: "group",
    join: "OR",
    rules: [
      group,
      {
        type: "rule",
        field: "custom:3",
        operator: "between",
        value: 1,
        valueTo: 10,
      },
    ],
  };
  const parsed = queryBooksInputSchema.parse({
    filter,
    randomSeed: 123,
    page: 2,
    sort: [{ field: "random", dir: "asc" }],
  });
  assert.deepEqual(parsed.filter, filter);
  assert.equal(parsed.randomSeed, 123);
  assert.equal(parsed.page, 2);
});

test("book queries reject unknown fields, invalid field operators and root collection sorts", () => {
  for (const bad of [
    { filter: { ...group, rules: [{ ...rule, field: "sql" }] } },
    { filter: { ...group, rules: [{ ...rule, operator: "isFinished" }] } },
    { filter: { ...group, rules: [{ ...rule, field: "custom:0" }] } },
    {
      filter: {
        ...group,
        rules: [{ ...rule, field: "custom:3", operator: "gt", value: "five" }],
      },
    },
    { filter: { ...group, rules: [{ ...rule, provider: "any" }] } },
    { sort: [{ field: "collectionOrder", dir: "asc" }] },
    { filter: { ...group, rules: [] } },
  ])
    assert.equal(
      queryBooksInputSchema.safeParse(bad).success,
      false,
      JSON.stringify(bad),
    );
});

test("book query depth, sort, dates and offsets match the server bounds", () => {
  let nested: unknown = group;
  for (let i = 0; i < 4; i++) nested = { type: "group", join: "AND", rules: [nested] };
  assert.ok(queryBooksInputSchema.safeParse({ filter: nested }).success);
  nested = { type: "group", join: "AND", rules: [nested] };
  for (const bad of [
    { filter: nested },
    { page: 0 },
    { size: 101 },
    { page: 10002, size: 100 },
    { randomSeed: -1 },
    { randomSeed: 2147483648 },
    { sort: Array.from({ length: 6 }, () => ({ field: "title", dir: "asc" })) },
    {
      filter: {
        ...group,
        rules: [{ ...rule, field: "addedAt", operator: "after", value: "2026-02-30" }],
      },
    },
  ])
    assert.equal(
      queryBooksInputSchema.safeParse(bad).success,
      false,
      JSON.stringify(bad),
    );
  assert.ok(queryBooksInputSchema.safeParse({ page: 10001, size: 100 }).success);
  assert.ok(
    queryBooksInputSchema.safeParse({
      filter: {
        ...group,
        rules: [
          { type: "rule", field: "addedAt", operator: "after", value: "2026-02-28" },
          {
            type: "rule",
            field: "communityRating",
            operator: "gte",
            value: 4,
            provider: "any",
          },
        ],
      },
    }).success,
  );
});

test("community provider ids retain the upstream case-sensitive vocabulary", () => {
  const filter = {
    ...group,
    rules: [
      {
        type: "rule",
        field: "communityRating",
        operator: "gte",
        value: 4,
        provider: "openLibrary",
      },
    ],
  };
  assert.ok(queryBooksInputSchema.safeParse({ filter }).success);
  assert.equal(
    queryBooksInputSchema.safeParse({
      filter: { ...group, rules: [{ ...filter.rules[0], provider: "openlibrary" }] },
    }).success,
    false,
  );
});

test("community rating rules accept external provider keys but not reserved ones", () => {
  const withProvider = (provider: string) =>
    queryBooksInputSchema.safeParse({
      filter: {
        ...group,
        rules: [
          { type: "rule", field: "communityRating", operator: "gte", value: 4, provider },
        ],
      },
    }).success;
  assert.equal(withProvider("example-catalog"), true);
  assert.equal(withProvider("lubimyczytac"), true);
  assert.equal(withProvider("any"), true);
  assert.equal(withProvider("external"), false);
  assert.equal(withProvider("Example_Catalog"), false);
});

const ruleOk = (r: Record<string, unknown>) =>
  queryBooksInputSchema.safeParse({
    filter: { ...group, rules: [{ type: "rule", ...r }] },
  }).success;

test("moreThanAgo takes a non-negative day count on date and custom fields", () => {
  assert.equal(ruleOk({ field: "addedAt", operator: "moreThanAgo", value: 30 }), true);
  assert.equal(
    ruleOk({ field: "finishedAt", operator: "moreThanAgo", value: "1.5" }),
    true,
  );
  assert.equal(
    ruleOk({ field: "publishedDate", operator: "moreThanAgo", value: 0 }),
    true,
  );
  assert.equal(ruleOk({ field: "custom:3", operator: "moreThanAgo", value: "7" }), true);
  assert.equal(ruleOk({ field: "startedAt", operator: "moreThanAgo", value: -1 }), false);
  assert.equal(
    ruleOk({ field: "addedAt", operator: "moreThanAgo", value: "soon" }),
    false,
  );
  assert.equal(ruleOk({ field: "addedAt", operator: "moreThanAgo" }), false);
  assert.equal(ruleOk({ field: "custom:3", operator: "moreThanAgo", value: -2 }), false);
  assert.equal(ruleOk({ field: "title", operator: "moreThanAgo", value: 3 }), false);
});

test("author gender, story guide and original year fields follow the v3.10 grammar", () => {
  const gender = (value: unknown, operator = "includesAny") =>
    ruleOk({ field: "authorGender", operator, value });
  assert.equal(gender(["female", "non_binary"]), true);
  assert.equal(gender(["male"], "excludesAll"), true);
  assert.equal(gender(undefined, "isEmpty"), true);
  assert.equal(gender(["unknown"]), false);
  assert.equal(gender("female"), false);
  assert.equal(ruleOk({ field: "storyGuide", operator: "isPresent" }), true);
  assert.equal(ruleOk({ field: "storyGuide", operator: "eq", value: "x" }), false);
  assert.equal(
    ruleOk({
      field: "originalPublishedYear",
      operator: "between",
      value: 1900,
      valueTo: 1950,
    }),
    true,
  );
  assert.equal(
    queryBooksInputSchema.safeParse({
      sort: [{ field: "originalPublishedYear", dir: "asc" }],
    }).success,
    true,
  );
});

test("format rules use the BookOrbit filter vocabulary, including edition keys", () => {
  const format = (value: string[]) =>
    ruleOk({ field: "format", operator: "includesAny", value });
  assert.equal(format(["djvu", "epub:plain", "epub:readalong", "kepub", "flac"]), true);
  assert.equal(format(["EPUB"]), false);
  assert.equal(format(["cbx"]), false);
});

test("collapseLinked is an optional boolean query flag", () => {
  assert.equal(
    queryBooksInputSchema.parse({ collapseLinked: true }).collapseLinked,
    true,
  );
  assert.equal(queryBooksInputSchema.safeParse({ collapseLinked: "yes" }).success, false);
});

test("narrator, story arc and series gap rules follow the v3.12 grammar", () => {
  for (const field of ["narrator", "storyArc"]) {
    for (const operator of ["includesAny", "includesAll", "excludesAll"]) {
      assert.equal(ruleOk({ field, operator, value: ["A Name"] }), true);
      for (const value of ["A Name", [" "], [1], undefined])
        assert.equal(
          ruleOk({ field, operator, value }),
          false,
          `${field} ${operator} ${JSON.stringify(value)}`,
        );
    }
    assert.equal(ruleOk({ field, operator: "isEmpty" }), true);
    assert.equal(ruleOk({ field, operator: "isNotEmpty" }), true);
    assert.equal(ruleOk({ field, operator: "contains", value: "A" }), false);
  }
  assert.equal(ruleOk({ field: "seriesStatus", operator: "hasGaps" }), true);
  assert.equal(ruleOk({ field: "seriesStatus", operator: "isUpNext" }), true);
  assert.equal(ruleOk({ field: "series", operator: "hasGaps" }), false);
});

test("rating rules take whole stars, since BookOrbit compares an integer column", () => {
  for (const operator of ["eq", "gt", "gte", "lt", "lte"]) {
    assert.equal(ruleOk({ field: "rating", operator, value: 4 }), true, operator);
    assert.equal(ruleOk({ field: "rating", operator, value: 4.5 }), false, operator);
    assert.equal(ruleOk({ field: "rating", operator }), false, operator);
  }
  assert.equal(ruleOk({ field: "rating", operator: "isEmpty" }), true);
  assert.equal(ruleOk({ field: "communityRating", operator: "gte", value: 4.5 }), true);
});
