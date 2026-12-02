/**
 * Pure shopping-list assembly logic, extracted from the old zustand store so
 * the Convex hooks in `src/lib/convex/use-shopping.ts` stay thin and the
 * behaviour stays testable without a backend.
 *
 * Two operations with deliberately different semantics:
 * - `buildGeneratedItems` builds dated ingredient contributions for the selected meals.
 * - `planShoppingMerge` folds new ingredients into an *existing* list.
 */

import {
  aggregateIngredients,
  normalizeIngredientName,
  isSimpleShoppingIngredient,
  normalizeUnit,
  canConvertUnits,
} from "./ingredient-aggregator";
import { parseIngredient } from "./ingredient-parser";
import { SLOTS } from "./constants";
import type { MealPlan, Recipe, ShoppingItem } from "../types";

/** Ingredient lines starting with this marker are section headers, not groceries. */
const SECTION_HEADER = "## ";

/** Identify a serving by its date, meal slot, and occurrence of the same ingredient line. */
export function buildGeneratedItems<R extends string>(
  dates: string[],
  plan: MealPlan,
  recipes: Array<Pick<Recipe, "ingredients"> & { id: R }>,
) {
  const byId = new Map<string, { id: R; lines: string[] }>(recipes.map((r) => [
    r.id, { id: r.id, lines: aggregateIngredients(r.ingredients.filter((line) => !line.startsWith(SECTION_HEADER))) },
  ]));
  const items: Array<{ serving: string; recipeId: R; text: string }> = [];
  for (const date of new Set(dates)) {
    const day = plan[date];
    if (!day) continue;
    for (const slot of SLOTS) {
      const lineCounts = new Map<R, Map<string, number>>();
      for (const entry of day[slot]) {
        if (entry.isLeftover) continue;
        const recipe = byId.get(entry.recipeId);
        if (!recipe) continue;
        const occurrences = lineCounts.get(recipe.id) ?? new Map<string, number>();
        lineCounts.set(recipe.id, occurrences);
        for (const raw of recipe.lines) {
          const text = raw.trim();
          const index = occurrences.get(text) ?? 0;
          occurrences.set(text, index + 1);
          items.push({ serving: `${date}/${slot}/${index}`, text, recipeId: recipe.id });
        }
      }
    }
  }
  return items;
}

export interface ShoppingMergePlan {
  /** Existing items whose text changes after adding recipe ingredients. */
  toUpdate: Array<{ id: string; text: string }>;
  /** Genuinely new lines to append. */
  toInsert: string[];
}

/** Case- and whitespace-insensitive comparison of two ingredient lines. */
function sameLine(a: string, b: string): boolean {
  return a.toLowerCase().trim() === b.toLowerCase().trim();
}

type MergeIngredient =
  | { kind: "quantified"; name: string; unit: string | null }
  | { kind: "plain"; name: string }
  | { kind: "qualified" }
  | { kind: "opaque" };

function classifyIngredient(text: string): MergeIngredient {
  if (!isSimpleShoppingIngredient(text)) return { kind: "opaque" };

  const { quantity, unit, name, prepNote } = parseIngredient(text);
  const normalizedName = normalizeIngredientName(name);
  if (!normalizedName) return { kind: "opaque" };
  if (quantity === null && unit === null) {
    return prepNote === null
      ? { kind: "plain", name: normalizedName }
      : { kind: "qualified" };
  }
  if (quantity !== null && Number.isFinite(quantity) && quantity > 0) {
    return { kind: "quantified", name: normalizedName, unit: normalizeUnit(unit) };
  }
  return { kind: "opaque" };
}

function unitsMatch(a: string | null, b: string | null): boolean {
  return a === b || (a !== null && b !== null && canConvertUnits(a, b));
}

/**
 * Folds new ingredients into unchecked, unplanned rows with the same recipe ID.
 * Quantities add to the first compatible row by name and unit, then fall back to
 * upgrading the first plain row by name. Existing rows keep their boundaries.
 *
 * A quantified row already on the list or supplied in this batch satisfies a
 * plain line with the same normalized name. Other unquantified lines deduplicate
 * by literal text. Opaque lines keep every occurrence.
 */
export function planShoppingMerge(
  existing: ShoppingItem[],
  ingredients: string[],
  recipeId?: string,
): ShoppingMergePlan {
  const working = existing
    .filter((item) => !item.checked && !item.planned && item.recipeId === recipeId)
    .map(({ id, text }) => ({ id, text, ingredient: classifyIngredient(text) }));
  const updates = new Map<string, string>();
  const toInsert: string[] = [];
  const mergeable: string[] = [];

  // The shared aggregator keeps one unquantified line per name. Keep prep notes
  // and opaque lines out of that deduplication for direct additions.
  for (const line of ingredients) {
    if (line.startsWith(SECTION_HEADER)) continue;
    const { kind } = classifyIngredient(line);
    if (kind === "plain" || kind === "quantified") {
      mergeable.push(line);
    } else if (
      kind === "opaque" ||
      (!working.some(({ text }) => sameLine(text, line)) &&
        !toInsert.some((text) => sameLine(text, line)))
    ) {
      toInsert.push(line);
    }
  }

  const incoming = aggregateIngredients(mergeable).map((text) => ({
    text,
    ingredient: classifyIngredient(text),
  }));
  const quantifiedNames = new Set<string>();
  for (const { ingredient } of incoming) {
    if (ingredient.kind === "quantified") quantifiedNames.add(ingredient.name);
  }

  for (const { text, ingredient } of incoming) {
    if (ingredient.kind === "plain") {
      const satisfied = quantifiedNames.has(ingredient.name) || working.some(
        (row) =>
          row.ingredient.kind === "quantified"
            ? row.ingredient.name === ingredient.name
            : row.ingredient.kind === "plain" && sameLine(row.text, text),
      );
      if (!satisfied) toInsert.push(text);
      continue;
    }
    if (ingredient.kind !== "quantified") {
      toInsert.push(text);
      continue;
    }

    const compatible = working.find(
      (row) =>
        row.ingredient.kind === "quantified" &&
        row.ingredient.name === ingredient.name &&
        unitsMatch(row.ingredient.unit, ingredient.unit),
    );
    const target = compatible ?? working.find(
      (row) => row.ingredient.kind === "plain" && row.ingredient.name === ingredient.name,
    );
    if (!target) {
      toInsert.push(text);
      continue;
    }

    const merged = compatible ? aggregateIngredients([target.text, text])[0] : text;
    if (merged !== undefined && !sameLine(merged, target.text)) {
      target.text = merged;
      target.ingredient = classifyIngredient(merged);
      updates.set(target.id, merged);
    }
  }

  return {
    toUpdate: [...updates].map(([id, text]) => ({ id, text })),
    toInsert,
  };
}
