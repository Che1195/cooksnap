import { ConvexError, v } from "convex/values";
import { mutation, query } from "./_generated/server";
import type { MutationCtx } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { requireOwnedRecipe, requireUser } from "./lib/auth";
import type { ShoppingItem } from "../src/types";

import { groupPlan } from "./mealPlans";
import { plannedIngredient } from "./schema";
import { plannedText, reconcilePlan } from "./lib/plannedShopping";
import { isSimpleShoppingIngredient } from "../src/lib/ingredient-aggregator";
import { buildGeneratedItems, planShoppingMerge } from "../src/lib/shopping-merge";

const MAX_TEXT = 500;

function checkText(text: string): string {
  const trimmed = text.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_TEXT) throw new ConvexError(`Item text must be 1–${MAX_TEXT} characters`);
  return trimmed;
}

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
  return removed.map(({ text, checked, recipeId, planned }) => ({ text, checked, recipeId, planned }));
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
    const changes = reconcilePlan(rows, dates, wanted);
    for (const id of changes.remove) await ctx.db.delete(id);
    for (const { id, text, planned } of changes.update) await ctx.db.patch(id, { text: checkText(text), planned });
    for (const item of changes.insert) await ctx.db.insert("shoppingItems", { ...item, text: checkText(item.text), userId: user._id, checked: false });
  },
});

function servingKey(recipeId: Id<"recipes">, ingredient: string, serving: string) {
  return JSON.stringify([recipeId, ingredient, serving]);
}

/** Restore a clear against the current saved plan and any intervening list edits. */
export const addBack = mutation({
  args: { items: v.array(v.object({ text: v.string(), checked: v.boolean(), planned: v.optional(plannedIngredient), recipeId: v.optional(v.id("recipes")) })) },
  handler: async (ctx, { items }) => {
    const user = await requireUser(ctx);
    const dates = new Set<string>();
    const purchased = new Set<string>();
    const recipeIds = new Set(items.flatMap(({ recipeId }) => recipeId ? [recipeId] : []));
    const deletedRecipes = new Set<Id<"recipes">>();
    for (const id of recipeIds) {
      const recipe = await ctx.db.get(id);
      if (!recipe) deletedRecipes.add(id);
      else if (recipe.userId !== user._id) throw new ConvexError("Recipe not found");
    }
    const survivors = items.filter(({ recipeId }) => !recipeId || !deletedRecipes.has(recipeId));
    for (const { recipeId, planned, checked } of survivors) {
      if (!planned) continue;
      if (!recipeId || !planned.servings.length ||
          (planned.servings.length > 1 && !isSimpleShoppingIngredient(planned.ingredient))) {
        throw new ConvexError("Invalid planned ingredient");
      }
      for (const serving of planned.servings) {
        if (!/^\d{4}-\d{2}-\d{2}\/(breakfast|lunch|dinner|snack)\/\d+$/.test(serving)) {
          throw new ConvexError("Invalid planned serving");
        }
        dates.add(serving.slice(0, 10));
        if (checked) purchased.add(servingKey(recipeId, planned.ingredient, serving));
      }
    }

    // Only the user's still-planned servings are eligible for restoration.
    const live = await currentPlanItems(ctx, user._id, dates);
    const missing = new Set(live.map(({ recipeId, text, serving }) => servingKey(recipeId, text, serving)));
    if (missing.size) {
      const rows = await ctx.db.query("shoppingItems").withIndex("by_user", (q) => q.eq("userId", user._id)).collect();
      for (const { _id, planned, recipeId, checked } of rows) {
        if (!planned || !recipeId) continue;
        const remaining = planned.servings.filter((serving) => {
          const key = servingKey(recipeId, planned.ingredient, serving);
          // Move the purchased part of a newly generated row back to the checked list.
          if (!checked && missing.has(key) && purchased.has(key)) return false;
          missing.delete(key);
          return true;
        });
        if (remaining.length === planned.servings.length) continue;
        if (remaining.length === 0) {
          await ctx.db.patch(_id, { checked: true });
          for (const serving of planned.servings) missing.delete(servingKey(recipeId, planned.ingredient, serving));
        } else {
          const kept = { ingredient: planned.ingredient, servings: remaining };
          await ctx.db.patch(_id, { planned: kept, text: checkText(plannedText(kept)) });
        }
      }
    }
    for (const item of survivors) {
      let planned = item.planned;
      if (planned && item.recipeId) {
        const { ingredient, servings } = planned;
        const recipeId = item.recipeId;
        const eligible = servings.filter((serving) => missing.delete(servingKey(recipeId, ingredient, serving)));
        if (!eligible.length) continue;
        planned = { ingredient, servings: eligible };
      }
      const text = checkText(planned ? plannedText(planned) : item.text);
      await ctx.db.insert("shoppingItems", { userId: user._id, text, checked: item.checked, recipeId: item.recipeId, planned });
    }
  },
});

/** Older clients send an undated snapshot when generating. Add missing lines only. */
export const restore = mutation({
  args: { items: v.array(v.object({ text: v.string(), checked: v.boolean(), recipeId: v.optional(v.id("recipes")) })) },
  handler: async (ctx, { items }) => {
    const user = await requireUser(ctx);
    const recipeIds = new Set(items.flatMap((item) => item.recipeId === undefined ? [] : [item.recipeId]));
    for (const recipeId of recipeIds) await requireOwnedRecipe(ctx, user._id, recipeId);
    const rows = await ctx.db.query("shoppingItems").withIndex("by_user", (q) => q.eq("userId", user._id)).collect();
    const counts = new Map<string, number>();
    for (const row of rows) {
      const key = JSON.stringify([row.recipeId, row.text]);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    for (const item of items) {
      const key = JSON.stringify([item.recipeId, checkText(item.text)]);
      const count = counts.get(key) ?? 0;
      if (count > 0) {
        counts.set(key, count - 1);
        continue;
      }
      await ctx.db.insert("shoppingItems", { userId: user._id, text: checkText(item.text), checked: item.checked, recipeId: item.recipeId });
    }
  },
});
