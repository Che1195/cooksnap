import { ConvexError, v } from "convex/values";
import { mutation } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { requireOwnedRecipe, requireUser } from "./lib/auth";
import {
  assertImageValue,
  MAX_IMAGE_BYTES,
  normalizeImageContentType,
} from "./lib/validation";
import {
  getServerProofSecret,
  verifyServerProof,
} from "../src/lib/server-proof";

const NONCE_PATTERN = /^[a-zA-Z0-9_-]{16,100}$/;
const MAX_PENDING_UPLOADS_PER_USER = 25;
const MAX_UPLOADS_PER_HOUR = 120;

function recipeReferencingImage(ctx: MutationCtx, storageId: Id<"_storage">) {
  return ctx.db
    .query("recipes")
    .withIndex("by_imageStorageId", (q) => q.eq("imageStorageId", storageId))
    .first();
}

function pendingUploadByStorageId(ctx: MutationCtx, storageId: Id<"_storage">) {
  return ctx.db
    .query("pendingImageUploads")
    .withIndex("by_storageId", (q) => q.eq("storageId", storageId))
    .unique();
}

export async function deleteUnreferencedRecipeImage(
  ctx: MutationCtx,
  storageId?: Id<"_storage">,
) {
  if (storageId && !(await recipeReferencingImage(ctx, storageId))) {
    await ctx.storage.delete(storageId);
  }
}

async function assertValidStoredImage(
  ctx: MutationCtx,
  storageId: Id<"_storage">,
): Promise<void> {
  const meta = await ctx.db.system.get(storageId);
  if (!meta) throw new ConvexError("Uploaded file not found");
  const badSize = !Number.isFinite(meta.size) || meta.size <= 0 || meta.size > MAX_IMAGE_BYTES;
  const badType =
    meta.contentType !== undefined && normalizeImageContentType(meta.contentType) === null;
  if (badSize || badType) {
    throw new ConvexError("Unsupported or oversized image");
  }
}

/**
 * Generates a short-lived Convex upload URL. Gated by a server-signed proof
 * plus per-user pending and hourly upload caps so clients cannot bypass
 * `/api/persist-image` to fill storage with arbitrary files.
 */
export const generateUploadUrl = mutation({
  args: { nonce: v.string(), serverProof: v.string() },
  handler: async (ctx, { nonce, serverProof }): Promise<string> => {
    const user = await requireUser(ctx);
    if (!NONCE_PATTERN.test(nonce)) {
      throw new ConvexError("Invalid upload nonce");
    }
    const secret = getServerProofSecret();
    if (!secret) throw new ConvexError("Server upload is not configured");
    const valid = await verifyServerProof(
      "image:upload-url",
      user.clerkId,
      nonce,
      serverProof,
      secret,
    );
    if (!valid) throw new ConvexError("Unauthorized server upload");

    const pending = await ctx.db
      .query("pendingImageUploads")
      .withIndex("by_user", (q) => q.eq("userId", user._id))
      .take(MAX_PENDING_UPLOADS_PER_USER);
    if (pending.length >= MAX_PENDING_UPLOADS_PER_USER) {
      throw new ConvexError("Too many image uploads in progress. Please try again shortly.");
    }

    const now = Date.now();
    const recent = await ctx.db
      .query("imageUploadAttempts")
      .withIndex("by_user", (q) =>
        q.eq("userId", user._id).gte("_creationTime", now - 3_600_000),
      )
      .take(MAX_UPLOADS_PER_HOUR);
    if (recent.length >= MAX_UPLOADS_PER_HOUR) {
      throw new ConvexError("Too many image uploads. Please try again later.");
    }

    await ctx.db.insert("imageUploadAttempts", { userId: user._id });
    return ctx.storage.generateUploadUrl();
  },
});

/**
 * Records ownership of a newly uploaded pending storage blob. Gated by a
 * server-signed proof and validates stored file size/type before accepting it.
 */
export const registerUpload = mutation({
  args: {
    storageId: v.id("_storage"),
    contentType: v.string(),
    serverProof: v.string(),
  },
  handler: async (ctx, { storageId, contentType, serverProof }): Promise<void> => {
    const user = await requireUser(ctx);
    const secret = getServerProofSecret();
    if (!secret) throw new ConvexError("Server upload registration is not configured");
    const normalizedType = normalizeImageContentType(contentType);
    const valid = await verifyServerProof(
      "image:register",
      user.clerkId,
      `${storageId}:${contentType}`,
      serverProof,
      secret,
    );
    if (!valid) throw new ConvexError("Unauthorized server upload registration");
    if (await recipeReferencingImage(ctx, storageId)) {
      throw new ConvexError("File not found");
    }
    const existing = await pendingUploadByStorageId(ctx, storageId);
    if (existing) {
      if (existing.userId !== user._id) throw new ConvexError("File not found");
      return;
    }
    if (!normalizedType) {
      throw new ConvexError("Unsupported or oversized image");
    }
    await assertValidStoredImage(ctx, storageId);
    const url = await ctx.storage.getUrl(storageId);
    if (!url) throw new ConvexError("Uploaded file not found");
    await ctx.db.insert("pendingImageUploads", {
      userId: user._id,
      storageId,
    });
  },
});

export const attach = mutation({
  args: {
    recipeId: v.id("recipes"),
    storageId: v.id("_storage"),
    expectedImage: v.union(v.string(), v.null()),
  },
  handler: async (ctx, { recipeId, storageId, expectedImage }): Promise<string> => {
    const user = await requireUser(ctx);
    const recipe = await requireOwnedRecipe(ctx, user._id, recipeId);
    const pending = await pendingUploadByStorageId(ctx, storageId);
    if (!pending || pending.userId !== user._id) {
      throw new ConvexError("File not found");
    }
    if (await recipeReferencingImage(ctx, storageId)) {
      throw new ConvexError("File not found");
    }
    // Compare inside the mutation so edits made during download/upload win.
    // The caller must supply the source it started saving, not a fresh read.
    if ((recipe.image ?? null) !== expectedImage) {
      throw new ConvexError("Recipe image changed");
    }
    try {
      await assertValidStoredImage(ctx, storageId);
    } catch (error) {
      await ctx.db.delete(pending._id);
      throw error;
    }
    const url = await ctx.storage.getUrl(storageId);
    if (!url) throw new ConvexError("Uploaded file not found");
    await ctx.db.patch(recipeId, { imageStorageId: storageId, image: url });
    await ctx.db.delete(pending._id);
    await deleteUnreferencedRecipeImage(ctx, recipe.imageStorageId);
    return url;
  },
});

export const setRecipeImage = mutation({
  args: { id: v.id("recipes"), image: v.union(v.string(), v.null()) },
  handler: async (ctx, { id, image }): Promise<boolean> => {
    const user = await requireUser(ctx);
    assertImageValue(image);
    const recipe = await requireOwnedRecipe(ctx, user._id, id);
    if (image === (recipe.image ?? null) && (image !== null || !recipe.imageStorageId)) return false;
    // Older recipes can have a source URL alongside an attached storage file.
    if (image !== null && recipe.imageStorageId && image === (await ctx.storage.getUrl(recipe.imageStorageId))) return false;

    await ctx.db.patch(id, { image: image ?? undefined, imageStorageId: undefined });
    await deleteUnreferencedRecipeImage(ctx, recipe.imageStorageId);
    return true;
  },
});

/**
 * Drops an uploaded file owned by the caller that never got attached, so a
 * failed `attach` does not leave the blob behind. Foreign or unregistered
 * blobs are rejected; files already referenced by the caller's recipe are
 * left alone.
 */
export const discard = mutation({
  args: { storageId: v.id("_storage") },
  handler: async (ctx, { storageId }) => {
    const user = await requireUser(ctx);
    const pending = await pendingUploadByStorageId(ctx, storageId);
    if (pending) {
      if (pending.userId !== user._id) throw new ConvexError("File not found");
      await ctx.db.delete(pending._id);
      await deleteUnreferencedRecipeImage(ctx, storageId);
      return;
    }
    const referenced = await recipeReferencingImage(ctx, storageId);
    if (referenced && referenced.userId === user._id) {
      return;
    }
    throw new ConvexError("File not found");
  },
});
