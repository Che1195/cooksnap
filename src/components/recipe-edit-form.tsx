"use client";

import { useRef } from "react";
import { RecipeForm } from "@/components/recipe-form";
import { useRecipeActions, type RecipeUpdates } from "@/lib/convex/use-recipes";
import type { Recipe, ScrapedRecipe } from "@/types";

interface RecipeEditFormProps {
  recipe: Recipe;
  onSave: () => void;
  onCancel: () => void;
}

export function RecipeEditForm({
  recipe,
  onSave,
  onCancel,
}: RecipeEditFormProps) {
  const { updateRecipe, setRecipeImage } = useRecipeActions();
  const initialImage = useRef(recipe.image);
  async function save(draft: ScrapedRecipe, notes?: string | null) {
    const updates: RecipeUpdates = {};
    for (const key of [
      "title",
      "servings",
      "prepTime",
      "cookTime",
      "totalTime",
      "author",
      "cuisineType",
    ] as const) {
      if (draft[key] !== recipe[key])
        Object.assign(updates, { [key]: draft[key] });
    }
    for (const key of ["ingredients", "instructions"] as const) {
      if (JSON.stringify(draft[key]) !== JSON.stringify(recipe[key]))
        updates[key] = draft[key];
    }
    if (notes !== (recipe.notes ?? null)) updates.notes = notes;
    if (Object.keys(updates).length) await updateRecipe(recipe.id, updates);
    if (draft.image !== initialImage.current) {
      await setRecipeImage(recipe.id, draft.image);
      initialImage.current = draft.image;
    }
    onSave();
  }
  return (
    <div className="p-4">
      <RecipeForm
        initial={recipe}
        sourceUrl={recipe.sourceUrl}
        notes={recipe.notes ?? null}
        onSave={save}
        onCancel={onCancel}
        submitLabel="Save Changes"
      />
    </div>
  );
}
