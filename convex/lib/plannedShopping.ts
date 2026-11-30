import { aggregateIngredients, isSimpleShoppingIngredient } from "../../src/lib/ingredient-aggregator";
import type { PlannedIngredient } from "../../src/types";
import type { Doc, Id } from "../_generated/dataModel";

type Item = { recipeId: Id<"recipes">; text: string; serving: string };
type Row = Doc<"shoppingItems">;

export function sourceKey(recipeId: Id<"recipes">, ingredient: string) {
  return JSON.stringify([recipeId, ingredient]);
}

export function plannedText({ ingredient, servings }: PlannedIngredient) {
  if (servings.length === 1) return ingredient;
  return aggregateIngredients(servings.map(() => ingredient))[0];
}

/** Keep exact purchased servings attached to their checkmark. Only unchecked
 * compatible rows can absorb extra servings from newly selected meals. */
export function reconcilePlan(rows: Row[], dates: Set<string>, wanted: Item[]) {
  const groups = new Map<string, {
    recipeId: Id<"recipes">;
    ingredient: string;
    wanted: Set<string>;
    rows: Row[];
  }>();
  function group(recipeId: Id<"recipes">, ingredient: string) {
    const key = sourceKey(recipeId, ingredient);
    let result = groups.get(key);
    if (!result) {
      result = { recipeId, ingredient, wanted: new Set(), rows: [] };
      groups.set(key, result);
    }
    return result;
  }
  for (const item of wanted) group(item.recipeId, item.text).wanted.add(item.serving);
  for (const row of rows) {
    if (row.planned && row.recipeId) group(row.recipeId, row.planned.ingredient).rows.push(row);
  }

  const remove: Row["_id"][] = [];
  const update: Array<{ id: Row["_id"]; text: string; planned: PlannedIngredient }> = [];
  const insert: Array<{ recipeId: Id<"recipes">; text: string; planned: PlannedIngredient }> = [];
  for (const { recipeId, ingredient, wanted, rows } of groups.values()) {
    const buckets = rows.map((row) => ({
      row,
      servings: row.planned!.servings.filter((serving) =>
        !dates.has(serving.slice(0, 10)) || wanted.delete(serving)
      ),
    }));
    const merge = isSimpleShoppingIngredient(ingredient);
    const target = merge ? buckets.find((bucket) => !bucket.row.checked && bucket.servings.length) : undefined;
    if (target) {
      target.servings.push(...wanted);
      wanted.clear();
    }
    for (const { row, servings } of buckets) {
      if (!servings.length) remove.push(row._id);
      else if (servings.length !== row.planned!.servings.length || servings.some((s, i) => s !== row.planned!.servings[i])) {
        const planned = { ingredient, servings };
        update.push({ id: row._id, text: plannedText(planned), planned });
      }
    }
    const pending = [...wanted];
    for (const servings of merge && pending.length ? [pending] : pending.map((s) => [s])) {
      const planned = { ingredient, servings };
      insert.push({ recipeId, planned, text: plannedText(planned) });
    }
  }
  return { remove, update, insert };
}
