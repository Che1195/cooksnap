/**
 * POST /api/persist-image copies a recipe image into Convex storage so it
 * stays available if the source URL changes.
 *
 * Body: { recipeId: string, imageUrl: string }
 * - imageUrl may be an http(s) URL (fetched with the shared SSRF controls)
 *   or a data:image/... URI (camera capture path) — decoded directly.
 * - The recipe must belong to the authenticated user.
 * - On attach, the recipe stores the Convex storage ID and URL. If the recipe
 *   image changed during the upload, the route discards the upload and skips it.
 */

import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { brotliDecompress, unzip } from "node:zlib";
import { NextRequest, NextResponse } from "next/server";
import { auth } from "@clerk/nextjs/server";
import { fetchMutation, fetchQuery } from "convex/nextjs";
import { ConvexError } from "convex/values";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { getConvexToken } from "@/lib/convex/server";
import { getServerProofSecret, signServerProof } from "@/lib/server-proof";
import {
  SSRFError,
  PayloadTooLargeError,
  readBytesWithLimit,
} from "@/lib/safe-fetch";
import { pinnedRecipeFetch } from "@/lib/recipe-capture-fetch";

const MAX_IMAGE_BYTES = 5 * 1024 * 1024; // matches the scrape route's cap
const FETCH_TIMEOUT_MS = 15_000;

const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif", "image/avif"]);
const decompressBrotli = promisify(brotliDecompress);
const decompressZlib = promisify(unzip);

/** Decode a data:image/...;base64,... URI. Returns null when invalid. */
function decodeDataUri(uri: string): { bytes: Uint8Array; contentType: string } | null {
  const match = uri.match(/^data:(image\/[a-z+.-]+);base64,(.+)$/i);
  if (!match) return null;
  const contentType = match[1].toLowerCase();
  if (!IMAGE_TYPES.has(contentType)) return null;
  try {
    // One byte of headroom distinguishes a full image from a truncated decode.
    const decoded = Buffer.alloc(Math.min(Buffer.byteLength(match[2], "base64"), MAX_IMAGE_BYTES + 1));
    const length = decoded.write(match[2], "base64");
    if (!length || length > MAX_IMAGE_BYTES) return null;
    return { bytes: decoded.subarray(0, length), contentType };
  } catch {
    return null;
  }
}

function isMalformedIdError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return /ArgumentValidationError|Validator error|does not match table|Invalid id/i.test(
    error.message,
  );
}

export async function POST(request: NextRequest) {
  try {
    const session = await auth();
    const token = session.userId ? await getConvexToken(session) : null;
    if (!session.userId || !token) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const serverSecret = getServerProofSecret();
    if (!serverSecret) {
      return NextResponse.json({ error: "Image storage is not configured." }, { status: 503 });
    }

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
    }
    const { recipeId, imageUrl } = body as { recipeId?: string; imageUrl?: string };

    if (
      !recipeId ||
      typeof recipeId !== "string" ||
      recipeId.trim().length === 0 ||
      recipeId.length > 128 ||
      !imageUrl ||
      typeof imageUrl !== "string"
    ) {
      return NextResponse.json(
        { error: "recipeId and imageUrl are required." },
        { status: 400 }
      );
    }

    // Ownership first: uploading for a recipe we cannot attach to would leave
    // an orphaned blob in storage (and pull a remote image for nothing).
    let recipe: Awaited<ReturnType<typeof fetchQuery<typeof api.recipes.get>>>;
    try {
      recipe = await fetchQuery(api.recipes.get, { id: recipeId as Id<"recipes"> }, { token });
    } catch (queryError) {
      if (isMalformedIdError(queryError)) {
        return NextResponse.json({ error: "Invalid recipeId." }, { status: 400 });
      }
      throw queryError;
    }
    if (!recipe) return NextResponse.json({ error: "Recipe not found" }, { status: 404 });

    // --- Obtain the image bytes -------------------------------------------
    let bytes: Uint8Array;
    let contentType: string;

    const dataImage = imageUrl.startsWith("data:") ? decodeDataUri(imageUrl) : null;
    if (imageUrl.startsWith("data:")) {
      if (!dataImage) {
        return NextResponse.json(
          { error: "Unsupported or oversized data URI." },
          { status: 422 }
        );
      }
      bytes = dataImage.bytes;
      contentType = dataImage.contentType;
    } else {
      let parsedUrl: URL;
      try {
        parsedUrl = new URL(imageUrl);
        if (!["http:", "https:"].includes(parsedUrl.protocol)) {
          throw new Error("Invalid protocol");
        }
      } catch {
        return NextResponse.json({ error: "Invalid image URL." }, { status: 400 });
      }

      if (parsedUrl.port && !["80", "443", ""].includes(parsedUrl.port)) {
        return NextResponse.json(
          { error: "Only standard HTTP ports (80, 443) are allowed." },
          { status: 400 }
        );
      }

      const deadline = AbortSignal.timeout(FETCH_TIMEOUT_MS);
      const response = await pinnedRecipeFetch(parsedUrl, deadline, { accept: "image/*" });
      try {
        if (!response.ok) {
          return NextResponse.json({ error: `Failed to fetch image (${response.status}).` }, { status: 502 });
        }
        contentType = (response.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
        if (!IMAGE_TYPES.has(contentType)) {
          return NextResponse.json({ error: "The URL did not return a supported image." }, { status: 422 });
        }
        const encoding = response.headers.get("content-encoding")?.trim().toLowerCase() || "identity";
        if (!["identity", "gzip", "x-gzip", "deflate", "br"].includes(encoding)) {
          return NextResponse.json({ error: "Unsupported image content encoding." }, { status: 422 });
        }

        bytes = await readBytesWithLimit(response, MAX_IMAGE_BYTES);
        if (encoding !== "identity") {
          const decompress = encoding === "br" ? decompressBrotli : decompressZlib;
          try {
            bytes = await decompress(bytes, { maxOutputLength: MAX_IMAGE_BYTES });
          } catch {
            return NextResponse.json({ error: "Invalid or oversized encoded image." }, { status: 422 });
          }
        }
        deadline.throwIfAborted();
      } catch (error) {
        // Node may report a timed-out body read as a closed connection.
        deadline.throwIfAborted();
        throw error;
      } finally {
        if (!response.bodyUsed) await response.body?.cancel().catch(() => {});
      }
    }

    const uploadNonce = randomUUID();
    const uploadUrlProof = await signServerProof(
      "image:upload-url",
      session.userId,
      uploadNonce,
      serverSecret,
    );
    let uploadUrl: string;
    try {
      uploadUrl = await fetchMutation(
        api.images.generateUploadUrl,
        { nonce: uploadNonce, serverProof: uploadUrlProof },
        { token },
      );
    } catch (uploadUrlError) {
      const reason =
        uploadUrlError instanceof ConvexError ? String(uploadUrlError.data) : "";
      if (/too many image uploads/i.test(reason)) {
        return NextResponse.json({ error: reason }, { status: 429 });
      }
      throw uploadUrlError;
    }
    const upload = await fetch(uploadUrl, {
      method: "POST",
      headers: { "Content-Type": contentType },
      body: bytes as Uint8Array<ArrayBuffer>,
    });
    if (!upload.ok) return NextResponse.json({ error: "Upload failed" }, { status: 502 });
    const { storageId } = (await upload.json()) as { storageId: Id<"_storage"> };
    const serverProof = await signServerProof(
      "image:register",
      session.userId,
      `${storageId}:${contentType}`,
      serverSecret,
    );
    await fetchMutation(
      api.images.registerUpload,
      { storageId, contentType, serverProof },
      { token },
    );

    try {
      const image = await fetchMutation(api.images.attach, { recipeId: recipeId as Id<"recipes">, storageId, expectedImage: imageUrl }, { token });
      return NextResponse.json({ image });
    } catch (attachError) {
      // The blob is already in storage and nothing references it — drop it
      // rather than leak it. Best effort: the response still reports attach.
      await fetchMutation(api.images.discard, { storageId }, { token }).catch(() => {});
      const reason = attachError instanceof ConvexError ? attachError.data : undefined;
      if (reason === "Recipe image changed") {
        return NextResponse.json({ skipped: true }, { status: 200 });
      }
      if (reason === "Recipe not found") {
        return NextResponse.json({ error: "Recipe not found" }, { status: 404 });
      }
      return NextResponse.json({ error: "Failed to attach image" }, { status: 502 });
    }
  } catch (error) {
    if (error instanceof SSRFError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    if (error instanceof PayloadTooLargeError) {
      return NextResponse.json({ error: error.message }, { status: 422 });
    }
    const err = error as { name?: string };
    if (err.name === "TimeoutError" || err.name === "AbortError") {
      return NextResponse.json({ error: "Image fetch timed out." }, { status: 504 });
    }
    console.error("persist-image error:", error);
    return NextResponse.json({ error: "Something went wrong." }, { status: 500 });
  }
}
