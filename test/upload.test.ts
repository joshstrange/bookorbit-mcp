import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createServer, request, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { BookOrbitClient, type ClientConfig } from "../src/bookorbit-client.js";
import type { BookService } from "../src/book-service.js";
import { buildServer } from "../src/build-server.js";
import { loadHttpConfig } from "../src/config.js";
import { createMcpHttpHandler } from "../src/http-server.js";
import { createUploadHandler } from "../src/upload-http.js";
import { UploadTickets, uploadFormatOf } from "../src/upload-tickets.js";
import { json, tools } from "./helpers.js";

const PDF = Buffer.from("%PDF-1.7\nsynthetic document\n");
const EPUB = Buffer.from("PK\x03\x04synthetic archive", "latin1");

const capabilities = {
  maxFileSizeBytes: 1000,
  chunkSizeBytes: 16,
  supportedFormats: ["epub", "pdf", "mobi"],
  canUploadToLibrary: true,
  canUseBookDock: false,
  libraries: [
    {
      id: 3,
      name: "Synthetic",
      allowedFormats: [],
      organizationMode: "book_per_file",
      folders: [{ id: 7, name: "books" }],
    },
    {
      id: 4,
      name: "Only EPUB",
      allowedFormats: ["epub"],
      organizationMode: "book_per_file",
      folders: [{ id: 8, name: "epubs" }],
    },
  ],
};

async function listen(t: TestContext, server: ReturnType<typeof createServer>) {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

type Received = { path: string; auth?: string; name: string; bytes: Buffer };
type Answer = { status: number; body: unknown } | "reset";

/** A BookOrbit on a real socket, so the multipart body is checked as it is sent. */
async function fakeBookOrbit(t: TestContext, answers: Answer[] = []) {
  const uploads: Received[] = [];
  const read = async (req: IncomingMessage) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    return Buffer.concat(chunks);
  };
  const base = await listen(
    t,
    createServer((req, res) => {
      void (async () => {
        const body = await read(req);
        const path = req.url!.replace("/api/v1", "");
        const send = (status: number, value: unknown) => {
          res.writeHead(status, { "content-type": "application/json" });
          res.end(JSON.stringify(value));
        };
        if (path === "/uploads/capabilities") return send(200, capabilities);
        if (path === "/auth/login" || path === "/auth/refresh")
          return send(200, {
            accessToken: `synthetic-access-${uploads.length}`,
            refreshToken: "synthetic-refresh",
            accessTokenExpiresAt: "2099-01-01T00:00:00.000Z",
            refreshTokenExpiresAt: "2099-02-01T00:00:00.000Z",
            sessionId: 1,
            user: { id: 12 },
          });
        const form = await new Response(new Uint8Array(body), {
          headers: { "content-type": req.headers["content-type"]! },
        }).formData();
        const file = form.get("file") as File;
        const bytes = Buffer.from(await file.arrayBuffer());
        uploads.push({ path, auth: req.headers.authorization, name: file.name, bytes });
        const answer = answers.shift();
        if (answer === "reset") return req.socket.destroy();
        if (answer) return send(answer.status, answer.body);
        return send(201, {
          bookId: 41,
          filename: file.name,
          format: uploadFormatOf(file.name),
          sizeBytes: bytes.length,
        });
      })();
    }),
  );
  return { base, uploads };
}

async function setup(
  t: TestContext,
  {
    answers,
    auth = { token: "synthetic-session" },
    allowedHosts,
    ttlMs,
    baseUrl,
  }: {
    answers?: Answer[];
    auth?: Partial<ClientConfig>;
    allowedHosts?: string[];
    ttlMs?: number;
    baseUrl?: string;
  } = {},
) {
  t.mock.method(console, "error", () => undefined);
  const upstream = await fakeBookOrbit(t, answers);
  const client = new BookOrbitClient({ baseUrl: baseUrl ?? upstream.base, ...auth });
  const tickets = new UploadTickets("https://mcp.invalid", ttlMs);
  const base = await listen(
    t,
    createServer(
      createMcpHttpHandler(
        () => buildServer(client, {} as BookService, { uploads: tickets }),
        {
          allowedHosts,
          upload: {
            handle: createUploadHandler(client, tickets),
            publicHost: "mcp.invalid",
          },
        },
      ),
    ),
  );
  const issue = (over = {}) => {
    const { url } = tickets.create({
      libraryId: 3,
      filename: "Synthetic.pdf",
      format: "pdf",
      maxBytes: 1000,
      ...over,
    });
    return url.replace("https://mcp.invalid", base);
  };
  return { base, upstream, tickets, issue };
}

async function put(url: string, body: Buffer, init: RequestInit = {}) {
  const res = await fetch(url, { method: "PUT", body: new Uint8Array(body), ...init });
  return { status: res.status, data: (await res.json()) as Record<string, unknown> };
}

const leftovers = async () =>
  (await readdir(tmpdir())).filter((name) => name.startsWith("bookorbit-mcp-upload-"));

test("create_upload_url then PUT adds the file to the library and returns its bookId", async (t) => {
  const { base, upstream } = await setup(t);
  const before = await leftovers();
  const mcp = new Client({ name: "upload-test", version: "1" });
  await mcp.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`)));
  t.after(() => mcp.close());
  const { tools: listed } = await mcp.listTools();
  const tool = listed.find((entry) => entry.name === "create_upload_url")!;
  assert.match(tool.description!, /^WRITE:/);
  assert.equal(tool.annotations?.readOnlyHint, false);

  const result = await mcp.callTool({
    name: "create_upload_url",
    arguments: { libraryId: 3, folderId: 7, filename: "Ders Notları.pdf" },
  });
  const data = JSON.parse((result.content as Array<{ text: string }>)[0].text);
  assert.match(data.uploadUrl, /^https:\/\/mcp\.invalid\/upload\/[\w-]{43}$/);
  assert.equal(data.maxBytes, 1000);
  assert.equal(upstream.uploads.length, 0);

  const url = data.uploadUrl.replace("https://mcp.invalid", base);
  const done = await put(url, PDF);
  assert.equal(done.status, 201);
  assert.equal(done.data.bookId, 41);
  assert.deepEqual(upstream.uploads, [
    {
      path: "/libraries/3/upload?folderId=7",
      auth: "Bearer synthetic-session",
      name: "Ders Notları.pdf",
      bytes: PDF,
    },
  ]);
  const again = await put(url, PDF);
  assert.equal(again.status, 404);
  assert.equal(upstream.uploads.length, 1);
  assert.deepEqual(await leftovers(), before);
});

test("a file refused here never reaches BookOrbit and leaves the URL usable", async (t) => {
  const { upstream, issue } = await setup(t);
  const url = issue({ filename: "Synthetic.epub", format: "epub" });
  for (const [body, status] of [
    [PDF, 400],
    [Buffer.alloc(0), 400],
    [Buffer.alloc(1001, "PK\x03\x04"), 413],
  ] as const) {
    const refused = await put(url, body);
    assert.equal(refused.status, status);
    assert.equal(refused.data.urlStillValid, true);
  }
  // Without a Content-Length the limit applies while the body is read.
  const chunked = await fetch(url, {
    method: "PUT",
    body: new Blob([Buffer.alloc(5000, "PK\x03\x04")]).stream(),
    duplex: "half",
  } as RequestInit);
  assert.equal(chunked.status, 413);
  assert.equal(upstream.uploads.length, 0);
  assert.equal((await put(url, EPUB)).status, 201);
});

test("an upload is sent again after a 401, with the whole file", async (t) => {
  const { upstream, issue } = await setup(t, {
    auth: { username: "synthetic-user", password: "synthetic-password" },
    answers: [{ status: 401, body: { message: "Expired" } }],
  });
  assert.equal((await put(issue(), PDF)).status, 201);
  assert.deepEqual(
    upstream.uploads.map(({ auth, bytes }) => [auth, bytes.equals(PDF)]),
    [
      ["Bearer synthetic-access-0", true],
      ["Bearer synthetic-access-1", true],
    ],
  );
});

test("BookOrbit's refusal and an unknown outcome end the URL and are never retried", async (t) => {
  const conflict = {
    message: "A file already exists",
    errorCode: "UPLOAD_DESTINATION_CONFLICT",
  };
  const { upstream, issue } = await setup(t, {
    answers: [
      { status: 409, body: conflict },
      { status: 500, body: {} },
      "reset",
      { status: 201, body: {} },
    ],
  });
  const expected = [
    [409, /nothing was added/],
    [502, /Could not confirm the book upload/],
    [502, /Could not confirm the book upload/],
    [502, /search_books before uploading it again/],
  ] as const;
  for (const [index, [status, message]] of expected.entries()) {
    const url = issue();
    const failed = await put(url, PDF);
    assert.equal(failed.status, status);
    assert.match(String(failed.data.error), message);
    assert.equal(failed.data.urlStillValid, false);
    assert.equal((await put(url, PDF)).status, 404);
    assert.equal(upstream.uploads.length, index + 1);
  }
});

test("the URL survives an upload that could not be sent to BookOrbit", async (t) => {
  const closed = createServer();
  await new Promise<void>((resolve) => closed.listen(0, "127.0.0.1", resolve));
  const { port } = closed.address() as AddressInfo;
  await new Promise((resolve) => closed.close(resolve));
  const { issue } = await setup(t, { baseUrl: `http://127.0.0.1:${port}` });
  const url = issue();
  for (let attempt = 0; attempt < 2; attempt++) {
    const failed = await put(url, PDF);
    assert.equal(failed.status, 502);
    assert.match(String(failed.data.error), /was not sent, so nothing changed/);
    assert.equal(failed.data.urlStillValid, true);
  }
});

test("an upload the sender abandons is cleaned up and the URL can be used again", async (t) => {
  const { upstream, issue } = await setup(t);
  const before = await leftovers();
  const url = issue();
  await new Promise<void>((resolve) => {
    const req = request(url, { method: "PUT", headers: { "content-length": 500 } });
    req.on("error", () => resolve());
    req.write(PDF, () => setTimeout(() => req.destroy(new Error("gone")), 50));
  });
  let retried = await put(url, PDF);
  for (let i = 0; i < 50 && retried.status === 404; i++) {
    await new Promise((resolve) => setTimeout(resolve, 20));
    retried = await put(url, PDF);
  }
  assert.equal(retried.status, 201);
  assert.equal(upstream.uploads.length, 1);
  assert.deepEqual(await leftovers(), before);
});

test("the upload route refuses other methods, browsers, unlisted hosts and expired URLs", async (t) => {
  const { base, issue, upstream } = await setup(t, { allowedHosts: ["gateway:8000"] });
  const send = (method: string, headers: Record<string, string>, url = issue()) =>
    new Promise<number>((resolve, reject) => {
      const req = request(url, { method, headers }, (res) => {
        res.resume();
        resolve(res.statusCode!);
      });
      req.on("error", reject);
      req.end(method === "PUT" ? PDF : undefined);
    });
  assert.equal(await send("PUT", {}), 403);
  assert.equal(await send("PUT", { host: "mcp.invalid", origin: "https://x" }), 403);
  assert.equal(await send("POST", { host: "mcp.invalid" }), 405);
  assert.equal(await send("PUT", { host: "mcp.invalid" }, `${base}/upload/unknown`), 404);
  assert.equal(upstream.uploads.length, 0);
  assert.equal(await send("PUT", { host: "mcp.invalid" }), 201);
  assert.equal(await send("PUT", { host: "gateway:8000" }), 201);

  const expired = await setup(t, { ttlMs: -1 });
  assert.equal((await put(expired.issue(), PDF)).status, 404);
});

test("without uploads configured there is no tool and no route; read-only wins", async (t) => {
  const client = new BookOrbitClient({
    baseUrl: "https://synthetic.invalid",
    token: "x",
  });
  const uploads = new UploadTickets("https://mcp.invalid");
  assert.equal(tools(client).configs.has("create_upload_url"), false);
  const readOnly = tools(client, undefined, { uploads, readOnly: true });
  assert.equal(readOnly.configs.has("create_upload_url"), false);
  const base = await listen(
    t,
    createServer(createMcpHttpHandler(() => buildServer(client, {} as BookService))),
  );
  assert.equal((await fetch(`${base}/upload/token`, { method: "PUT" })).status, 404);
});

test("create_upload_url refuses what BookOrbit would refuse", async () => {
  let answer: unknown = capabilities;
  const client = new BookOrbitClient({
    baseUrl: "https://synthetic.invalid",
    token: "synthetic-session",
    fetchImpl: (async () => json(answer)) as typeof fetch,
  });
  const { call } = tools(client, undefined, {
    uploads: new UploadTickets("https://mcp.invalid"),
  });
  const filename = "a.pdf";
  for (const [args, message] of [
    [
      { libraryId: 9, filename },
      /Library 9 was not found.*editor access.*It can upload to: 3 /,
    ],
    [{ libraryId: 4, filename }, /does not allow \.pdf/],
    [{ libraryId: 3, filename, folderId: 8 }, /Folder 8 is not in/],
  ] as const) {
    const { result, text } = await call("create_upload_url", args);
    assert.equal(result.isError, true);
    assert.match(text, message);
  }
  for (const bad of ["slides.pptx", "notes.docx", "a.mobi", ".pdf", "../a.pdf", "pdf"])
    await assert.rejects(call("create_upload_url", { libraryId: 3, filename: bad }), bad);
  answer = { ...capabilities, canUploadToLibrary: false, libraries: [] };
  const denied = await call("create_upload_url", { libraryId: 3, filename });
  assert.match(denied.text, /library_upload permission/);
});

test("MCP_PUBLIC_URL is validated and keeps a path prefix", () => {
  const load = (MCP_PUBLIC_URL?: string) => loadHttpConfig({ MCP_PUBLIC_URL }).publicUrl;
  assert.equal(load(), undefined);
  assert.equal(load("  "), undefined);
  assert.equal(load("https://mcp.invalid/books/"), "https://mcp.invalid/books");
  for (const bad of [
    "mcp.invalid",
    "ftp://mcp.invalid",
    "https://u:p@mcp.invalid",
    "https://mcp.invalid/?a=1",
  ])
    assert.throws(() => load(bad), /MCP_PUBLIC_URL must be/);
});
