"use client";

import { useMemo } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { useConvexReady } from "./use-ready";
import { clearDeletedRecipeState } from "@/lib/recipe-deletion-state";
import type { Recipe, ScrapedRecipe } from "@/types";

export type RecipeUpdates = Partial<Omit<Recipe, "id" | "createdAt" | "image" | "sourceUrl">>;
export type ImagePersistResult = "persisted" | "skipped" | "failed";

const MAX_TRACKED_IMAGE_PERSISTS = 200;
const pendingImagePersists = new Map<string, Promise<ImagePersistResult>>();

export function useRecipes(): Recipe[] | undefined {
  const ready = useConvexReady();
  return useQuery(api.recipes.list, ready ? {} : "skip");
}

export function useRecipe(id: string): Recipe | null | undefined {
  const ready = useConvexReady();
  return useQuery(api.recipes.get, ready ? { id: id as Id<"recipes"> } : "skip");
}

/** Only http(s) and inline data images can be copied into our own storage. */
export function isPersistableImage(image: string | null | undefined): image is string {
  return typeof image === "string" && (/^https?:\/\//.test(image) || image.startsWith("data:image/"));
}

function trackImagePersistence(recipeId: string, image: string): Promise<ImagePersistResult> {
  const promise: Promise<ImagePersistResult> = (async () => {
    try {
      const res = await fetch("/api/persist-image", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ recipeId, imageUrl: image }),
      });
      if (!res.ok) {
        console.error("Failed to persist recipe image:", res.status);
        return "failed";
      }
      const body = (await res.json().catch(() => null)) as { skipped?: boolean } | null;
      return body?.skipped ? "skipped" : "persisted";
    } catch (e) {
      console.error("Failed to persist recipe image:", e instanceof Error ? e.message : String(e));
      return "failed";
    }
  })();
  pendingImagePersists.delete(recipeId);
  pendingImagePersists.set(recipeId, promise);
  while (pendingImagePersists.size > MAX_TRACKED_IMAGE_PERSISTS) {
    const oldestKey = pendingImagePersists.keys().next().value;
    if (oldestKey === undefined) break;
    pendingImagePersists.delete(oldestKey);
  }
  return promise;
}

/** Await any background image persistence started for `recipeId` and consume its result. */
export async function waitForImagePersistence(
  recipeId: string,
): Promise<ImagePersistResult | null> {
  const pending = pendingImagePersists.get(recipeId);
  if (!pending) return null;
  try {
    return await pending;
  } finally {
    if (pendingImagePersists.get(recipeId) === pending) {
      pendingImagePersists.delete(recipeId);
    }
  }
}

export type RecipeCreateExtras = Partial<
  Pick<Recipe, "tags" | "rating" | "difficulty" | "isFavorite" | "notes">
>;

export function useRecipeActions() {
  const create = useMutation(api.recipes.create);
  const update = useMutation(api.recipes.update);
  const setImage = useMutation(api.images.setRecipeImage);
  const remove = useMutation(api.recipes.remove);
  const setTags = useMutation(api.recipes.setTags);

  return useMemo(
    () => ({
      addRecipe: async (
        scraped: ScrapedRecipe,
        sourceUrl: string,
        importId?: string,
        extras?: RecipeCreateExtras,
      ): Promise<string> => {
        const id = await create({
          title: scraped.title,
          image: scraped.image,
          ingredients: scraped.ingredients,
          instructions: scraped.instructions,
          sourceUrl,
          prepTime: scraped.prepTime ?? null,
          cookTime: scraped.cookTime ?? null,
          totalTime: scraped.totalTime ?? null,
          servings: scraped.servings ?? null,
          author: scraped.author ?? null,
          cuisineType: scraped.cuisineType ?? null,
          tags: extras?.tags ?? [],
          ...(extras?.difficulty !== undefined ? { difficulty: extras.difficulty } : {}),
          ...(extras?.rating !== undefined ? { rating: extras.rating } : {}),
          ...(extras?.isFavorite !== undefined ? { isFavorite: extras.isFavorite } : {}),
          ...(extras?.notes !== undefined ? { notes: extras.notes } : {}),
          ...(scraped.interpretation ? { interpretation: scraped.interpretation } : {}),
          ...(importId ? { importId } : {}),
        });
        if (isPersistableImage(scraped.image)) void trackImagePersistence(id, scraped.image);
        return id;
      },
      updateRecipe: async (id: string, updates: RecipeUpdates): Promise<void> => {
        await update({ id: id as Id<"recipes">, updates });
      },
      setRecipeImage: async (id: string, image: string | null): Promise<void> => {
        const changed = await setImage({ id: id as Id<"recipes">, image });
        if (changed && isPersistableImage(image)) void trackImagePersistence(id, image);
      },
      deleteRecipe: async (id: string): Promise<void> => {
        await remove({ id: id as Id<"recipes"> });
        clearDeletedRecipeState(id);
      },
      updateTags: async (id: string, tags: string[]): Promise<void> => {
        await setTags({ id: id as Id<"recipes">, tags });
      },
    }),
    [create, update, setImage, remove, setTags],
  );
}
