import { ConvexError, v } from "convex/values";
import { mutation, query } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { requireOwnedRecipe, requireUser } from "./lib/auth";
import { toRecipe } from "./lib/shape";
import {
  assertImageValue,
  assertLines,
  assertMaxLength,
  assertRating,
  assertTags,
  MAX_RECIPE_INGREDIENT_LENGTH,
  MAX_RECIPE_INGREDIENTS,
  MAX_RECIPE_INSTRUCTION_LENGTH,
  MAX_RECIPE_INSTRUCTIONS,
  MAX_RECIPE_META,
  MAX_RECIPE_NOTES,
  MAX_RECIPE_SOURCE_URL,
  MAX_RECIPE_TITLE,
} from "./lib/validation";
import { difficulty } from "./schema";
import { interpretationValidator } from "./lib/interpretation";
import { validateInterpretation } from "../src/lib/recipe-interpretation";
import type { Recipe } from "../src/types";
import { deleteUnreferencedRecipeImage } from "./images";

const nullableText = v.optional(v.union(v.string(), v.null()));

export const list = query({
  args: {},
  handler: async (ctx): Promise<Recipe[]> => {
    const user = await requireUser(ctx);
    const docs = await ctx.db
      .query("recipes")
      .withIndex("by_user", (q) => q.eq("userId", user._id))
      .order("desc")
      .collect();
    return Promise.all(
      docs.map(async (d) => toRecipe(d, d.imageStorageId ? await ctx.storage.getUrl(d.imageStorageId) : null)),
    );
  },
});

export const get = query({
  args: { id: v.id("recipes") },
  handler: async (ctx, { id }): Promise<Recipe | null> => {
    const user = await requireUser(ctx);
    const doc = await ctx.db.get(id);
    if (!doc || doc.userId !== user._id) return null;
    return toRecipe(doc, doc.imageStorageId ? await ctx.storage.getUrl(doc.imageStorageId) : null);
  },
});

export const create = mutation({
  args: {
    title: v.string(),
    image: v.optional(v.union(v.string(), v.null())),
    ingredients: v.array(v.string()),
    instructions: v.array(v.string()),
    sourceUrl: v.string(),
    prepTime: nullableText,
    cookTime: nullableText,
    totalTime: nullableText,
    servings: nullableText,
    author: nullableText,
    cuisineType: nullableText,
    difficulty: v.optional(v.union(difficulty, v.null())),
    rating: v.optional(v.union(v.number(), v.null())),
    isFavorite: v.optional(v.boolean()),
    notes: nullableText,
    tags: v.array(v.string()),
    interpretation: v.optional(interpretationValidator),
    importId: v.optional(v.string()),
  },
  handler: async (ctx, args): Promise<Id<"recipes">> => {
    const user = await requireUser(ctx);
    if (args.title.trim().length === 0) throw new ConvexError("Title is required");
    assertMaxLength(args.title, MAX_RECIPE_TITLE, "Title");
    assertMaxLength(args.sourceUrl, MAX_RECIPE_SOURCE_URL, "Source URL");
    assertImageValue(args.image);
    assertMaxLength(args.prepTime, MAX_RECIPE_META, "Prep time");
    assertMaxLength(args.cookTime, MAX_RECIPE_META, "Cook time");
    assertMaxLength(args.totalTime, MAX_RECIPE_META, "Total time");
    assertMaxLength(args.servings, MAX_RECIPE_META, "Servings");
    assertMaxLength(args.author, MAX_RECIPE_META, "Author");
    assertMaxLength(args.cuisineType, MAX_RECIPE_META, "Cuisine type");
    assertMaxLength(args.notes, MAX_RECIPE_NOTES, "Notes");
    assertRating(args.rating);
    assertLines(args.ingredients, MAX_RECIPE_INGREDIENTS, MAX_RECIPE_INGREDIENT_LENGTH, "Ingredients");
    assertLines(args.instructions, MAX_RECIPE_INSTRUCTIONS, MAX_RECIPE_INSTRUCTION_LENGTH, "Instructions");
    assertTags(args.tags);
    if (args.importId !== undefined) {
      if (!/^[a-zA-Z0-9_-]{1,128}$/.test(args.importId)) throw new ConvexError("Invalid import attempt");
      const existing = await ctx.db.query("recipes")
        .withIndex("by_user_import", (q) => q.eq("userId", user._id).eq("importId", args.importId))
        .unique();
      if (existing) return existing._id;
      if (!args.ingredients.some((line) => line.trim() && !line.trimStart().startsWith("## ")) || !args.instructions.some((line) => line.trim())) {
        throw new ConvexError("Add ingredients and instructions before saving");
      }
    }
    const interpretation = validateInterpretation(args, args.interpretation);
    if (args.interpretation !== undefined && !interpretation) throw new ConvexError("Recipe interpretation does not match its text");
    return ctx.db.insert("recipes", {
      userId: user._id,
      title: args.title,
      image: args.image ?? undefined,
      ingredients: args.ingredients,
      instructions: args.instructions,
      sourceUrl: args.sourceUrl,
      prepTime: args.prepTime ?? undefined,
      cookTime: args.cookTime ?? undefined,
      totalTime: args.totalTime ?? undefined,
      servings: args.servings ?? undefined,
      author: args.author ?? undefined,
      cuisineType: args.cuisineType ?? undefined,
      difficulty: args.difficulty ?? undefined,
      rating: args.rating ?? undefined,
      notes: args.notes ?? undefined,
      tags: args.tags,
      isFavorite: args.isFavorite ?? false,
      interpretation,
      importId: args.importId,
    });
  },
});

export const update = mutation({
  args: {
    id: v.id("recipes"),
    updates: v.object({
      title: v.optional(v.string()),
      ingredients: v.optional(v.array(v.string())),
      instructions: v.optional(v.array(v.string())),
      tags: v.optional(v.array(v.string())),
      prepTime: nullableText,
      cookTime: nullableText,
      totalTime: nullableText,
      servings: nullableText,
      author: nullableText,
      cuisineType: nullableText,
      difficulty: v.optional(v.union(difficulty, v.null())),
      rating: v.optional(v.union(v.number(), v.null())),
      isFavorite: v.optional(v.boolean()),
      notes: nullableText,
      interpretation: v.optional(interpretationValidator),
    }),
  },
  handler: async (ctx, { id, updates }) => {
    const user = await requireUser(ctx);
    const recipe = await requireOwnedRecipe(ctx, user._id, id);
    assertRating(updates.rating);
    if (updates.title !== undefined && updates.title.trim().length === 0) throw new ConvexError("Title is required");
    assertMaxLength(updates.title, MAX_RECIPE_TITLE, "Title");
    assertMaxLength(updates.prepTime, MAX_RECIPE_META, "Prep time");
    assertMaxLength(updates.cookTime, MAX_RECIPE_META, "Cook time");
    assertMaxLength(updates.totalTime, MAX_RECIPE_META, "Total time");
    assertMaxLength(updates.servings, MAX_RECIPE_META, "Servings");
    assertMaxLength(updates.author, MAX_RECIPE_META, "Author");
    assertMaxLength(updates.cuisineType, MAX_RECIPE_META, "Cuisine type");
    assertMaxLength(updates.notes, MAX_RECIPE_NOTES, "Notes");
    assertLines(updates.ingredients, MAX_RECIPE_INGREDIENTS, MAX_RECIPE_INGREDIENT_LENGTH, "Ingredients");
    assertLines(updates.instructions, MAX_RECIPE_INSTRUCTIONS, MAX_RECIPE_INSTRUCTION_LENGTH, "Instructions");
    assertTags(updates.tags);
    const ingredientsChanged = updates.ingredients !== undefined && JSON.stringify(updates.ingredients) !== JSON.stringify(recipe.ingredients);
    const instructionsChanged = updates.instructions !== undefined && JSON.stringify(updates.instructions) !== JSON.stringify(recipe.instructions);
    const servingsChanged = updates.servings !== undefined && (updates.servings ?? null) !== (recipe.servings ?? null);
    const sourceChanged = ingredientsChanged || instructionsChanged || servingsChanged;
    const source = {
      ingredients: updates.ingredients ?? recipe.ingredients,
      instructions: updates.instructions ?? recipe.instructions,
      servings: updates.servings !== undefined ? updates.servings : recipe.servings,
    };
    const interpretation = updates.interpretation === undefined
      ? (sourceChanged ? undefined : recipe.interpretation)
      : validateInterpretation(source, updates.interpretation);
    if (updates.interpretation !== undefined && !interpretation) throw new ConvexError("Recipe interpretation does not match its text");
    function normalize<T>(value: T | null | undefined): T | undefined {
      return value === null ? undefined : value;
    }
    const patch = {
      ...(updates.title !== undefined && { title: updates.title }),
      ...(updates.ingredients !== undefined && { ingredients: updates.ingredients }),
      ...(updates.instructions !== undefined && { instructions: updates.instructions }),
      ...(updates.tags !== undefined && { tags: updates.tags }),
      ...(updates.prepTime !== undefined && { prepTime: normalize(updates.prepTime) }),
      ...(updates.cookTime !== undefined && { cookTime: normalize(updates.cookTime) }),
      ...(updates.totalTime !== undefined && { totalTime: normalize(updates.totalTime) }),
      ...(updates.servings !== undefined && { servings: normalize(updates.servings) }),
      ...(updates.author !== undefined && { author: normalize(updates.author) }),
      ...(updates.cuisineType !== undefined && { cuisineType: normalize(updates.cuisineType) }),
      ...(updates.difficulty !== undefined && { difficulty: normalize(updates.difficulty) }),
      ...(updates.rating !== undefined && { rating: normalize(updates.rating) }),
      ...(updates.isFavorite !== undefined && { isFavorite: updates.isFavorite }),
      ...(updates.notes !== undefined && { notes: normalize(updates.notes) }),
      ...(sourceChanged || updates.interpretation !== undefined ? { interpretation } : {}),
    };
    await ctx.db.patch(id, patch);
    if (ingredientsChanged) {
      const checked = await ctx.db.query("checkedIngredients")
        .withIndex("by_user_recipe", (q) => q.eq("userId", user._id).eq("recipeId", id)).collect();
      for (const item of checked) await ctx.db.delete(item._id);
    }
  },
});

export const setTags = mutation({
  args: { id: v.id("recipes"), tags: v.array(v.string()) },
  handler: async (ctx, { id, tags }) => {
    const user = await requireUser(ctx);
    assertTags(tags);
    await requireOwnedRecipe(ctx, user._id, id);
    await ctx.db.patch(id, { tags });
  },
});

export async function cascadeDeleteRecipe(ctx: MutationCtx, recipeId: Id<"recipes">): Promise<void> {
  const recipe = await ctx.db.get(recipeId);
  if (!recipe) return;
  for (const row of await ctx.db.query("mealPlans").withIndex("by_recipe", (q) => q.eq("recipeId", recipeId)).collect()) await ctx.db.delete(row._id);
  for (const row of await ctx.db.query("checkedIngredients").withIndex("by_recipe", (q) => q.eq("recipeId", recipeId)).collect()) await ctx.db.delete(row._id);
  for (const row of await ctx.db.query("recipeGroupMembers").withIndex("by_recipe", (q) => q.eq("recipeId", recipeId)).collect()) await ctx.db.delete(row._id);
  for (const row of await ctx.db.query("shoppingItems").withIndex("by_recipe", (q) => q.eq("recipeId", recipeId)).collect()) await ctx.db.delete(row._id);
  const templates = await ctx.db.query("mealTemplates").withIndex("by_user", (q) => q.eq("userId", recipe.userId)).collect();
  for (const template of templates) {
    let changed = false;
    const days = { ...template.days };
    for (const [index, day] of Object.entries(days)) {
      const next = { ...day };
      for (const slot of ["breakfast", "lunch", "dinner", "snack"] as const) {
        next[slot] = day[slot].filter((entry) => entry.recipeId !== recipeId);
        if (next[slot].length !== day[slot].length) changed = true;
      }
      days[index] = next;
    }
    if (changed) await ctx.db.patch(template._id, { days });
  }
  await ctx.db.delete(recipeId);
  await deleteUnreferencedRecipeImage(ctx, recipe.imageStorageId);
}

export const remove = mutation({
  args: { id: v.id("recipes") },
  handler: async (ctx, { id }) => {
    const user = await requireUser(ctx);
    await requireOwnedRecipe(ctx, user._id, id);
    await cascadeDeleteRecipe(ctx, id);
  },
});
