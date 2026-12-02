import { ConvexError, v } from "convex/values";
import { mutation, query } from "./_generated/server";
import type { MutationCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { requireOwnedRecipe, requireUser } from "./lib/auth";
import type { ShoppingItem } from "../src/types";

import { groupPlan } from "./mealPlans";
import { plannedIngredient } from "./schema";
import { portionTolerance, reconcilePlan, reconcileUndo, type DatedSnapshot, type PlanChanges } from "./lib/plannedShopping";
import { checkText } from "./lib/text";
import { isSimpleShoppingIngredient, normalizeIngredientName } from "../src/lib/ingredient-aggregator";
import { parseIngredient } from "../src/lib/ingredient-parser";
import { buildGeneratedItems, planShoppingMerge } from "../src/lib/shopping-merge";

export const list = query({
  args: {},
  handler: async (ctx): Promise<ShoppingItem[]> => {
    const user = await requireUser(ctx);
    const rows = await ctx.db.query("shoppingItems").withIndex("by_user", (q) => q.eq("userId", user._id)).collect();
    return rows.map((r) => ({ id: r._id, text: r.text, checked: r.checked, ...(r.planned ? { planned: r.planned } : {}), ...(r.recipeId ? { recipeId: r.recipeId } : {}) }));
  },
});

export const add = mutation({
  args: { text: v.string() },
  handler: async (ctx, { text }): Promise<Id<"shoppingItems">> => {
    const user = await requireUser(ctx);
    return ctx.db.insert("shoppingItems", { userId: user._id, text: checkText(text), checked: false });
  },
});

export const addMany = mutation({
  args: { items: v.array(v.object({ text: v.string(), recipeId: v.optional(v.id("recipes")) })) },
  handler: async (ctx, { items }) => {
    const user = await requireUser(ctx);
    const recipeIds = new Set(items.flatMap((item) => item.recipeId === undefined ? [] : [item.recipeId]));
    for (const recipeId of recipeIds) await requireOwnedRecipe(ctx, user._id, recipeId);
    for (const item of items) {
      await ctx.db.insert("shoppingItems", { userId: user._id, text: checkText(item.text), checked: false, recipeId: item.recipeId });
    }
  },
});

/** Merge one recipe's ingredients atomically, preserving other sources. */
export const addIngredients = mutation({
  args: { ingredients: v.array(v.string()), recipeId: v.id("recipes") },
  handler: async (ctx, { ingredients, recipeId }) => {
    const user = await requireUser(ctx);
    await requireOwnedRecipe(ctx, user._id, recipeId);
    const rows = await ctx.db.query("shoppingItems").withIndex("by_recipe", (q) => q.eq("recipeId", recipeId)).collect();
    const current = rows.filter((row) => row.userId === user._id && !row.planned).map((row) => ({ ...row, id: row._id }));
    const { toUpdate, toInsert } = planShoppingMerge(current, ingredients, recipeId);
    for (const { id, text } of toUpdate) {
      const row = current.find((item) => item.id === id);
      if (row) await ctx.db.patch(row._id, { text: checkText(text) });
    }
    for (const text of toInsert) await ctx.db.insert("shoppingItems", { userId: user._id, text: checkText(text), checked: false, recipeId });
  },
});

export const toggle = mutation({
  args: { id: v.id("shoppingItems") },
  handler: async (ctx, { id }) => {
    const user = await requireUser(ctx);
    const row = await ctx.db.get(id);
    if (!row || row.userId !== user._id) throw new ConvexError("Item not found");
    await ctx.db.patch(id, { checked: !row.checked });
  },
});

export const updateText = mutation({
  args: { id: v.id("shoppingItems"), text: v.string() },
  handler: async (ctx, { id, text }) => {
    const user = await requireUser(ctx);
    const row = await ctx.db.get(id);
    if (!row || row.userId !== user._id) throw new ConvexError("Item not found");
    await ctx.db.patch(id, { text: checkText(text), planned: undefined });
  },
});

export const uncheckAll = mutation({
  args: {},
  handler: async (ctx) => {
    const user = await requireUser(ctx);
    for (const row of await ctx.db.query("shoppingItems").withIndex("by_user", (q) => q.eq("userId", user._id)).collect()) {
      if (row.checked) await ctx.db.patch(row._id, { checked: false });
    }
  },
});

async function clearItems(ctx: MutationCtx, checkedOnly: boolean) {
  const user = await requireUser(ctx);
  const rows = await ctx.db.query("shoppingItems").withIndex("by_user", (q) => q.eq("userId", user._id)).collect();
  const removed = checkedOnly ? rows.filter((row) => row.checked) : rows;
  for (const row of removed) await ctx.db.delete(row._id);
  return removed.map(({ _id, text, checked, recipeId, planned, undoSourceId }) => ({
    text, checked, recipeId, planned, ...(planned ? {} : { undoSourceId: undoSourceId ?? _id }),
  }));
}

export const clearChecked = mutation({
  args: {},
  handler: (ctx) => clearItems(ctx, true),
});

export const clear = mutation({
  args: {},
  handler: (ctx) => clearItems(ctx, false),
});

async function currentPlanItems(ctx: MutationCtx, userId: Id<"users">, dates: Set<string>) {
  const meals = (await Promise.all([...dates].map((date) =>
    ctx.db.query("mealPlans").withIndex("by_user_date", (q) => q.eq("userId", userId).eq("date", date)).collect()
  ))).flat();
  const recipeIds = new Set(meals.filter((meal) => !meal.isLeftover).map((meal) => meal.recipeId));
  const recipes = await Promise.all([...recipeIds].map(async (id) => {
    const recipe = await requireOwnedRecipe(ctx, userId, id);
    return { id, ingredients: recipe.ingredients };
  }));
  return buildGeneratedItems([...dates], groupPlan(meals), recipes);
}

/** Generate from the saved plan in the same transaction as the list update. */
export const generate = mutation({
  args: { dates: v.array(v.string()) },
  handler: async (ctx, args) => {
    const user = await requireUser(ctx);
    const dates = new Set(args.dates);
    if (dates.size > 7 || [...dates].some((date) => !/^\d{4}-\d{2}-\d{2}$/.test(date))) {
      throw new ConvexError("Select up to seven meal-plan dates");
    }
    const wanted = await currentPlanItems(ctx, user._id, dates);
    const rows = await ctx.db.query("shoppingItems").withIndex("by_user", (q) => q.eq("userId", user._id)).collect();
    await applyPlanChanges(ctx, user._id, reconcilePlan(rows, dates, wanted));
  },
});

async function applyPlanChanges(ctx: MutationCtx, userId: Id<"users">, changes: PlanChanges) {
  for (const id of changes.remove) await ctx.db.delete(id);
  for (const { id, text, planned } of changes.update) await ctx.db.patch(id, { text: checkText(text), planned });
  for (const item of changes.insert) await ctx.db.insert("shoppingItems", { ...item, text: checkText(item.text), userId });
}

type Row = Doc<"shoppingItems">;
type Undated = Pick<Row, "recipeId" | "text" | "checked" | "undoSourceId">;
type ClearSnapshot = Undated & Pick<Row, "planned">;

function simpleSource(ingredient: string) {
  if (!isSimpleShoppingIngredient(ingredient)) return;
  const { name, quantity } = parseIngredient(ingredient);
  // Keep the comparison name aligned with the dated matcher in plannedShopping.
  const key = normalizeIngredientName(name.trim().replace(/[.,;:!?]+$/, "")
    .replace(/[‘’]/g, "'").replace(/(\p{L})[-‐‑](?=\p{L})/gu, "$1 "));
  if (key && (quantity === null || (Number.isFinite(quantity) && quantity > 0))) return { key, quantity };
}

type ValidatedSnapshot = { recipeId?: Id<"recipes">; dated?: DatedSnapshot; undated?: Undated };

function validateSnapshot({ text: raw, planned, recipeId, checked, undoSourceId }: ClearSnapshot): ValidatedSnapshot {
  const text = checkText(raw);
  if (!planned) return { recipeId, undated: { recipeId, checked, text, undoSourceId } };

  const { servings, portion } = planned;
  const ingredient = checkText(planned.ingredient);
  if (!recipeId || undoSourceId || !servings.length || (servings.length > 1 && !isSimpleShoppingIngredient(ingredient))) {
    throw new ConvexError("Invalid planned ingredient");
  }
  if (servings.some((serving) => !/^\d{4}-\d{2}-\d{2}\/(breakfast|lunch|dinner|snack)\/\d+$/.test(serving))) {
    throw new ConvexError("Invalid planned serving");
  }
  if (!portion) return { recipeId, dated: { recipeId, text, checked, planned: { ingredient, servings } } };

  const demand = simpleSource(ingredient)?.quantity;
  if (demand == null) throw new ConvexError("Invalid planned portion");
  const tolerance = portionTolerance(demand);
  if (!Number.isFinite(portion.start) || !Number.isFinite(portion.end) ||
      portion.start >= portion.end || portion.start < -tolerance || portion.end > demand + tolerance) {
    throw new ConvexError("Invalid planned portion");
  }

  // Snap in the source's units before the reconciler converts to live units.
  function snap(value: number, demand: number) {
    const fromStart = Math.abs(value);
    const fromEnd = Math.abs(value - demand);
    if (fromStart <= tolerance && fromStart <= fromEnd) return 0;
    return fromEnd <= tolerance ? demand : value;
  }
  const start = snap(portion.start, demand);
  const end = snap(portion.end, demand);
  if (start >= end) return { recipeId };
  return { recipeId, dated: { recipeId, text, checked, planned: { ingredient, servings, portion: { start, end } } } };
}

function literalKey({ recipeId, text }: Undated, checked?: boolean) {
  return JSON.stringify([recipeId, text.trim(), checked]);
}

function countRows<T>(rows: T[], keyFor: (row: T) => string) {
  const counts = new Map<string, number>();
  for (const row of rows) {
    const key = keyFor(row);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

function consumeCount(counts: Map<string, number>, key: string) {
  const count = counts.get(key) ?? 0;
  if (!count) return false;
  counts.set(key, count - 1);
  return true;
}

async function restoreUndated(ctx: MutationCtx, userId: Id<"users">, rows: Row[], items: Undated[]) {
  const sources = new Map<Row["_id"], Row["_id"]>();
  for (const row of rows) {
    sources.set(row._id, row._id);
    if (row.undoSourceId) sources.set(row.undoSourceId, row._id);
  }

  // The caller's token is a replay key within this user's undated rows.
  const reserved = new Set<Row["_id"]>();
  for (const { undoSourceId, ...item } of items) {
    if (!undoSourceId) continue;
    const existing = sources.get(undoSourceId);
    if (existing) {
      reserved.add(existing);
      continue;
    }
    const id = await ctx.db.insert("shoppingItems", { ...item, userId, undoSourceId });
    sources.set(undoSourceId, id);
    sources.set(id, id);
  }

  const counts = countRows(rows.filter((row) => !reserved.has(row._id)), (row) => literalKey(row, row.checked));
  for (const item of items) {
    if (!item.undoSourceId && !consumeCount(counts, literalKey(item, item.checked))) {
      await ctx.db.insert("shoppingItems", { ...item, userId });
    }
  }
}

/** Restore dated purchases against the live plan and replay undated rows by source. */
export const addBack = mutation({
  args: { items: v.array(v.object({
    text: v.string(),
    checked: v.boolean(),
    planned: v.optional(plannedIngredient),
    recipeId: v.optional(v.id("recipes")),
    undoSourceId: v.optional(v.id("shoppingItems")),
  })) },
  handler: async (ctx, { items }) => {
    const user = await requireUser(ctx);
    const validated = items.map(validateSnapshot);
    const recipeIds = new Set(validated.flatMap(({ recipeId }) => recipeId ? [recipeId] : []));
    const deleted = new Set<Id<"recipes">>();
    for (const id of recipeIds) {
      const recipe = await ctx.db.get(id);
      if (!recipe) deleted.add(id);
      else if (recipe.userId !== user._id) throw new ConvexError("Recipe not found");
    }

    const survivors = validated.filter(({ recipeId }) => !recipeId || !deleted.has(recipeId));
    const snapshots = survivors.flatMap(({ dated }) => dated ? [dated] : []);
    const rows = await ctx.db.query("shoppingItems").withIndex("by_user", (q) => q.eq("userId", user._id)).collect();
    if (snapshots.length) {
      const dates = new Set(snapshots.flatMap(({ planned }) => planned.servings.map((serving) => serving.slice(0, 10))));
      const live = await currentPlanItems(ctx, user._id, dates);
      // Each serving keeps its checked coverage and gets an open remainder.
      // Project each side before combining so replay keeps the same coverage.
      await applyPlanChanges(ctx, user._id, reconcileUndo(rows, live, snapshots));
    }
    const undated = survivors.flatMap(({ undated }) => undated ? [undated] : []);
    if (undated.length) await restoreUndated(ctx, user._id, rows.filter((row) => !row.planned), undated);
  },
});

function presenceKey(recipeId: Id<"recipes">, text: string) {
  const source = simpleSource(text);
  return JSON.stringify([recipeId, source ? ["name", source.key] : ["literal", text.trim()]]);
}

/** Older Generate payloads have no dates. A dated source already represents that ingredient. */
export const restore = mutation({
  args: { items: v.array(v.object({ text: v.string(), checked: v.boolean(), recipeId: v.optional(v.id("recipes")) })) },
  handler: async (ctx, { items }) => {
    const user = await requireUser(ctx);
    const validated = items.map((item) => ({ ...item, text: checkText(item.text) }));
    const recipeIds = new Set(validated.flatMap(({ recipeId }) => recipeId ? [recipeId] : []));
    for (const recipeId of recipeIds) await requireOwnedRecipe(ctx, user._id, recipeId);
    const rows = await ctx.db.query("shoppingItems").withIndex("by_user", (q) => q.eq("userId", user._id)).collect();
    const dated = new Set(rows.flatMap(({ recipeId, planned }) =>
      recipeId && planned ? [presenceKey(recipeId, planned.ingredient)] : []
    ));
    const counts = countRows(rows.filter((row) => !row.planned), literalKey);
    for (const item of validated) {
      if (item.recipeId && dated.has(presenceKey(item.recipeId, item.text))) continue;
      if (consumeCount(counts, literalKey(item))) continue;
      await ctx.db.insert("shoppingItems", { ...item, userId: user._id });
    }
  },
});
