"use client";

import { useEffect } from "react";
import { useRecipeStore } from "@/stores/recipe-store";
import { useRecipes } from "@/lib/convex/use-recipes";
import { useOfflineSnapshot } from "@/lib/convex/use-offline-snapshot";
import { FeedbackButton } from "@/components/feedback-button";
import { CookingView } from "@/components/cooking-view";
import { OfflineBanner } from "@/components/offline-banner";
import { BookOpen, Loader2 } from "lucide-react";
import Link from "next/link";

/**
 * Cook page — renders a focused cooking view when a recipe is active,
 * or an empty state prompting the user to pick a recipe.
 */
export default function CookPage() {
  const { data: recipes, offline, disconnected } = useOfflineSnapshot("recipes", useRecipes());
  const readOnly = offline || disconnected;
  const isLoading = !offline && recipes === undefined;
  const cookingRecipeId = useRecipeStore((s) => s.cookingRecipeId);
  const stopCooking = useRecipeStore((s) => s.stopCooking);

  // Clear a stale cookingRecipeId only when live data confirms the recipe no longer exists.
  useEffect(() => {
    if (!readOnly && cookingRecipeId && recipes && !recipes.some((r) => r.id === cookingRecipeId)) {
      stopCooking();
    }
  }, [readOnly, cookingRecipeId, recipes, stopCooking]);

  if (isLoading) {
    return (
      <div className="flex flex-col items-center py-20">
        <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
        <p className="mt-4 text-sm text-muted-foreground">Loading...</p>
      </div>
    );
  }

  // No recipe selected — empty state
  if (!cookingRecipeId) {
    return (
      <div>
        <div className="flex justify-end p-4"><FeedbackButton /></div>
        {disconnected && (
          <div className="px-4">
            <OfflineBanner variant={offline ? "snapshot" : "live"} />
          </div>
        )}
        <div className="flex min-h-[calc(100dvh-12rem)] flex-col items-center justify-center px-6 text-center">
        <div className="mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-muted">
          <BookOpen className="h-8 w-8 text-muted-foreground" />
        </div>
        <h1 className="text-lg font-semibold">Ready to cook?</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Pick a recipe to start cooking
        </p>
        <Link
          href="/recipes"
          className="mt-4 inline-flex items-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90"
        >
          Browse Recipes
        </Link>
        </div>
      </div>
    );
  }

  // Recipe set but not found (deleted or missing from offline snapshot)
  const recipe = recipes?.find((r) => r.id === cookingRecipeId);
  if (!recipe) {
    return (
      <div className="flex flex-col items-center justify-center px-6 py-20 text-center">
        {disconnected && <OfflineBanner variant={offline ? "snapshot" : "live"} />}
        <p className="text-sm text-muted-foreground">
          {offline
            ? "This recipe is not available offline yet."
            : "That recipe is no longer available."}
        </p>
        <Link
          href="/recipes"
          className="mt-4 inline-flex items-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90"
        >
          Browse Recipes
        </Link>
      </div>
    );
  }

  return (
    <div>
      {disconnected && (
        <div className="px-4 pt-3">
          <OfflineBanner variant={offline ? "snapshot" : "live"} />
        </div>
      )}
      <CookingView recipe={recipe} offline={readOnly} />
    </div>
  );
}
