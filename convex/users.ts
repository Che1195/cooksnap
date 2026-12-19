import { ConvexError, v } from "convex/values";
import { mutation, query } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { getAccountDeletion, requireUser } from "./lib/auth";
import { isoFromCreation } from "./lib/shape";
import type { Profile } from "../src/types";
import { deleteUnreferencedRecipeImage } from "./images";
import {
  getServerProofSecret,
  verifyServerProof,
} from "../src/lib/server-proof";

export const ensure = mutation({
  args: {},
  handler: async (ctx): Promise<Id<"users">> => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) throw new ConvexError("Unauthenticated");
    if (await getAccountDeletion(ctx, identity.subject)) {
      throw new ConvexError("Account deletion in progress");
    }
    const existing = await ctx.db
      .query("users")
      .withIndex("by_clerkId", (q) => q.eq("clerkId", identity.subject))
      .unique();
    const email = (identity.email ?? "").toLowerCase();
    const avatarUrl = identity.pictureUrl ?? undefined;
    if (existing && (existing.email !== email || existing.avatarUrl !== avatarUrl)) {
      await ctx.db.patch(existing._id, { email, avatarUrl });
    }
    const userId = existing?._id ??
      await ctx.db.insert("users", {
        clerkId: identity.subject,
        email,
        displayName: identity.name ?? undefined,
        avatarUrl,
      });
    const defaultGroup = existing &&
      await ctx.db
        .query("recipeGroups")
        .withIndex("by_user", (q) => q.eq("userId", userId))
        .filter((q) => q.eq(q.field("isDefault"), true))
        .first();
    if (!defaultGroup) {
      await ctx.db.insert("recipeGroups", {
        userId,
        name: "Favorites",
        sortOrder: 0,
        isDefault: true,
      });
    }
    return userId;
  },
});

export const current = query({
  args: {},
  handler: async (ctx): Promise<Profile | null> => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) return null;
    if (await getAccountDeletion(ctx, identity.subject)) return null;
    const user = await ctx.db
      .query("users")
      .withIndex("by_clerkId", (q) => q.eq("clerkId", identity.subject))
      .unique();
    if (!user) return null;
    return {
      id: user._id,
      email: user.email,
      displayName: user.displayName ?? null,
      avatarUrl: user.avatarUrl ?? null,
      reviewBeforeSaving: user.reviewBeforeSaving ?? true,
      createdAt: isoFromCreation(user._creationTime),
      updatedAt: isoFromCreation(user._creationTime),
    };
  },
});

export const updateDisplayName = mutation({
  args: { displayName: v.string() },
  handler: async (ctx, { displayName }) => {
    const user = await requireUser(ctx);
    const trimmed = displayName.trim();
    if (trimmed.length === 0 || trimmed.length > 80)
      throw new ConvexError("Display name must be 1–80 characters");
    await ctx.db.patch(user._id, { displayName: trimmed });
  },
});

export const updateImportPreference = mutation({
  args: { reviewBeforeSaving: v.boolean() },
  handler: async (ctx, { reviewBeforeSaving }) => {
    const user = await requireUser(ctx);
    await ctx.db.patch(user._id, { reviewBeforeSaving });
  },
});

export const isIssueMember = query({
  args: {},
  handler: async (ctx): Promise<boolean> => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) return false;
    if (await getAccountDeletion(ctx, identity.subject)) return false;
    const user = await ctx.db
      .query("users")
      .withIndex("by_clerkId", (q) => q.eq("clerkId", identity.subject))
      .unique();
    if (!user) return false;
    const member = await ctx.db
      .query("issueReportMembers")
      .withIndex("by_user", (q) => q.eq("userId", user._id))
      .unique();
    return member !== null;
  },
});

export async function purgeUser(
  ctx: MutationCtx,
  userId: Id<"users">,
): Promise<void> {
  for (const upload of await ctx.db
    .query("pendingImageUploads")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .collect()) {
    await ctx.db.delete(upload._id);
    await deleteUnreferencedRecipeImage(ctx, upload.storageId);
  }
  for (const attempt of await ctx.db
    .query("importAttempts")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .collect()) {
    await ctx.db.delete(attempt._id);
  }
  const recipes = await ctx.db
    .query("recipes")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .collect();
  for (const recipe of recipes) {
    for (const m of await ctx.db
      .query("recipeGroupMembers")
      .withIndex("by_recipe", (q) => q.eq("recipeId", recipe._id))
      .collect()) {
      await ctx.db.delete(m._id);
    }
    for (const c of await ctx.db
      .query("checkedIngredients")
      .withIndex("by_recipe", (q) => q.eq("recipeId", recipe._id))
      .collect()) {
      await ctx.db.delete(c._id);
    }
    await ctx.db.delete(recipe._id);
    await deleteUnreferencedRecipeImage(ctx, recipe.imageStorageId);
  }
  const mealPlans = await ctx.db
    .query("mealPlans")
    .withIndex("by_user_date", (q) => q.eq("userId", userId))
    .collect();
  for (const plan of mealPlans) await ctx.db.delete(plan._id);
  const checkedIngredients = await ctx.db
    .query("checkedIngredients")
    .withIndex("by_user_recipe", (q) => q.eq("userId", userId))
    .collect();
  for (const ingredient of checkedIngredients)
    await ctx.db.delete(ingredient._id);
  for (const table of [
    "imageUploadAttempts",
    "mealTemplates",
    "shoppingItems",
    "groceryItems",
    "recipeGroups",
    "issueReportMembers",
  ] as const) {
    const rows = await ctx.db
      .query(table)
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .collect();
    for (const row of rows) await ctx.db.delete(row._id);
  }
  const reports = await ctx.db
    .query("issueReports")
    .withIndex("by_reporter", (q) => q.eq("reporterId", userId))
    .collect();
  for (const report of reports) {
    await ctx.db.patch(report._id, {
      reporterId: undefined,
      reporterEmail: undefined,
    });
  }
  await ctx.db.delete(userId);
}

export const deleteAccount = mutation({
  args: {},
  handler: async (ctx) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) throw new ConvexError("Unauthenticated");
    const now = Date.now();
    // Record durable pending deletion before purging user data so no concurrent
    // or retrying session can reprovision or write while Clerk deletion runs.
    let deletion = await getAccountDeletion(ctx, identity.subject);
    if (!deletion) {
      const deletionId = await ctx.db.insert("accountDeletions", {
        clerkId: identity.subject,
        status: "pending",
        requestedAt: now,
      });
      deletion = (await ctx.db.get(deletionId))!;
    }
    const user = await ctx.db
      .query("users")
      .withIndex("by_clerkId", (q) => q.eq("clerkId", identity.subject))
      .unique();
    if (user) {
      await purgeUser(ctx, user._id);
    }
    if (deletion.dataPurgedAt === undefined) {
      await ctx.db.patch(deletion._id, { dataPurgedAt: now });
    }
    return { deleted: true as const, status: deletion.status };
  },
});

export const completeAccountDeletion = mutation({
  args: { serverProof: v.string() },
  handler: async (ctx, { serverProof }) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) throw new ConvexError("Unauthenticated");
    const secret = getServerProofSecret();
    if (!secret) throw new ConvexError("Server deletion completion is not configured");
    const valid = await verifyServerProof(
      "account:complete-deletion",
      identity.subject,
      identity.subject,
      serverProof,
      secret,
    );
    if (!valid) throw new ConvexError("Unauthorized server deletion completion");
    const now = Date.now();
    const existing = await getAccountDeletion(ctx, identity.subject);
    if (existing) {
      if (existing.status !== "completed") {
        await ctx.db.patch(existing._id, {
          status: "completed",
          dataPurgedAt: existing.dataPurgedAt ?? now,
          completedAt: now,
        });
      }
      return { completed: true as const };
    }
    await ctx.db.insert("accountDeletions", {
      clerkId: identity.subject,
      status: "completed",
      requestedAt: now,
      dataPurgedAt: now,
      completedAt: now,
    });
    return { completed: true as const };
  },
});
