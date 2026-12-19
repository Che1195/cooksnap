import { v } from "convex/values";
import type { Infer } from "convex/values";
import type { FunctionArgs } from "convex/server";
import { internal } from "./_generated/api";
import { internalAction, internalMutation, internalQuery } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { deleteUnreferencedRecipeImage } from "./images";
import { checkText, MAX_TEXT } from "./lib/text";
import { difficulty, issueStatus, mealPlanDay, mealType, severity } from "./schema";

async function userByLegacy(ctx: MutationCtx, legacyId: string): Promise<Id<"users">> {
  const user = await ctx.db.query("users").withIndex("by_legacyId", (q) => q.eq("legacyId", legacyId)).unique();
  if (!user) throw new Error(`No migrated user for legacy id ${legacyId}`);
  return user._id;
}

async function recipeByLegacy(ctx: MutationCtx, legacyId: string): Promise<Id<"recipes">> {
  const recipe = await ctx.db.query("recipes").withIndex("by_legacyId", (q) => q.eq("legacyId", legacyId)).unique();
  if (!recipe) throw new Error(`No migrated recipe for legacy id ${legacyId}`);
  return recipe._id;
}

/** Like `recipeByLegacy`, but for rows whose recipe may legitimately be gone. */
async function findRecipe(ctx: MutationCtx, legacyId: string | undefined): Promise<Id<"recipes"> | undefined> {
  if (legacyId === undefined) return undefined;
  const recipe = await ctx.db.query("recipes").withIndex("by_legacyId", (q) => q.eq("legacyId", legacyId)).unique();
  return recipe?._id;
}

/** Like `userByLegacy`, but for reporters who were never linked to Clerk. */
async function findUser(ctx: MutationCtx, legacyId: string | undefined): Promise<Id<"users"> | undefined> {
  if (legacyId === undefined) return undefined;
  const user = await ctx.db.query("users").withIndex("by_legacyId", (q) => q.eq("legacyId", legacyId)).unique();
  return user?._id;
}

function userLinkConflict(email: string, legacyId: string): Error {
  return new Error(`User ${email} is already linked to legacy id ${legacyId}`);
}

async function resolveUserLink(ctx: QueryCtx, legacyId: string, email: string) {
  const byLegacy = await ctx.db.query("users").withIndex("by_legacyId", (q) => q.eq("legacyId", legacyId)).unique();
  if (byLegacy) return byLegacy;
  const byEmail = await ctx.db.query("users").withIndex("by_email", (q) => q.eq("email", email.toLowerCase())).unique();
  if (byEmail?.legacyId !== undefined) throw userLinkConflict(email, byEmail.legacyId);
  return byEmail;
}

export const upsertUser = internalMutation({
  args: { legacyId: v.string(), email: v.string(), displayName: v.optional(v.string()) },
  handler: async (ctx, { legacyId, email, displayName }): Promise<Id<"users"> | null> => {
    // The Supabase profile name is the one the user picked; Clerk's is whatever
    // the identity provider handed over, so the profile wins when it exists.
    const user = await resolveUserLink(ctx, legacyId, email);
    if (!user) return null;
    if (user.legacyId !== legacyId || (displayName !== undefined && user.displayName !== displayName)) {
      await ctx.db.patch(user._id, { legacyId, ...(displayName !== undefined && { displayName }) });
    }
    return user._id;
  },
});

export const upsertRecipe = internalMutation({
  args: {
    legacyId: v.string(),
    userLegacyId: v.string(),
    title: v.string(),
    image: v.optional(v.string()),
    imageStorageId: v.optional(v.id("_storage")),
    sourceUrl: v.string(),
    prepTime: v.optional(v.string()),
    cookTime: v.optional(v.string()),
    totalTime: v.optional(v.string()),
    servings: v.optional(v.string()),
    author: v.optional(v.string()),
    cuisineType: v.optional(v.string()),
    difficulty: v.optional(difficulty),
    rating: v.optional(v.number()),
    isFavorite: v.boolean(),
    notes: v.optional(v.string()),
    ingredients: v.array(v.string()),
    instructions: v.array(v.string()),
    tags: v.array(v.string()),
    createdAt: v.string(),
  },
  handler: async (ctx, { legacyId, userLegacyId, createdAt: _createdAt, ...fields }): Promise<Id<"recipes">> => {
    const userId = await userByLegacy(ctx, userLegacyId);
    const existing = await ctx.db.query("recipes").withIndex("by_legacyId", (q) => q.eq("legacyId", legacyId)).unique();
    if (existing) {
      const { title, sourceUrl, isFavorite, ingredients, instructions, tags } = fields;
      await ctx.db.patch(existing._id, {
        userId,
        title,
        image: fields.image,
        sourceUrl,
        prepTime: fields.prepTime,
        cookTime: fields.cookTime,
        totalTime: fields.totalTime,
        servings: fields.servings,
        author: fields.author,
        cuisineType: fields.cuisineType,
        difficulty: fields.difficulty,
        rating: fields.rating,
        isFavorite,
        notes: fields.notes,
        ingredients,
        instructions,
        tags,
        ...(fields.imageStorageId !== undefined && { imageStorageId: fields.imageStorageId }),
      });
      return existing._id;
    }
    return ctx.db.insert("recipes", { ...fields, userId, legacyId });
  },
});

export const findRecipeByLegacyId = internalQuery({
  args: { legacyId: v.string() },
  returns: v.union(
    v.object({ id: v.id("recipes"), imageStorageId: v.optional(v.id("_storage")) }),
    v.null(),
  ),
  handler: async (ctx, { legacyId }): Promise<{ id: Id<"recipes">; imageStorageId?: Id<"_storage"> } | null> => {
    const r = await ctx.db.query("recipes").withIndex("by_legacyId", (q) => q.eq("legacyId", legacyId)).unique();
    return r ? { id: r._id, imageStorageId: r.imageStorageId } : null;
  },
});

export const findRecipeImageState = internalQuery({
  args: { legacyId: v.string() },
  returns: v.union(
    v.object({
      id: v.id("recipes"),
      imageStorageId: v.optional(v.id("_storage")),
      image: v.optional(v.string()),
    }),
    v.null(),
  ),
  handler: async (
    ctx,
    { legacyId },
  ): Promise<{ id: Id<"recipes">; imageStorageId?: Id<"_storage">; image?: string } | null> => {
    const r = await ctx.db.query("recipes").withIndex("by_legacyId", (q) => q.eq("legacyId", legacyId)).unique();
    return r ? { id: r._id, imageStorageId: r.imageStorageId, image: r.image } : null;
  },
});

/**
 * Attaches a recovered legacy storage image without overwriting any post-cutover
 * recipe fields or undoing a user's image removal/replacement.
 */
export const attachMigratedImage = internalMutation({
  args: {
    legacyId: v.string(),
    expectedImage: v.string(),
    imageStorageId: v.id("_storage"),
  },
  handler: async (ctx, { legacyId, expectedImage, imageStorageId }): Promise<boolean> => {
    const existing = await ctx.db
      .query("recipes")
      .withIndex("by_legacyId", (q) => q.eq("legacyId", legacyId))
      .unique();
    if (!existing || existing.imageStorageId !== undefined || existing.image !== expectedImage) {
      return false;
    }
    await ctx.db.patch(existing._id, { imageStorageId });
    return true;
  },
});

export const cleanupRecipeImage = internalMutation({
  args: { storageId: v.id("_storage") },
  handler: async (ctx, { storageId }) => {
    await deleteUnreferencedRecipeImage(ctx, storageId);
  },
});

const mealPlanKey = v.object({ userId: v.id("users"), date: v.string(), mealType, recipeId: v.id("recipes") });

async function mealPlanExists(ctx: QueryCtx, { userId, date, mealType, recipeId }: Infer<typeof mealPlanKey>): Promise<boolean> {
  const row = await ctx.db.query("mealPlans")
    .withIndex("by_user_date", (q) => q.eq("userId", userId).eq("date", date))
    .filter((q) => q.and(q.eq(q.field("mealType"), mealType), q.eq(q.field("recipeId"), recipeId)))
    .first();
  return row !== null;
}

export const hasMealPlan = internalQuery({ args: mealPlanKey, handler: mealPlanExists });

export const upsertMealPlan = internalMutation({
  args: { userLegacyId: v.string(), recipeLegacyId: v.string(), date: v.string(), mealType, isLeftover: v.boolean(), position: v.number() },
  handler: async (ctx, args): Promise<boolean> => {
    const userId = await userByLegacy(ctx, args.userLegacyId);
    const recipeId = await recipeByLegacy(ctx, args.recipeLegacyId);
    if (await mealPlanExists(ctx, { userId, recipeId, date: args.date, mealType: args.mealType })) return false;
    await ctx.db.insert("mealPlans", { userId, recipeId, date: args.date, mealType: args.mealType, isLeftover: args.isLeftover, position: args.position });
    return true;
  },
});

export const upsertGroup = internalMutation({
  args: { legacyId: v.string(), userLegacyId: v.string(), name: v.string(), icon: v.optional(v.string()), sortOrder: v.number(), isDefault: v.boolean() },
  handler: async (ctx, { legacyId, userLegacyId, ...fields }): Promise<Id<"recipeGroups">> => {
    const userId = await userByLegacy(ctx, userLegacyId);
    const existing = await ctx.db.query("recipeGroups").withIndex("by_legacyId", (q) => q.eq("legacyId", legacyId)).unique();
    if (existing) {
      await ctx.db.patch(existing._id, { ...fields, userId, icon: fields.icon });
      return existing._id;
    }
    if (fields.isDefault) {
      const groups = await ctx.db.query("recipeGroups").withIndex("by_user", (q) => q.eq("userId", userId)).collect();
      const defaultGroup = groups.find((g) => g.isDefault === true && g.legacyId === undefined);
      if (defaultGroup) {
        await ctx.db.patch(defaultGroup._id, { ...fields, icon: fields.icon, legacyId });
        return defaultGroup._id;
      }
    }
    return ctx.db.insert("recipeGroups", { ...fields, userId, legacyId });
  },
});

export const dedupeDefaultGroups = internalMutation({
  args: { userLegacyId: v.string() },
  handler: async (ctx, { userLegacyId }): Promise<number> => {
    const userId = await findUser(ctx, userLegacyId);
    if (!userId) return 0;
    const groups = await ctx.db.query("recipeGroups").withIndex("by_user", (q) => q.eq("userId", userId)).collect();
    const defaults = groups.filter((g) => g.isDefault === true);
    if (defaults.length < 2 || defaults.filter((g) => g.legacyId !== undefined).length !== 1) return 0;
    let deleted = 0;
    for (const group of defaults) {
      if (group.legacyId !== undefined) continue;
      const member = await ctx.db.query("recipeGroupMembers").withIndex("by_group", (q) => q.eq("groupId", group._id)).first();
      if (member) continue;
      await ctx.db.delete(group._id);
      deleted++;
    }
    return deleted;
  },
});

export const upsertGroupMember = internalMutation({
  args: { groupLegacyId: v.string(), recipeLegacyId: v.string() },
  handler: async (ctx, { groupLegacyId, recipeLegacyId }) => {
    const group = await ctx.db.query("recipeGroups").withIndex("by_legacyId", (q) => q.eq("legacyId", groupLegacyId)).unique();
    if (!group) throw new Error(`No migrated group for legacy id ${groupLegacyId}`);
    const recipeId = await recipeByLegacy(ctx, recipeLegacyId);
    const recipe = await ctx.db.get(recipeId);
    if (!recipe || recipe.userId !== group.userId) {
      throw new Error(`Recipe ${recipeLegacyId} does not belong to group owner for ${groupLegacyId}`);
    }
    const rows = await ctx.db.query("recipeGroupMembers").withIndex("by_group", (q) => q.eq("groupId", group._id)).collect();
    if (rows.some((r) => r.recipeId === recipeId)) return;
    await ctx.db.insert("recipeGroupMembers", { groupId: group._id, recipeId });
  },
});

export const upsertIssueReportMember = internalMutation({
  args: { userLegacyId: v.string() },
  handler: async (ctx, { userLegacyId }) => {
    const userId = await userByLegacy(ctx, userLegacyId);
    const existing = await ctx.db.query("issueReportMembers").withIndex("by_user", (q) => q.eq("userId", userId)).unique();
    if (!existing) await ctx.db.insert("issueReportMembers", { userId });
  },
});

export const upsertTemplate = internalMutation({
  args: { legacyId: v.string(), userLegacyId: v.string(), name: v.string(), days: v.record(v.string(), mealPlanDay) },
  handler: async (ctx, { legacyId, userLegacyId, name, days }) => {
    const userId = await userByLegacy(ctx, userLegacyId);
    const existing = await ctx.db
      .query("mealTemplates")
      .withIndex("by_legacyId", (q) => q.eq("legacyId", legacyId).eq("userId", userId))
      .first();
    if (existing) {
      await ctx.db.patch(existing._id, { name, days });
      return existing._id;
    }
    return ctx.db.insert("mealTemplates", { userId, name, days, legacyId });
  },
});

function normalizeListText(value: unknown): { text: string; truncated: boolean } | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.length <= MAX_TEXT) return { text: checkText(trimmed), truncated: false };

  let end = 0;
  for (const codePoint of trimmed) {
    if (end + codePoint.length > MAX_TEXT) break;
    end += codePoint.length;
  }
  return { text: checkText(trimmed.slice(0, end).trimEnd()), truncated: true };
}

function prepareListText(value: unknown, counts: { skippedBlank: number; truncated: number }): string | undefined {
  const item = normalizeListText(value);
  if (!item) {
    counts.skippedBlank++;
    return undefined;
  }
  if (item.truncated) counts.truncated++;
  return item.text;
}

/**
 * Shopping, grocery and checked-ingredient rows carry no stable key we could
 * store, so these three imports are all-or-nothing per user: the first run
 * imports the user's rows, and any later run finds rows already there and
 * leaves them alone rather than duplicating them. Returns the number inserted.
 */
export const upsertShoppingItems = internalMutation({
  args: {
    userLegacyId: v.string(),
    items: v.array(v.object({ text: v.string(), checked: v.boolean(), recipeLegacyId: v.optional(v.string()) })),
  },
  handler: async (ctx, { userLegacyId, items }): Promise<number> => {
    const userId = await userByLegacy(ctx, userLegacyId);
    const existing = await ctx.db.query("shoppingItems").withIndex("by_user", (q) => q.eq("userId", userId)).first();
    if (existing) return 0;
    let written = 0;
    for (const item of items) {
      const normalized = normalizeListText(item.text);
      if (!normalized) continue;
      // An unmigrated recipe drops the link, not the line: the text is the
      // part the user shops from.
      const recipeId = await findRecipe(ctx, item.recipeLegacyId);
      await ctx.db.insert("shoppingItems", { userId, text: normalized.text, checked: item.checked, recipeId });
      written++;
    }
    return written;
  },
});

export const upsertGroceryItems = internalMutation({
  args: { userLegacyId: v.string(), items: v.array(v.object({ text: v.string(), checked: v.boolean() })) },
  handler: async (ctx, { userLegacyId, items }): Promise<number> => {
    const userId = await userByLegacy(ctx, userLegacyId);
    const existing = await ctx.db.query("groceryItems").withIndex("by_user", (q) => q.eq("userId", userId)).first();
    if (existing) return 0;
    let written = 0;
    for (const item of items) {
      const normalized = normalizeListText(item.text);
      if (!normalized) continue;
      await ctx.db.insert("groceryItems", { userId, text: normalized.text, checked: item.checked });
      written++;
    }
    return written;
  },
});

export const upsertCheckedIngredients = internalMutation({
  args: {
    userLegacyId: v.string(),
    items: v.array(v.object({ recipeLegacyId: v.string(), ingredientIndex: v.number() })),
  },
  handler: async (ctx, { userLegacyId, items }): Promise<number> => {
    const userId = await userByLegacy(ctx, userLegacyId);
    const existing = await ctx.db.query("checkedIngredients").withIndex("by_user_recipe", (q) => q.eq("userId", userId)).first();
    if (existing) return 0;
    let written = 0;
    for (const item of items) {
      // A tick belongs to an ingredient of a specific recipe: with no recipe
      // it has nothing to point at, so it is dropped.
      const recipeId = await findRecipe(ctx, item.recipeLegacyId);
      if (!recipeId) continue;
      await ctx.db.insert("checkedIngredients", { userId, recipeId, ingredientIndex: item.ingredientIndex });
      written++;
    }
    return written;
  },
});

export const upsertIssueReport = internalMutation({
  args: {
    legacyId: v.string(),
    reporterLegacyId: v.optional(v.string()),
    reporterEmail: v.optional(v.string()),
    title: v.string(),
    description: v.string(),
    steps: v.optional(v.string()),
    expected: v.optional(v.string()),
    actual: v.optional(v.string()),
    pageUrl: v.optional(v.string()),
    severity,
    status: issueStatus,
  },
  handler: async (ctx, { legacyId, reporterLegacyId, ...fields }): Promise<Id<"issueReports">> => {
    // A reporter who never made it to Clerk leaves the report anonymous; the
    // email is kept either way so triage still knows who to answer.
    const reporterId = await findUser(ctx, reporterLegacyId);
    const existing = await ctx.db.query("issueReports").withIndex("by_legacyId", (q) => q.eq("legacyId", legacyId)).unique();
    if (existing) {
      await ctx.db.patch(existing._id, { ...fields, reporterId });
      return existing._id;
    }
    return ctx.db.insert("issueReports", { ...fields, reporterId, legacyId });
  },
});

export const previewUserLink = internalQuery({
  args: { legacyId: v.string(), email: v.string() },
  handler: async (ctx, { legacyId, email }): Promise<Id<"users"> | null> => {
    const user = await resolveUserLink(ctx, legacyId, email);
    return user?._id ?? null;
  },
});

type Row = Record<string, unknown>;

type SupabaseConfig = { base: string; key: string };

class MigrationConfigurationError extends Error {
  constructor(missing: string[]) {
    super(`Missing migration configuration: ${missing.join(", ")}`);
    this.name = "MigrationConfigurationError";
  }
}

function supabaseConfig(): SupabaseConfig {
  const base = process.env.SUPABASE_URL?.trim();
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!base || !key) {
    const missing = [];
    if (!base) missing.push("SUPABASE_URL");
    if (!key) missing.push("SUPABASE_SERVICE_ROLE_KEY");
    throw new MigrationConfigurationError(missing);
  }
  return { base, key };
}

async function sbFetchAll({ base, key }: SupabaseConfig, table: string, order: string): Promise<Row[]> {
  const rows: Row[] = [];
  for (let offset = 0; ; offset += 1000) {
    const res = await fetch(`${base}/rest/v1/${table}?select=*&order=${order}`, {
      headers: { apikey: key, Authorization: `Bearer ${key}`, "Range-Unit": "items", Range: `${offset}-${offset + 999}` },
    });
    if (res.status === 416) break;
    if (!res.ok) throw new Error(`Supabase ${table} ${res.status}`);
    const page = (await res.json()) as Row[];
    rows.push(...page);
    if (page.length < 1000) break;
  }
  return rows;
}

type SupabaseUser = { id: string; email: string };

async function sbUsers({ base, key }: SupabaseConfig): Promise<SupabaseUser[]> {
  const users: SupabaseUser[] = [];
  const perPage = 1000;
  for (let page = 1; ; page++) {
    const res = await fetch(`${base}/auth/v1/admin/users?per_page=${perPage}&page=${page}`, {
      headers: { apikey: key, Authorization: `Bearer ${key}` },
    });
    if (!res.ok) throw new Error(`Supabase auth users ${res.status}`);
    const body = (await res.json()) as { users: SupabaseUser[] };
    users.push(...body.users);
    if (body.users.length < perPage) return users;
  }
}

const str = (v: unknown): string | undefined => (typeof v === "string" && v.length > 0 ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === "number" ? v : undefined);

const mealSlots = ["breakfast", "lunch", "dinner", "snack"] as const;
type TemplateDay = Infer<typeof mealPlanDay>;
type TemplateEntry = TemplateDay["breakfast"][number];

function normalizeTemplateDay(day: unknown): TemplateDay {
  const normalized: TemplateDay = { breakfast: [], lunch: [], dinner: [], snack: [] };
  if (day && typeof day === "object") {
    const fields = day as Row;
    const leftovers = fields.leftovers as Partial<Record<keyof TemplateDay, unknown>> | null | undefined;
    for (const slot of mealSlots) {
      const value = fields[slot];
      if (typeof value === "string" && value.trim()) {
        normalized[slot].push({ recipeId: value, isLeftover: leftovers?.[slot] === true, position: 0 });
      } else if (Array.isArray(value)) {
        for (const rawEntry of value as unknown[]) {
          if (!rawEntry || typeof rawEntry !== "object") continue;
          const { recipeId, isLeftover, position } = rawEntry as Row;
          if (typeof recipeId !== "string" || !recipeId.trim()) continue;
          normalized[slot].push({ recipeId, isLeftover: isLeftover === true, position: num(position) ?? 0 });
        }
      }
    }
  }
  return normalized;
}

export const run = internalAction({
  args: { apply: v.boolean(), skipUnmatched: v.boolean() },
  handler: async (ctx, { apply, skipUnmatched }) => {
    const config = supabaseConfig();
    const fetchTable = (table: string, order: string) => sbFetchAll(config, table, order);
    const summary = {
      users: { read: 0, linked: 0, unmatched: [] as string[] },
      recipes: { read: 0, written: 0 },
      // In dry run, images.copied means "would copy".
      images: { copied: 0, failed: [] as string[] },
      mealPlans: { read: 0, written: 0, skipped: 0 },
      groups: { read: 0, written: 0, dedupedDefaults: 0 },
      groupMembers: { read: 0, written: 0 },
      issueMembers: { read: 0, written: 0 },
      templates: { read: 0, written: 0, droppedEntries: 0 },
      shoppingItems: { read: 0, written: 0, skippedBlank: 0, truncated: 0 },
      groceryItems: { read: 0, written: 0, skippedBlank: 0, truncated: 0 },
      checkedIngredients: { read: 0, written: 0 },
      issueReports: { read: 0, written: 0 },
    };

    // 1. users (display names come from the profiles table, not auth)
    const [users, profiles] = await Promise.all([sbUsers(config), fetchTable("profiles", "id")]);
    const displayNames = new Map<string, string>();
    for (const row of profiles) {
      const name = str(row.display_name);
      if (name !== undefined) displayNames.set(String(row.id), name);
    }
    summary.users.read = users.length;
    const linked = new Map<string, Id<"users">>();
    const claimedUserIds = new Map<Id<"users">, string>();
    for (const u of users) {
      const email = u.email.toLowerCase();
      const link = { legacyId: u.id, email };
      const id: Id<"users"> | null = apply
        ? await ctx.runMutation(internal.migration.upsertUser, { ...link, displayName: displayNames.get(u.id) })
        : linked.get(u.id) ?? await ctx.runQuery(internal.migration.previewUserLink, link);
      if (id) {
        if (!apply) {
          const claimed = claimedUserIds.get(id);
          if (claimed !== undefined && claimed !== u.id) throw userLinkConflict(email, claimed);
          claimedUserIds.set(id, u.id);
        }
        linked.set(u.id, id);
        summary.users.linked++;
      } else summary.users.unmatched.push(u.email);
    }
    if (apply && summary.users.unmatched.length > 0 && !skipUnmatched) {
      throw new Error(`Unmatched Supabase users: ${summary.users.unmatched.join(", ")}. Create them in Clerk or pass skipUnmatched=true.`);
    }
    const ok = (userId: unknown) => typeof userId === "string" && linked.has(userId);

    // 2. recipes with embedded lists
    const [recipes, ingredients, instructions, tags] = await Promise.all([
      fetchTable("recipes", "created_at,id"),
      fetchTable("recipe_ingredients", "sort_order,id"),
      fetchTable("recipe_instructions", "sort_order,id"),
      fetchTable("recipe_tags", "id"),
    ]);
    summary.recipes.read = recipes.length;
    const byRecipe = <T extends Row>(rows: T[]) => {
      const m = new Map<string, T[]>();
      for (const r of rows) (m.get(String(r.recipe_id)) ?? m.set(String(r.recipe_id), []).get(String(r.recipe_id))!).push(r);
      return m;
    };
    const ingBy = byRecipe(ingredients), insBy = byRecipe(instructions), tagBy = byRecipe(tags);
    const bucketPrefix = `${config.base}/storage/v1/object/public/recipe-images/`;
    const eligibleRecipeIds = new Set<string>();

    for (const r of recipes) {
      if (!ok(r.user_id)) continue;
      const legacyId = String(r.id);
      let imageStorageId: Id<"_storage"> | undefined;
      const image = str(r.image);
      const payload = {
        legacyId,
        userLegacyId: String(r.user_id),
        title: String(r.title),
        image,
        sourceUrl: str(r.source_url) ?? "",
        prepTime: str(r.prep_time), cookTime: str(r.cook_time), totalTime: str(r.total_time),
        servings: str(r.servings), author: str(r.author), cuisineType: str(r.cuisine_type),
        difficulty: r.difficulty === "Easy" || r.difficulty === "Medium" || r.difficulty === "Hard" ? r.difficulty : undefined,
        rating: num(r.rating),
        isFavorite: r.is_favorite === true,
        notes: str(r.notes),
        ingredients: (ingBy.get(legacyId) ?? []).sort((a, b) => Number(a.sort_order) - Number(b.sort_order)).map((x) => String(x.text)),
        instructions: (insBy.get(legacyId) ?? []).sort((a, b) => Number(a.sort_order) - Number(b.sort_order)).map((x) => String(x.text)),
        tags: (tagBy.get(legacyId) ?? []).map((x) => String(x.tag)),
        createdAt: String(r.created_at),
      } satisfies FunctionArgs<typeof internal.migration.upsertRecipe>;
      const isBucketImage = image !== undefined && image.startsWith(bucketPrefix);
      if (isBucketImage) {
        const existing = await ctx.runQuery(internal.migration.findRecipeByLegacyId, { legacyId });
        if (!existing || existing.imageStorageId === undefined) {
          if (apply) {
            try {
              const res = await fetch(image);
              if (!res.ok) throw new Error(String(res.status));
              imageStorageId = await ctx.storage.store(await res.blob());
            } catch (e) {
              summary.images.failed.push(`${legacyId}: ${e instanceof Error ? e.message : String(e)}`);
            }
          } else summary.images.copied++;
        }
      }
      if (apply) {
        try {
          await ctx.runMutation(internal.migration.upsertRecipe, { ...payload, imageStorageId });
        } catch (error) {
          if (imageStorageId !== undefined) {
            try {
              await ctx.runMutation(internal.migration.cleanupRecipeImage, { storageId: imageStorageId });
            } catch (cleanupError) {
              console.error("Migration recipe image cleanup failed", legacyId, cleanupError);
            }
          }
          throw error;
        }
        if (imageStorageId !== undefined) summary.images.copied++;
      } else {
        eligibleRecipeIds.add(legacyId);
      }
      summary.recipes.written++;
      if (summary.recipes.written % 25 === 0) {
        console.log(`Migration ${apply ? "apply" : "dry run"}: ${summary.recipes.written} recipes processed`);
      }
    }

    // 3. groups, members
    const groups = await fetchTable("recipe_groups", "sort_order,id");
    summary.groups.read = groups.length;
    for (const g of groups) {
      if (!ok(g.user_id)) continue;
      if (apply) await ctx.runMutation(internal.migration.upsertGroup, {
        legacyId: String(g.id), userLegacyId: String(g.user_id), name: String(g.name), icon: str(g.icon),
        sortOrder: num(g.sort_order) ?? 0, isDefault: g.is_default === true,
      });
      summary.groups.written++;
    }
    if (apply) {
      for (const userLegacyId of linked.keys()) {
        summary.groups.dedupedDefaults += await ctx.runMutation(internal.migration.dedupeDefaultGroups, { userLegacyId });
      }
    }
    const groupIds = new Set(groups.filter((g) => ok(g.user_id)).map((g) => String(g.id)));
    const members = await fetchTable("recipe_group_members", "id");
    summary.groupMembers.read = members.length;
    for (const m of members) {
      if (!groupIds.has(String(m.group_id))) continue;
      if (apply) await ctx.runMutation(internal.migration.upsertGroupMember, { groupLegacyId: String(m.group_id), recipeLegacyId: String(m.recipe_id) });
      summary.groupMembers.written++;
    }

    // 4. meal plans
    const storedRecipeIds = new Map<string, Id<"recipes"> | undefined>();
    const findStoredRecipeId = async (legacyId: string): Promise<Id<"recipes"> | undefined> => {
      if (!storedRecipeIds.has(legacyId)) {
        const recipe = await ctx.runQuery(internal.migration.findRecipeByLegacyId, { legacyId });
        storedRecipeIds.set(legacyId, recipe?.id);
      }
      return storedRecipeIds.get(legacyId);
    };
    const plans = await fetchTable("meal_plans", "date,id");
    summary.mealPlans.read = plans.length;
    const seenPlans = new Set<string>();
    for (const p of plans) {
      const userLegacyId = str(p.user_id);
      if (userLegacyId === undefined) continue;
      const userId = linked.get(userLegacyId);
      if (!userId) continue;
      const mt = p.meal_type;
      if (mt !== "breakfast" && mt !== "lunch" && mt !== "dinner" && mt !== "snack") continue;
      const recipeLegacyId = String(p.recipe_id);
      const date = String(p.date);
      let written: boolean;
      if (apply) {
        written = await ctx.runMutation(internal.migration.upsertMealPlan, {
          userLegacyId, recipeLegacyId, date, mealType: mt,
          isLeftover: p.is_leftover === true, position: num(p.position) ?? 0,
        });
      } else {
        const key = JSON.stringify([userId, date, mt, recipeLegacyId]);
        if (seenPlans.has(key)) {
          summary.mealPlans.skipped++;
          continue;
        }
        const recipeId = await findStoredRecipeId(recipeLegacyId);
        if (!recipeId && !eligibleRecipeIds.has(recipeLegacyId)) {
          throw new Error(`No migrated recipe for legacy id ${recipeLegacyId}`);
        }
        written = !recipeId || !(await ctx.runQuery(internal.migration.hasMealPlan, { userId, date, mealType: mt, recipeId }));
        seenPlans.add(key);
      }
      if (written) summary.mealPlans.written++; else summary.mealPlans.skipped++;
    }

    // 5. templates (recipe ids inside days are remapped)
    const templates = await fetchTable("meal_templates", "created_at,id");
    summary.templates.read = templates.length;
    for (const t of templates) {
      if (!ok(t.user_id)) continue;
      const template = t.template && typeof t.template === "object" ? t.template as Row : {};
      const remapped: Record<string, TemplateDay> = {};
      for (const [weekday, day] of Object.entries(template)) {
        const normalized = normalizeTemplateDay(day);
        for (const slot of mealSlots) {
          const entries: TemplateEntry[] = [];
          for (const entry of normalized[slot]) {
            const recipeId = !apply && eligibleRecipeIds.has(entry.recipeId)
              ? entry.recipeId
              : await findStoredRecipeId(entry.recipeId);
            if (recipeId) entries.push({ ...entry, recipeId });
            else summary.templates.droppedEntries++;
          }
          normalized[slot] = entries;
        }
        remapped[weekday] = normalized;
      }
      if (apply) await ctx.runMutation(internal.migration.upsertTemplate, { legacyId: String(t.id), userLegacyId: String(t.user_id), name: String(t.name), days: remapped });
      summary.templates.written++;
    }

    // 6. issue report members
    const issueMembers = await fetchTable("issue_report_members", "user_id");
    summary.issueMembers.read = issueMembers.length;
    for (const m of issueMembers) {
      if (!ok(m.user_id)) continue;
      if (apply) await ctx.runMutation(internal.migration.upsertIssueReportMember, { userLegacyId: String(m.user_id) });
      summary.issueMembers.written++;
    }

    // 7. shopping items, grocery items, checked ingredients — imported per
    // user, and skipped for a user who already has rows in that table (see
    // the mutations). In dry run `written` counts eligible rows; in apply mode
    // it counts the rows actually inserted, so a re-run reports 0.
    const byUser = (rows: Row[]): Map<string, Row[]> => {
      const m = new Map<string, Row[]>();
      for (const row of rows) {
        if (!ok(row.user_id)) continue;
        const key = String(row.user_id);
        const list = m.get(key) ?? [];
        list.push(row);
        m.set(key, list);
      }
      return m;
    };

    const shopping = await fetchTable("shopping_items", "id");
    summary.shoppingItems.read = shopping.length;
    for (const [userLegacyId, rows] of byUser(shopping)) {
      const items = rows.flatMap((row) => {
        const text = prepareListText(row.text, summary.shoppingItems);
        return text === undefined ? [] : [{ text, checked: row.checked === true, recipeLegacyId: str(row.recipe_id) }];
      });
      summary.shoppingItems.written += apply
        ? await ctx.runMutation(internal.migration.upsertShoppingItems, { userLegacyId, items })
        : items.length;
    }

    const grocery = await fetchTable("grocery_items", "created_at,id");
    summary.groceryItems.read = grocery.length;
    for (const [userLegacyId, rows] of byUser(grocery)) {
      const items = rows.flatMap((row) => {
        const text = prepareListText(row.text, summary.groceryItems);
        return text === undefined ? [] : [{ text, checked: row.checked === true }];
      });
      summary.groceryItems.written += apply
        ? await ctx.runMutation(internal.migration.upsertGroceryItems, { userLegacyId, items })
        : items.length;
    }

    const checked = await fetchTable("checked_ingredients", "id");
    summary.checkedIngredients.read = checked.length;
    for (const [userLegacyId, rows] of byUser(checked)) {
      summary.checkedIngredients.written += apply
        ? await ctx.runMutation(internal.migration.upsertCheckedIngredients, {
            userLegacyId,
            items: rows.flatMap((r) => {
              const recipeLegacyId = str(r.recipe_id);
              return recipeLegacyId === undefined ? [] : [{ recipeLegacyId, ingredientIndex: num(r.ingredient_index) ?? 0 }];
            }),
          })
        : rows.length;
    }

    // 8. issue reports — shared across the household, so they are keyed by
    // legacyId rather than by user, and an unlinked reporter goes anonymous.
    const reports = await fetchTable("issue_reports", "created_at,id");
    summary.issueReports.read = reports.length;
    for (const r of reports) {
      const sev = r.severity;
      const status = r.status;
      if (sev !== "low" && sev !== "medium" && sev !== "high") continue;
      if (status !== "open" && status !== "in_progress" && status !== "resolved") continue;
      if (apply) {
        await ctx.runMutation(internal.migration.upsertIssueReport, {
          legacyId: String(r.id),
          reporterLegacyId: ok(r.reporter_id) ? String(r.reporter_id) : undefined,
          reporterEmail: str(r.reporter_email),
          title: String(r.title),
          description: String(r.description),
          steps: str(r.steps),
          expected: str(r.expected),
          actual: str(r.actual),
          pageUrl: str(r.page_url),
          severity: sev,
          status,
        });
      }
      summary.issueReports.written++;
    }

    return summary;
  },
});

/**
 * Post-cutover image recovery: copies only missing legacy bucket images onto
 * already-migrated recipes without overwriting any destination recipe edits or
 * restoring images the user removed or replaced after cutover.
 */
export const recoverImages = internalAction({
  args: { apply: v.boolean() },
  handler: async (ctx, { apply }) => {
    const config = supabaseConfig();
    const recipes = await sbFetchAll(config, "recipes", "created_at,id");
    const bucketPrefix = `${config.base}/storage/v1/object/public/recipe-images/`;
    const summary = {
      read: recipes.length,
      copied: 0,
      skipped: 0,
      failed: [] as string[],
    };

    for (const r of recipes) {
      const legacyId = String(r.id);
      const image = str(r.image);
      if (image === undefined || !image.startsWith(bucketPrefix)) {
        summary.skipped++;
        continue;
      }
      const existing = await ctx.runQuery(internal.migration.findRecipeImageState, { legacyId });
      if (!existing || existing.imageStorageId !== undefined || existing.image !== image) {
        summary.skipped++;
        continue;
      }
      if (!apply) {
        summary.copied++;
        continue;
      }
      let imageStorageId: Id<"_storage"> | undefined;
      try {
        const res = await fetch(image);
        if (!res.ok) throw new Error(String(res.status));
        imageStorageId = await ctx.storage.store(await res.blob());
      } catch (e) {
        summary.failed.push(`${legacyId}: ${e instanceof Error ? e.message : String(e)}`);
        continue;
      }
      try {
        const attached = await ctx.runMutation(internal.migration.attachMigratedImage, {
          legacyId,
          expectedImage: image,
          imageStorageId,
        });
        if (attached) {
          summary.copied++;
        } else {
          summary.skipped++;
          await ctx.runMutation(internal.migration.cleanupRecipeImage, { storageId: imageStorageId });
        }
      } catch (error) {
        try {
          await ctx.runMutation(internal.migration.cleanupRecipeImage, { storageId: imageStorageId });
        } catch (cleanupError) {
          console.error("Migration image recovery cleanup failed", legacyId, cleanupError);
        }
        throw error;
      }
    }

    return summary;
  },
});
