// @vitest-environment node
/**
 * Tests for the image persistence route (POST /api/persist-image).
 * Copies a scraped recipe image into Convex storage so the recipe book
 * doesn't rot when origin sites reorganize their CDNs.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@clerk/nextjs/server", () => ({ auth: vi.fn() }));
vi.mock("convex/nextjs", () => ({ fetchMutation: vi.fn(), fetchQuery: vi.fn() }));
vi.mock("@/lib/convex/server", () => ({ getConvexToken: vi.fn() }));

vi.mock("node:dns/promises", () => ({
  default: {
    lookup: vi.fn(),
  },
}));

vi.mock("node:https", () => ({ default: { request: vi.fn() } }));
import dns from "node:dns/promises";
import https from "node:https";
import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import { brotliCompressSync, deflateSync, gzipSync } from "node:zlib";
import type { IncomingMessage, RequestOptions } from "node:http";

import { NextRequest } from "next/server";
import { auth } from "@clerk/nextjs/server";
import { POST } from "./route";
import { getFunctionName, type FunctionReference } from "convex/server";
import { fetchMutation, fetchQuery } from "convex/nextjs";
import { ConvexError } from "convex/values";
import { api } from "@convex/_generated/api";
import { getConvexToken } from "@/lib/convex/server";
import { verifyServerProof } from "@/lib/server-proof";

const SERVER_SECRET = "test-convex-server-secret-persist-image";


function mockImageResponse(
  headers: Record<string, string>,
  body: Buffer[] | Readable = [Buffer.from([0xff, 0xd8, 0xff, 0xe0])],
  statusCode = 200,
  address = "93.184.216.34",
) {
  vi.mocked(https.request).mockImplementationOnce(((
    _url: URL, options: RequestOptions, callback: (response: IncomingMessage) => void,
  ) => {
    expect(options.headers).toMatchObject({ Accept: "image/*" });
    const lookup = vi.fn();
    options.lookup?.(_url.hostname, {}, lookup);
    expect(lookup).toHaveBeenCalledWith(null, address, 4);
    expect(options.signal).toBeInstanceOf(AbortSignal);
    return Object.assign(new EventEmitter(), {
      end: () => callback(Object.assign(Array.isArray(body) ? Readable.from(body) : body, { statusCode, headers }) as IncomingMessage),
    });
  }) as typeof https.request);
}


const uploadUrl = "https://project.convex.cloud/upload";
const imageUrl = "https://project.convex.cloud/api/storage/storage-1";
const dataUri = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

function createRequest(body: Record<string, unknown>): NextRequest {
  return new NextRequest("http://localhost:3000/api/persist-image", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

const recipe = { id: "recipe-1", title: "Pasta" } as unknown as Awaited<ReturnType<typeof fetchQuery>>;

afterEach(() => {
  vi.unstubAllEnvs();
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("CONVEX_SERVER_SECRET", SERVER_SECRET);
  vi.mocked(auth).mockResolvedValue({ userId: "user_1" } as Awaited<ReturnType<typeof auth>>);
  vi.mocked(dns.lookup).mockReset().mockResolvedValue([{ address: "93.184.216.34", family: 4 }] as never);
  vi.mocked(https.request).mockReset();
  vi.mocked(fetchMutation).mockReset();
  vi.mocked(fetchQuery).mockReset();
  vi.mocked(getConvexToken).mockResolvedValue("tok");
  // The route checks ownership before it uploads anything.
  vi.mocked(fetchQuery).mockResolvedValue(recipe);
  vi.mocked(fetchMutation)
    .mockResolvedValueOnce(uploadUrl)
    .mockResolvedValueOnce(null)
    .mockResolvedValue(imageUrl);
});

describe("POST /api/persist-image", () => {
  it("returns 401 for unauthenticated requests", async () => {
    vi.mocked(getConvexToken).mockResolvedValue(null);
    const fetchSpy = vi.spyOn(global, "fetch").mockResolvedValue(
      new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), {
        headers: { "Content-Type": "image/jpeg" },
      })
    );

    const res = await POST(createRequest({ recipeId: "recipe-1", imageUrl: "https://example.com/a.jpg" }));
    expect(res.status).toBe(401);
    expect(https.request).not.toHaveBeenCalled();
    expect(dns.lookup).not.toHaveBeenCalled();
    expect(fetchQuery).not.toHaveBeenCalled();
    expect(fetchMutation).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it("returns 400 when recipeId or imageUrl is missing", async () => {
    expect((await POST(createRequest({ imageUrl: "https://example.com/a.jpg" }))).status).toBe(400);
    expect((await POST(createRequest({ recipeId: "recipe-1" }))).status).toBe(400);
  });

  it("returns 404 without uploading when the recipe isn't the caller's", async () => {
    vi.mocked(fetchQuery).mockResolvedValue(null);
    const fetchSpy = vi.spyOn(global, "fetch");

    const res = await POST(createRequest({ recipeId: "not-mine", imageUrl: "https://example.com/a.jpg" }));
    expect(res.status).toBe(404);
    expect(https.request).not.toHaveBeenCalled();
    expect(dns.lookup).not.toHaveBeenCalled();
    expect(await res.json()).toEqual({ error: "Recipe not found" });
    expect(fetchQuery).toHaveBeenCalledWith(api.recipes.get, { id: "not-mine" }, { token: "tok" });
    expect(fetchMutation).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it("discards the upload and returns 404 when attach reports the recipe is gone", async () => {
    vi.mocked(fetchMutation).mockReset()
      .mockResolvedValueOnce(uploadUrl)
      .mockResolvedValueOnce(null)
      .mockRejectedValueOnce(new ConvexError("Recipe not found"))
      .mockResolvedValue(null);
    const fetchSpy = vi.spyOn(global, "fetch").mockResolvedValue(
      Response.json({ storageId: "storage-1" })
    );

    const res = await POST(createRequest({ recipeId: "recipe-1", imageUrl: dataUri }));
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "Recipe not found" });
    expect(fetchMutation).toHaveBeenNthCalledWith(4, api.images.discard, { storageId: "storage-1" }, { token: "tok" });
    fetchSpy.mockRestore();
  });

  it("discards a stale upload and reports a successful skip", async () => {
    vi.mocked(fetchMutation).mockReset()
      .mockResolvedValueOnce(uploadUrl)
      .mockResolvedValueOnce(null)
      .mockRejectedValueOnce(new ConvexError("Recipe image changed"))
      .mockResolvedValue(null);
    const fetchSpy = vi.spyOn(global, "fetch").mockResolvedValue(Response.json({ storageId: "storage-1" }));
    try {
      const res = await POST(createRequest({ recipeId: "recipe-1", imageUrl: dataUri }));
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ skipped: true });
      expect(fetchMutation).toHaveBeenNthCalledWith(3, api.images.attach,
        { recipeId: "recipe-1", storageId: "storage-1", expectedImage: dataUri }, { token: "tok" });
      expect(fetchMutation).toHaveBeenNthCalledWith(4, api.images.discard, { storageId: "storage-1" }, { token: "tok" });
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("discards the upload and returns 502 when attach fails for any other reason", async () => {
    vi.mocked(fetchMutation).mockReset()
      .mockResolvedValueOnce(uploadUrl)
      .mockResolvedValueOnce(null)
      .mockRejectedValueOnce(new ConvexError("Uploaded file not found"))
      .mockResolvedValue(null);
    const fetchSpy = vi.spyOn(global, "fetch").mockResolvedValue(
      Response.json({ storageId: "storage-1" })
    );

    const res = await POST(createRequest({ recipeId: "recipe-1", imageUrl: dataUri }));
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: "Failed to attach image" });
    expect(fetchMutation).toHaveBeenNthCalledWith(4, api.images.discard, { storageId: "storage-1" }, { token: "tok" });
    fetchSpy.mockRestore();
  });

  it("still reports the attach failure when the discard itself fails", async () => {
    vi.mocked(fetchMutation).mockReset()
      .mockResolvedValueOnce(uploadUrl)
      .mockResolvedValueOnce(null)
      .mockRejectedValueOnce(new Error("network"))
      .mockRejectedValue(new Error("discard failed"));
    const fetchSpy = vi.spyOn(global, "fetch").mockResolvedValue(
      Response.json({ storageId: "storage-1" })
    );

    const res = await POST(createRequest({ recipeId: "recipe-1", imageUrl: dataUri }));
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: "Failed to attach image" });
    fetchSpy.mockRestore();
  });

  it("blocks image hosts that resolve to private addresses", async () => {
    vi.mocked(dns.lookup).mockResolvedValueOnce([{ address: "10.0.0.1", family: 4 }] as never);

    const res = await POST(createRequest({ recipeId: "recipe-1", imageUrl: "https://internal.example/a.jpg" }));
    expect(res.status).toBe(400);
    expect(fetchMutation).not.toHaveBeenCalled();
  });

  it("blocks a private redirect before opening its connection", async () => {
    vi.mocked(dns.lookup)
      .mockResolvedValueOnce([{ address: "93.184.216.34", family: 4 }] as never)
      .mockResolvedValueOnce([{ address: "127.0.0.1", family: 4 }] as never);
    mockImageResponse({ location: "https://private.example/image.jpg" }, [], 302);
    const res = await POST(createRequest({ recipeId: "recipe-1", imageUrl: "https://example.com/a.jpg" }));
    expect(res.status).toBe(400);
    expect(https.request).toHaveBeenCalledTimes(1);
    expect(dns.lookup).toHaveBeenCalledTimes(2);
    expect(fetchMutation).not.toHaveBeenCalled();
  });

  it("pins every public redirect and uploads only the final image", async () => {
    const cdnAddress = "93.184.216.35";
    vi.mocked(dns.lookup)
      .mockResolvedValueOnce([{ address: "93.184.216.34", family: 4 }] as never)
      .mockResolvedValueOnce([{ address: cdnAddress, family: 4 }] as never);
    mockImageResponse({ location: "https://cdn.example/image.jpg" }, [], 302);
    mockImageResponse({ "content-type": "image/jpeg" }, undefined, 200, cdnAddress);
    const fetchSpy = vi.spyOn(global, "fetch").mockResolvedValueOnce(Response.json({ storageId: "storage-1" }));
    const res = await POST(createRequest({ recipeId: "recipe-1", imageUrl: "https://example.com/a.jpg" }));
    expect(res.status).toBe(200);
    expect(https.request).toHaveBeenCalledTimes(2);
    expect(dns.lookup).toHaveBeenNthCalledWith(1, "example.com", { all: true });
    expect(dns.lookup).toHaveBeenNthCalledWith(2, "cdn.example", { all: true });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    fetchSpy.mockRestore();
  });

  it.each([true, false])("rejects oversized images with advertised length %s", async (advertised) => {
    mockImageResponse(
      { "content-type": "image/jpeg", ...(advertised ? { "content-length": "5242881" } : {}) },
      advertised ? [] : [Buffer.alloc(5 * 1024 * 1024 + 1)],
    );
    const res = await POST(createRequest({ recipeId: "recipe-1", imageUrl: "https://example.com/a.jpg" }));
    expect(res.status).toBe(422);
    expect(fetchMutation).not.toHaveBeenCalled();
  });

  it("keeps the 15-second deadline and reports transport timeouts", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    vi.mocked(dns.lookup).mockRejectedValueOnce(new DOMException("deadline", "TimeoutError"));
    const res = await POST(createRequest({ recipeId: "recipe-1", imageUrl: "https://example.com/a.jpg" }));
    expect(res.status).toBe(504);
    expect(timeout).toHaveBeenCalledWith(15_000);
    expect(https.request).not.toHaveBeenCalled();
    expect(fetchMutation).not.toHaveBeenCalled();
    timeout.mockRestore();
  });

  it.each([
    { encoding: "gzip", encode: gzipSync },
    { encoding: "deflate", encode: deflateSync },
    { encoding: "br", encode: brotliCompressSync },
  ])("uploads decoded bytes for $encoding", async ({ encoding, encode }) => {
    const png = Buffer.from(dataUri.split(",")[1], "base64");
    mockImageResponse({ "content-type": "image/png", "content-encoding": encoding }, [encode(png)]);
    const fetchSpy = vi.spyOn(global, "fetch").mockResolvedValueOnce(Response.json({ storageId: "storage-1" }));
    try {
      expect((await POST(createRequest({ recipeId: "recipe-1", imageUrl: "https://example.com/image.png" }))).status).toBe(200);
      expect(fetchSpy).toHaveBeenCalledWith(uploadUrl, {
        method: "POST", headers: { "Content-Type": "image/png" }, body: png,
      });
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("enforces the limit on decoded image bytes", async () => {
    const oversized = Buffer.alloc(5 * 1024 * 1024 + 1);
    mockImageResponse({ "content-type": "image/png", "content-encoding": "gzip" }, [gzipSync(oversized)]);
    const result = await POST(createRequest({ recipeId: "recipe-1", imageUrl: "https://example.com/image.png" }));
    expect(result.status).toBe(422);
    expect(fetchMutation).not.toHaveBeenCalled();
  });

  const earlyRejections: Array<{ status: number; headers: Record<string, string>; expected: number }> = [
    { status: 404, headers: {}, expected: 502 },
    { status: 200, headers: { "content-type": "text/html" }, expected: 422 },
    { status: 200, headers: { "content-type": "image/gif", "content-length": "5242881" }, expected: 422 },
    { status: 200, headers: { "content-type": "image/gif", "content-encoding": "unknown" }, expected: 422 },
  ];
  it.each(earlyRejections)(
    "releases an unread source body on early rejection ($expected)", async ({ headers, status, expected }) => {
      const source = new Readable({ read() {} });
      mockImageResponse(headers, source, status);
      const result = await POST(createRequest({ recipeId: "recipe-1", imageUrl: "https://example.com/a.gif" }));
      expect(result.status).toBe(expected);
      expect(source.destroyed).toBe(true);
      expect(fetchMutation).not.toHaveBeenCalled();
    },
  );

  it("returns 400 for an unresolvable source or invalid redirect location", async () => {
    const request = () => POST(createRequest({ recipeId: "recipe-1", imageUrl: "https://example.com/a.jpg" }));
    vi.mocked(dns.lookup).mockRejectedValueOnce(new Error("unresolvable name"));
    expect((await request()).status).toBe(400);
    mockImageResponse({ location: "http://" }, [], 302);
    expect((await request()).status).toBe(400);
    expect(fetchMutation).not.toHaveBeenCalled();
  });

  it("returns 504 when the deadline interrupts the image body", async () => {
    const controller = new AbortController();
    const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(controller.signal);
    try {
      const source = new Readable({
        read() {
          controller.abort(new DOMException("deadline", "TimeoutError"));
          this.destroy(new Error("connection closed"));
        },
      });
      mockImageResponse({ "content-type": "image/jpeg" }, source);
      const result = await POST(createRequest({ recipeId: "recipe-1", imageUrl: "https://example.com/a.jpg" }));
      expect(result.status).toBe(504);
      expect(fetchMutation).not.toHaveBeenCalled();
    } finally {
      timeout.mockRestore();
    }
  });

  it("rejects non-image content types", async () => {
    mockImageResponse({ "Content-Type": "text/html" });
    const res = await POST(createRequest({ recipeId: "recipe-1", imageUrl: "https://example.com/a.jpg" }));
    expect(res.status).toBe(422);
    expect(fetchMutation).not.toHaveBeenCalled();
  });

  it("uploads the image and updates the recipe on success", async () => {
    mockImageResponse({ "Content-Type": "image/jpeg" });
    const fetchSpy = vi.spyOn(global, "fetch").mockResolvedValueOnce(Response.json({ storageId: "storage-1" }));

    const res = await POST(createRequest({ recipeId: "recipe-1", imageUrl: "https://example.com/a.jpg" }));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.image).toBe(imageUrl);
    const [uploadUrlFn, uploadUrlArgs, uploadUrlOpts] = vi.mocked(fetchMutation).mock.calls[0] as [
      FunctionReference<"mutation">,
      { nonce: string; serverProof: string },
      { token: string },
    ];
    expect(getFunctionName(uploadUrlFn)).toBe(getFunctionName(api.images.generateUploadUrl));
    expect(uploadUrlOpts).toEqual({ token: "tok" });
    expect(await verifyServerProof("image:upload-url", "user_1", uploadUrlArgs.nonce, uploadUrlArgs.serverProof, SERVER_SECRET)).toBe(true);
    expect(fetchSpy).toHaveBeenLastCalledWith(uploadUrl, {
      method: "POST",
      headers: { "Content-Type": "image/jpeg" },
      body: new Uint8Array([0xff, 0xd8, 0xff, 0xe0]),
    });
    const [registerFn, registerArgs, registerOpts] = vi.mocked(fetchMutation).mock.calls[1] as [
      FunctionReference<"mutation">,
      { storageId: string; contentType: string; serverProof: string },
      { token: string },
    ];
    expect(getFunctionName(registerFn)).toBe(getFunctionName(api.images.registerUpload));
    expect(registerArgs.storageId).toBe("storage-1");
    expect(registerArgs.contentType).toBe("image/jpeg");
    expect(registerOpts).toEqual({ token: "tok" });
    expect(await verifyServerProof("image:register", "user_1", "storage-1:image/jpeg", registerArgs.serverProof, SERVER_SECRET)).toBe(true);
    expect(fetchMutation).toHaveBeenNthCalledWith(3, api.images.attach,
      { recipeId: "recipe-1", storageId: "storage-1", expectedImage: "https://example.com/a.jpg" }, { token: "tok" });

    fetchSpy.mockRestore();
  });

  it("fails closed with 503 when CONVEX_SERVER_SECRET is missing", async () => {
    vi.stubEnv("CONVEX_SERVER_SECRET", "");
    const res = await POST(createRequest({ recipeId: "recipe-1", imageUrl: dataUri }));
    expect(res.status).toBe(503);
    expect(fetchQuery).not.toHaveBeenCalled();
    expect(fetchMutation).not.toHaveBeenCalled();
  });

  it("rejects a data image larger than the decoded byte cap", async () => {
    const encoded = Buffer.alloc(5 * 1024 * 1024 + 1).toString("base64");
    const result = await POST(createRequest({ recipeId: "recipe-1", imageUrl: "data:image/jpeg;base64," + encoded }));
    expect(result.status).toBe(422);
    expect(https.request).not.toHaveBeenCalled();
    expect(fetchMutation).not.toHaveBeenCalled();
  });

  it("accepts data-URI images without fetching the source", async () => {
    const fetchSpy = vi.spyOn(global, "fetch").mockResolvedValue(
      Response.json({ storageId: "storage-1" })
    );

    const res = await POST(createRequest({ recipeId: "recipe-1", imageUrl: dataUri }));

    expect(res.status).toBe(200);
    expect(https.request).not.toHaveBeenCalled();
    expect(dns.lookup).not.toHaveBeenCalled();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy).toHaveBeenCalledWith(uploadUrl, {
      method: "POST",
      headers: { "Content-Type": "image/png" },
      body: expect.any(Uint8Array),
    });

    fetchSpy.mockRestore();
  });

  it("returns 502 when the storage upload fails", async () => {
    const fetchSpy = vi.spyOn(global, "fetch").mockResolvedValue(new Response(null, { status: 500 }));
    const res = await POST(createRequest({ recipeId: "recipe-1", imageUrl: dataUri }));
    expect(res.status).toBe(502);
    expect(fetchMutation).toHaveBeenCalledTimes(1);
    fetchSpy.mockRestore();
  });

  it("returns 400 when Convex rejects a malformed recipeId", async () => {
    vi.mocked(fetchQuery).mockRejectedValueOnce(
      new Error("ArgumentValidationError: Value does not match table recipes"),
    );
    const res = await POST(createRequest({ recipeId: "not-a-valid-id", imageUrl: dataUri }));
    expect(res.status).toBe(400);
    expect(fetchMutation).not.toHaveBeenCalled();
  });

  it("returns 429 when image upload rate limit is exceeded", async () => {
    vi.mocked(fetchMutation).mockReset().mockRejectedValueOnce(
      new ConvexError("Too many image uploads. Please try again later."),
    );
    const res = await POST(createRequest({ recipeId: "recipe-1", imageUrl: dataUri }));
    expect(res.status).toBe(429);
  });
});
