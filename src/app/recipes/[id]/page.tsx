"use client";

import { use, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowLeft, Pencil, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { FeedbackButton } from "@/components/feedback-button";
import { OfflineBanner } from "@/components/offline-banner";
import { RecipeDetail } from "@/components/recipe-detail";
import { RecipeEditForm } from "@/components/recipe-edit-form";
import { useRecipeStore } from "@/stores/recipe-store";
import { useRecipeActions, useRecipes } from "@/lib/convex/use-recipes";
import { useOfflineSnapshot } from "@/lib/convex/use-offline-snapshot";
import { toast } from "sonner";

export default function RecipeDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = use(params);
  const router = useRouter();
  // Read from the list rather than `useRecipe(id)`: `api.recipes.get` validates
  // its argument as an `Id<"recipes">`, so a hand-typed or stale URL would throw
  // instead of rendering the "Recipe not found" state below.
  const { data: recipes, offline, disconnected } = useOfflineSnapshot("recipes", useRecipes());
  const readOnly = offline || disconnected;
  const isLoading = !offline && recipes === undefined;
  const recipe = recipes?.find((r) => r.id === id);
  const { deleteRecipe } = useRecipeActions();
  const startCooking = useRecipeStore((s) => s.startCooking);
  const [editing, setEditing] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);

  if (isLoading || isDeleting) {
    return (
      <div className="flex flex-col items-center py-20">
        <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
        <p className="mt-4 text-sm text-muted-foreground">
          {isDeleting ? "Deleting recipe..." : "Loading recipe..."}
        </p>
      </div>
    );
  }

  if (!recipe) {
    return (
      <div className="flex flex-col items-center py-20 text-center px-4">
        {disconnected && <OfflineBanner variant={offline ? "snapshot" : "live"} />}
        <span className="text-4xl" role="img" aria-label="Not found">
          🤷
        </span>
        <p className="mt-4 text-muted-foreground">
          {offline ? "Recipe not available offline." : "Recipe not found."}
        </p>
        <Button
          variant="outline"
          className="mt-4"
          onClick={() => router.back()}
        >
          Go back
        </Button>
      </div>
    );
  }

  const handleDelete = async () => {
    if (readOnly) return;
    setIsDeleting(true);
    try {
      await deleteRecipe(recipe.id);
      router.push("/recipes");
    } catch {
      setIsDeleting(false);
      toast.error("Failed to delete recipe");
    }
  };

  const handleCook = (ratio: number) => {
    startCooking(recipe.id, ratio);
    router.push("/cook");
  };

  return (
    <div>
      <div className="sticky top-0 z-10 flex items-center gap-2 border-b bg-background/95 p-3 backdrop-blur">
        <Button
          variant="ghost"
          size="icon"
          onClick={() => router.back()}
          aria-label="Go back"
        >
          <ArrowLeft className="h-5 w-5" />
        </Button>
        <span className="line-clamp-1 flex-1 text-sm font-medium">
          {recipe.title}
        </span>
        <Button
          variant="ghost"
          size="icon"
          disabled={readOnly && !editing}
          onClick={() => setEditing(!editing)}
          aria-label={editing ? "Cancel editing" : "Edit recipe"}
        >
          <Pencil className="h-4 w-4" />
        </Button>
        <FeedbackButton />
      </div>
      {disconnected && (
        <div className="px-4 pt-3">
          <OfflineBanner variant={offline ? "snapshot" : "live"} />
        </div>
      )}
      {editing && !readOnly ? (
        <RecipeEditForm
          recipe={recipe}
          onSave={() => setEditing(false)}
          onCancel={() => setEditing(false)}
        />
      ) : (
        <RecipeDetail
          key={recipe.id}
          recipe={recipe}
          offline={readOnly}
          onDelete={handleDelete}
          onCook={handleCook}
        />
      )}
    </div>
  );
}
