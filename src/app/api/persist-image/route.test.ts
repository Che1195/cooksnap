// @vitest-environment node
/**
 * Tests for the image persistence route (POST /api/persist-image).
 * Copies a scraped recipe image into Convex storage so the recipe book
 * doesn't rot when origin sites reorganize their CDNs.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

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
import type { IncomingMessage, RequestOptions } from "node:http";

import { NextRequest } from "next/server";
import { POST } from "./route";
import { fetchMutation, fetchQuery } from "convex/nextjs";
import { ConvexError } from "convex/values";
import { api } from "@convex/_generated/api";
import { getConvexToken } from "@/lib/convex/server";


function mockImageResponse(headers: Record<string, string>, chunks = [Buffer.from([0xff, 0xd8, 0xff, 0xe0])], statusCode = 200) {
  vi.mocked(https.request).mockImplementationOnce(((
    _url: URL, options: RequestOptions, callback: (response: IncomingMessage) => void,
  ) => {
    expect(options.headers).toMatchObject({ Accept: "image/*" });
    const lookup = vi.fn();
    options.lookup?.(_url.hostname, {}, lookup);
    expect(lookup).toHaveBeenCalledWith(null, "93.184.216.34", 4);
    expect(options.signal).toBeInstanceOf(AbortSignal);
    return Object.assign(new EventEmitter(), {
      end: () => callback(Object.assign(Readable.from(chunks), { statusCode, headers }) as IncomingMessage),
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

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(dns.lookup).mockReset().mockResolvedValue([{ address: "93.184.216.34", family: 4 }] as never);
  vi.mocked(https.request).mockReset();
  vi.mocked(fetchMutation).mockReset();
  vi.mocked(fetchQuery).mockReset();
  vi.mocked(getConvexToken).mockResolvedValue("tok");
  // The route checks ownership before it uploads anything.
  vi.mocked(fetchQuery).mockResolvedValue(recipe);
  vi.mocked(fetchMutation).mockResolvedValueOnce(uploadUrl).mockResolvedValue(imageUrl);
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
      .mockRejectedValueOnce(new ConvexError("Recipe not found"))
      .mockResolvedValue(null);
    const fetchSpy = vi.spyOn(global, "fetch").mockResolvedValue(
      Response.json({ storageId: "storage-1" })
    );

    const res = await POST(createRequest({ recipeId: "recipe-1", imageUrl: dataUri }));
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "Recipe not found" });
    expect(fetchMutation).toHaveBeenNthCalledWith(3, api.images.discard, { storageId: "storage-1" }, { token: "tok" });
    fetchSpy.mockRestore();
  });

  it("discards the upload and returns 502 when attach fails for any other reason", async () => {
    vi.mocked(fetchMutation).mockReset()
      .mockResolvedValueOnce(uploadUrl)
      .mockRejectedValueOnce(new ConvexError("Uploaded file not found"))
      .mockResolvedValue(null);
    const fetchSpy = vi.spyOn(global, "fetch").mockResolvedValue(
      Response.json({ storageId: "storage-1" })
    );

    const res = await POST(createRequest({ recipeId: "recipe-1", imageUrl: dataUri }));
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: "Failed to attach image" });
    expect(fetchMutation).toHaveBeenNthCalledWith(3, api.images.discard, { storageId: "storage-1" }, { token: "tok" });
    fetchSpy.mockRestore();
  });

  it("still reports the attach failure when the discard itself fails", async () => {
    vi.mocked(fetchMutation).mockReset()
      .mockResolvedValueOnce(uploadUrl)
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
    mockImageResponse({ location: "https://cdn.example/image.jpg" }, [], 302);
    mockImageResponse({ "content-type": "image/jpeg" });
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
    expect(fetchMutation).toHaveBeenNthCalledWith(1, api.images.generateUploadUrl, {}, { token: "tok" });
    expect(fetchSpy).toHaveBeenLastCalledWith(uploadUrl, {
      method: "POST",
      headers: { "Content-Type": "image/jpeg" },
      body: new Uint8Array([0xff, 0xd8, 0xff, 0xe0]),
    });
    expect(fetchMutation).toHaveBeenNthCalledWith(2, api.images.attach,
      { recipeId: "recipe-1", storageId: "storage-1" }, { token: "tok" });

    fetchSpy.mockRestore();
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
});
