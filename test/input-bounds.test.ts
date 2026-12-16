import { test } from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import {
  libraryFacetsInputSchema,
  queryBooksInputSchema,
  smartScopeBooksInputSchema,
} from "../src/query-schema.js";
import { recordingClient, tools } from "./helpers.js";

const { configs } = tools(recordingClient(() => new Response("{}")).client);
const accepts = (name: string, args: Record<string, unknown>) =>
  z.object(configs.get(name)!.inputSchema).safeParse(args).success;
const ids = (count: number) => Array.from({ length: count }, (_, i) => i + 1);

test("statistics libraryIds accept up to 100 IDs", () => {
  for (const [name, kind] of [
    ["get_library_statistic", "library-authors"],
    ["get_reading_statistic", "reading-rhythm"],
  ]) {
    assert.ok(accepts(name, { kind, libraryIds: ids(100) }), name);
    assert.equal(accepts(name, { kind, libraryIds: ids(101) }), false, name);
  }
});

test("search_in_book queries are at most 500 characters", () => {
  assert.ok(accepts("search_in_book", { bookId: 1, query: "a".repeat(500) }));
  assert.equal(accepts("search_in_book", { bookId: 1, query: "a".repeat(501) }), false);
});

const rule = { type: "rule", field: "title", operator: "contains", value: "orbit" };
const group = (rules: unknown[]) => ({ type: "group", join: "OR", rules });
const schemas = [
  queryBooksInputSchema,
  smartScopeBooksInputSchema,
  libraryFacetsInputSchema,
];

test("a filter group holds at most 50 rules", () => {
  for (const schema of schemas) {
    assert.ok(schema.safeParse({ filter: group(Array(50).fill(rule)) }).success);
    const result = schema.safeParse({ filter: group(Array(51).fill(rule)) });
    assert.equal(result.success, false);
  }
});

test("a whole filter holds at most 200 rules and groups", () => {
  // Four groups of 49 rules plus the root and four groups: 201 nodes.
  const tooMany = group(Array.from({ length: 4 }, () => group(Array(49).fill(rule))));
  // Four groups of 48 rules: 197 nodes.
  const fits = group(Array.from({ length: 4 }, () => group(Array(48).fill(rule))));
  for (const schema of schemas) {
    assert.ok(schema.safeParse({ filter: fits }).success);
    const result = schema.safeParse({ filter: tooMany });
    assert.equal(result.success, false);
    assert.match(JSON.stringify(result.error?.issues), /at most 200 rules and groups/);
  }
});
