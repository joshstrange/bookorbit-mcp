import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BookOrbitClient,
  BookOrbitError,
  UpstreamNetworkError,
} from "../src/bookorbit-client.js";
import { guard } from "../src/tool-utils.js";

async function toolText(error: unknown): Promise<string> {
  const result = await guard(async () => {
    throw error;
  });
  assert.equal(result.isError, true);
  const first = result.content[0];
  assert.equal(first.type, "text");
  return first.type === "text" ? first.text : "";
}

const hintOf = async (error: unknown) =>
  (await toolText(error)).split("\n").find((line) => line.startsWith("Hint: "));

test("guard keeps the existing first line and adds no hint for unknown errors", async () => {
  const text = await toolText(new BookOrbitError("denied", 418, "/books/3/progress"));
  assert.equal(text, "BookOrbit error (418) on /books/3/progress: denied");
  assert.equal(await toolText(new Error("boom")), "Error: boom");
});

test("known BookOrbit error codes get a one-line remediation hint", async () => {
  const cases: Array<[number, string, RegExp]> = [
    [403, "APP_ATTEST_REQUIRED", /App Attest.*iOS\/Android/],
    [403, "APP_ATTEST_INVALID", /App Attest/],
    [403, "APP_ATTEST_KEY_UNKNOWN", /App Attest/],
    [403, "API_KEY_ROUTE_FORBIDDEN", /API keys cannot.*BOOKORBIT_USERNAME/],
    [403, "API_KEY_READ_ONLY", /read-only.*write/],
    [401, "API_KEYS_DISABLED", /turned off.*admin/],
    [400, "SUBMIT_DESTINATION_REQUIRED", /targetLibraryId.*list_libraries/],
    [400, "SUBMIT_TARGET_BOOK_HAS_MEDIUM", /already has an ebook.*omit targetBookId/],
    [400, "SUBMIT_TARGET_BOOK_NOT_FOUND", /targetBookId.*get_book/],
    [400, "READING_DATES_INVALID_ORDER", /before the start date.*get_reading_attempts/],
    [400, "READING_DATE_STARTED_IN_FUTURE", /startedAt.*after today/],
    [400, "READING_DATE_FINISHED_IN_FUTURE", /finishedAt.*after today/],
    [400, "READING_DATES_STATUS_CONFLICT", /read, skimmed or abandoned/],
  ];
  for (const [status, code, expected] of cases) {
    const hint = await hintOf(
      new BookOrbitError(`synthetic (${code})`, status, "/books/query", code),
    );
    assert.match(hint ?? "", expected, code);
    assert.ok(!hint!.includes("\n"));
  }
});

test("permission and library denials name what is missing", async () => {
  assert.match(
    (await hintOf(
      new BookOrbitError(
        "Missing permission: book_request_access",
        403,
        "/book-requests/default-destinations",
      ),
    )) ?? "",
    /book_request_access.*admin/,
  );
  assert.match(
    (await hintOf(new BookOrbitError("No access to this library", 403, "/books/3"))) ??
      "",
    /list_libraries/,
  );
});

test("bulk write refusals name the cause", async () => {
  assert.match(
    (await hintOf(
      new BookOrbitError(
        "Missing permission: library_edit_metadata",
        403,
        "/books/bulk-set-rating",
      ),
    )) ?? "",
    /library_edit_metadata.*personal/,
  );
  assert.match(
    (await hintOf(
      new BookOrbitError(
        "Demo-restricted account cannot perform bulk edits",
        403,
        "/books/bulk-set-status",
      ),
    )) ?? "",
    /demo-restricted/,
  );
  assert.match(
    (await hintOf(
      new BookOrbitError(
        "One or more books were not found",
        404,
        "/books/bulk-set-status",
      ),
    )) ?? "",
    /bookId.*get_book/,
  );
});

test("collection write refusals explain ownership, duplicates and deletion", async () => {
  const cases: Array<[number, string, string, RegExp]> = [
    [403, "Cannot modify this collection", "/collections/3", /owner.*read-only/],
    [403, "No access to this collection", "/collections/3", /private/],
    [
      409,
      "A collection with this name already exists",
      "/collections",
      /exactly this name.*list_collections/,
    ],
    [404, "Collection not found", "/collections/3", /not found or already deleted/],
  ];
  for (const [status, message, path, expected] of cases)
    assert.match(
      (await hintOf(new BookOrbitError(message, status, path))) ?? "",
      expected,
      message,
    );
});

test("an invalid API key gets a hint unless the message already explains it", async () => {
  assert.match(
    (await hintOf(new BookOrbitError("Invalid API key", 401, "/books/3"))) ?? "",
    /BOOKORBIT_API_KEY/,
  );
  assert.equal(
    await hintOf(
      new BookOrbitError(
        "Invalid API key. The API key is invalid, expired or revoked; replace BOOKORBIT_API_KEY.",
        401,
        "/books/3",
      ),
    ),
    undefined,
  );
  assert.match(
    (await hintOf(
      new BookOrbitError("Too many invalid API keys from this address", 429, "/books/3"),
    )) ?? "",
    /BOOKORBIT_API_KEY.*minute/,
  );
});

test("a 404 on an id points to the discovery tool for that resource", async () => {
  const cases: Array<[string, RegExp]> = [
    ["/books/3", /search_books.*search_library.*query_books/],
    ["/books/3/annotations?page=1&pageSize=25", /search_books/],
    ["/epub/3/info?fileId=9", /get_book.*fileId/],
    ["/collections/12/books?page=0", /list_collections/],
    ["/smart-scopes/5/books/query", /list_smart_scopes/],
    ["/series/2/books/3/next?formatGroup=epub", /list_series/],
    ["/authors/8", /list_authors/],
    ["/libraries/1/stats", /list_libraries/],
  ];
  for (const [path, expected] of cases)
    assert.match(
      (await hintOf(new BookOrbitError("Not Found", 404, path))) ?? "",
      expected,
      path,
    );
  assert.equal(
    await hintOf(new BookOrbitError("Not Found", 404, "/books/search?q=x")),
    undefined,
  );
});

test("a merged book points to the surviving book id from errorMeta", async () => {
  const client = new BookOrbitClient({
    baseUrl: "https://bookorbit.invalid",
    token: "synthetic-session",
    fetchImpl: (async () =>
      new Response(
        JSON.stringify({
          statusCode: 404,
          message: "This book was merged",
          errorCode: "BOOK_MERGED",
          errorMeta: { targetBookId: 44 },
        }),
        { status: 404, headers: { "content-type": "application/json" } },
      )) as unknown as typeof fetch,
  });
  const error = await client.getBook(3).catch((e: unknown) => e);
  assert.ok(error instanceof BookOrbitError);
  assert.deepEqual(error.errorMeta, { targetBookId: 44 });
  assert.match((await hintOf(error)) ?? "", /bookId 44/);
});

test("an annotation 404 means not found or already deleted; a book 404 there names the book tools", async () => {
  assert.match(
    (await hintOf(
      new BookOrbitError(
        "Annotation 55 not found for book 7",
        404,
        "/books/7/annotations/55",
      ),
    )) ?? "",
    /not found or already deleted.*trash.*get_annotations/,
  );
  assert.match(
    (await hintOf(
      new BookOrbitError("Book 7 not found", 404, "/books/7/annotations/55"),
    )) ?? "",
    /search_books/,
  );
});

const dropped = (code: string) =>
  new UpstreamNetworkError(
    "POST",
    "/collections",
    new TypeError("fetch failed", {
      cause: Object.assign(new Error(code), { code }),
    }),
  );

test("a closed connection's hint names a BookOrbit restart or crash as well as a dropped idle connection", async () => {
  for (const code of ["ECONNRESET", "EPIPE", "UND_ERR_SOCKET", "UND_ERR_CLOSED"]) {
    const hint = await hintOf(dropped(code));
    assert.match(
      hint!,
      /^Hint: The connection to BookOrbit was closed before a response arrived/,
    );
    assert.match(
      hint!,
      /BookOrbit restarted or crashed while handling the request/,
      code,
    );
    assert.match(hint!, /idle connection/, code);
  }
});

test("every common TLS certificate code gets the TLS hint, not the generic one", async () => {
  for (const code of [
    "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
    "UNABLE_TO_GET_ISSUER_CERT",
    "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
    "UNABLE_TO_DECODE_ISSUER_PUBLIC_KEY",
    "SELF_SIGNED_CERT_IN_CHAIN",
    "DEPTH_ZERO_SELF_SIGNED_CERT",
    "CERT_HAS_EXPIRED",
    "CERT_NOT_YET_VALID",
    "INVALID_CA",
    "HOSTNAME_MISMATCH",
    "ERR_TLS_CERT_ALTNAME_INVALID",
  ])
    assert.match(
      (await hintOf(dropped(code)))!,
      /^Hint: BookOrbit's TLS certificate was not accepted/,
      code,
    );
});
