import { ConvexError, v } from "convex/values";
import { mutation } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { requireOwnedRecipe, requireUser } from "./lib/auth";

function recipeReferencingImage(ctx: MutationCtx, storageId: Id<"_storage">) {
  return ctx.db
    .query("recipes")
    .withIndex("by_imageStorageId", (q) => q.eq("imageStorageId", storageId))
    .first();
}

export async function deleteUnreferencedRecipeImage(ctx: MutationCtx, storageId?: Id<"_storage">) {
  if (storageId && !(await recipeReferencingImage(ctx, storageId))) {
    await ctx.storage.delete(storageId);
  }
}

export const generateUploadUrl = mutation({
  args: {},
  handler: async (ctx): Promise<string> => {
    await requireUser(ctx);
    return ctx.storage.generateUploadUrl();
  },
});

export const attach = mutation({
  args: { recipeId: v.id("recipes"), storageId: v.id("_storage"), expectedImage: v.union(v.string(), v.null()) },
  handler: async (ctx, { recipeId, storageId, expectedImage }): Promise<string> => {
    const user = await requireUser(ctx);
    const recipe = await requireOwnedRecipe(ctx, user._id, recipeId);
    // Compare inside the mutation so edits made during download/upload win.
    // The caller must supply the source it started saving, not a fresh read.
    if ((recipe.image ?? null) !== expectedImage) throw new ConvexError("Recipe image changed");
    if (await recipeReferencingImage(ctx, storageId)) throw new ConvexError("File not found");
    const url = await ctx.storage.getUrl(storageId);
    if (!url) throw new ConvexError("Uploaded file not found");
    await ctx.db.patch(recipeId, { imageStorageId: storageId, image: url });
    await deleteUnreferencedRecipeImage(ctx, recipe.imageStorageId);
    return url;
  },
});

export const setRecipeImage = mutation({
  args: { id: v.id("recipes"), image: v.union(v.string(), v.null()) },
  handler: async (ctx, { id, image }): Promise<boolean> => {
    const user = await requireUser(ctx);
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
 * Drops an uploaded file that never got attached, so a failed `attach` does
 * not leave the blob behind. A file some recipe already points at is left
 * alone — this is cleanup, not a delete API.
 */
export const discard = mutation({
  args: { storageId: v.id("_storage") },
  handler: async (ctx, { storageId }) => {
    await requireUser(ctx);
    await deleteUnreferencedRecipeImage(ctx, storageId);
  },
});
