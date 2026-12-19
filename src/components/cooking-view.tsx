"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { RecipeImage } from "@/components/recipe-image";
import { Flame, Clock, Users, Check, ShoppingCart } from "lucide-react";
import { toast } from "sonner";
import { FeedbackButton } from "@/components/feedback-button";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useRecipeStore } from "@/stores/recipe-store";
import {
  useCheckedActions,
  useCheckedIngredients,
} from "@/lib/convex/use-checked";
import { useShoppingActions } from "@/lib/convex/use-shopping";
import { formatDuration } from "@/lib/utils";
import { projectRecipe } from "@/lib/recipe-interpretation";
import { servingLabel } from "@/lib/recipe-serving";
import { groupIngredientsByCategory } from "@/lib/ingredient-categorizer";
import { highlightIngredients } from "@/lib/ingredient-highlighter";
import type { Recipe } from "@/types";

/** Stable empty array to avoid re-renders when no ingredients are checked. */
const EMPTY_ARRAY: number[] = [];

interface CookingViewProps {
  recipe: Recipe;
  offline?: boolean;
}

/**
 * Kitchen-optimized recipe view with large text, full-width step tap targets,
 * and minimal chrome. Designed for hands-free/messy-hands cooking.
 */
export function CookingView({ recipe, offline = false }: CookingViewProps) {
  const router = useRouter();
  const ratio = useRecipeStore((s) => s.cookingRatio);
  const setCookingRatio = useRecipeStore((s) => s.setCookingRatio);
  const projection = useMemo(
    () => projectRecipe(recipe, ratio),
    [recipe, ratio],
  );
  const stopCooking = useRecipeStore((s) => s.stopCooking);
  const cookingCompletedSteps = useRecipeStore((s) => s.cookingCompletedSteps);
  const toggleCookingStep = useRecipeStore((s) => s.toggleCookingStep);
  const checked = useCheckedIngredients()?.[recipe.id] ?? EMPTY_ARRAY;
  const { toggleIngredient } = useCheckedActions();
  const { addIngredientsToShoppingList } = useShoppingActions();

  /** Optimistic on the hook; the toast only fires if the server rejects it. */
  const toggleChecked = (index: number) => {
    if (offline) return;
    void toggleIngredient(recipe.id, index).catch(() =>
      toast.error("Failed to update ingredient"),
    );
  };

  const [doneDialogOpen, setDoneDialogOpen] = useState(false);
  const completedCount = cookingCompletedSteps.size;
  const totalSteps = recipe.instructions.length;
  const progress = totalSteps > 0 ? (completedCount / totalSteps) * 100 : 0;

  const cookDisplay = formatDuration(recipe.cookTime);
  const totalDisplay = formatDuration(recipe.totalTime);
  const timeDisplay = cookDisplay || totalDisplay;

  const ingredientGroups = useMemo(
    () => groupIngredientsByCategory(recipe.ingredients),
    [recipe.ingredients],
  );

  const [ingredientView, setIngredientView] = useState<"category" | "original">(
    "category",
  );

  const handleDone = () => {
    stopCooking();
    toast.success("Nice work! Recipe complete.");
    router.push("/");
  };

  return (
    <div className="pb-24">
      {/* Progress bar */}
      <div className="sticky top-0 z-10 bg-background">
        <div
          className="h-1 w-full bg-muted"
          role="progressbar"
          aria-valuenow={Math.round(progress)}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-label="Cooking progress"
        >
          <div
            className="h-1 bg-primary transition-all duration-300"
            style={{ width: `${progress}%` }}
          />
        </div>

        {/* Header */}
        <div className="flex items-center justify-between gap-3 px-4 py-3 border-b">
          <h1 className="text-lg font-bold leading-tight line-clamp-2 flex-1">
            {recipe.title}
          </h1>
          <Button
            size="sm"
            variant="outline"
            onClick={() => setDoneDialogOpen(true)}
          >
            <Check className="mr-1 h-4 w-4" aria-hidden="true" />
            Done
          </Button>
          <FeedbackButton />
        </div>
      </div>

      {/* Recipe image */}
      {recipe.image && (
        <div className="relative aspect-[16/9] w-full bg-muted">
          <RecipeImage
            src={recipe.image}
            alt={recipe.title}
            fill
            className="object-cover"
            sizes="100vw"
            priority
          />
        </div>
      )}

      <div className="space-y-6 p-4">
        {/* Info strip */}
        <div className="flex flex-wrap gap-3">
          {timeDisplay && (
            <div className="inline-flex items-center gap-1.5 rounded-full bg-muted px-3 py-1.5 text-sm">
              <Clock className="h-4 w-4" aria-hidden="true" />
              <span>{timeDisplay}</span>
            </div>
          )}
          <div className="inline-flex items-center gap-1.5 rounded-full bg-muted px-3 py-1.5 text-sm">
            <Users className="h-4 w-4" aria-hidden="true" />
            <span>{servingLabel(recipe.servings, ratio)}</span>
          </div>
        </div>

        {ratio !== 1 && (
          <Button variant="ghost" size="sm" onClick={() => setCookingRatio(1)}>
            Reset amounts
          </Button>
        )}
        {projection.warnings.map((warning) => (
          <p
            key={warning}
            role="status"
            className="text-sm text-muted-foreground"
          >
            {warning}
          </p>
        ))}
        {/* Ingredients */}
        <div>
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-lg font-semibold">Ingredients</h2>
            <Button
              variant="ghost"
              size="sm"
              className="h-7 text-xs text-muted-foreground"
              disabled={offline}
              onClick={() => {
                void addIngredientsToShoppingList(
                  projection.ingredients,
                  recipe.id,
                ).then(
                  () => toast.success("Ingredients added to shopping list"),
                  () =>
                    toast.error("Failed to add ingredients to shopping list"),
                );
              }}
            >
              <ShoppingCart className="mr-1 h-3 w-3" aria-hidden="true" />
              Add to list
            </Button>
          </div>
          <Tabs
            value={ingredientView}
            onValueChange={(v) =>
              setIngredientView(v as "category" | "original")
            }
            className="mb-3"
          >
            <TabsList className="h-7">
              <TabsTrigger value="category" className="text-xs px-2.5 h-6">
                By Category
              </TabsTrigger>
              <TabsTrigger value="original" className="text-xs px-2.5 h-6">
                As Written
              </TabsTrigger>
            </TabsList>
          </Tabs>
          {ingredientView === "category" ? (
            <div className="space-y-3">
              {ingredientGroups.map((group) => (
                <div key={group.category}>
                  <h3 className="mb-1 text-sm font-medium uppercase tracking-wide text-muted-foreground">
                    {group.category}
                  </h3>
                  <ul className="space-y-0" role="list">
                    {group.items.map(({ originalIndex }) => {
                      const isChecked = checked.includes(originalIndex);
                      return (
                        <li
                          key={originalIndex}
                          role="checkbox"
                          tabIndex={0}
                          aria-checked={isChecked}
                          className="flex items-center gap-3 rounded-md px-2 py-1 transition-colors hover:bg-accent/50 cursor-pointer"
                          onClick={() => toggleChecked(originalIndex)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              toggleChecked(originalIndex);
                            }
                          }}
                        >
                          <Checkbox
                            checked={isChecked}
                            onCheckedChange={() => toggleChecked(originalIndex)}
                            onClick={(e) => e.stopPropagation()}
                            className="shrink-0"
                            tabIndex={-1}
                            aria-hidden="true"
                          />
                          <span
                            className={`text-base leading-relaxed ${
                              isChecked
                                ? "text-muted-foreground line-through"
                                : ""
                            }`}
                          >
                            {projection.ingredients[originalIndex]}
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ))}
            </div>
          ) : (
            <ul className="space-y-0" role="list">
              {projection.ingredients.map((raw, originalIndex) => {
                if (raw.startsWith("## "))
                  return (
                    <li key={originalIndex}>
                      <h3 className="mb-1 mt-3 text-sm font-medium uppercase tracking-wide text-muted-foreground">
                        {raw.slice(3).replace(/:$/, "")}
                      </h3>
                    </li>
                  );
                const isChecked = checked.includes(originalIndex);
                return (
                  <li
                    key={originalIndex}
                    role="checkbox"
                    tabIndex={0}
                    aria-checked={isChecked}
                    className="flex items-center gap-3 rounded-md px-2 py-1 transition-colors hover:bg-accent/50 cursor-pointer"
                    onClick={() => toggleChecked(originalIndex)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        toggleChecked(originalIndex);
                      }
                    }}
                  >
                    <Checkbox
                      checked={isChecked}
                      onCheckedChange={() => toggleChecked(originalIndex)}
                      onClick={(e) => e.stopPropagation()}
                      className="shrink-0"
                      tabIndex={-1}
                      aria-hidden="true"
                    />
                    <span
                      className={`text-base leading-relaxed ${
                        isChecked ? "text-muted-foreground line-through" : ""
                      }`}
                    >
                      {projection.ingredients[originalIndex]}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {/* Instructions */}
        <div>
          <h2 className="mb-3 text-lg font-semibold">
            Steps
            <span className="ml-2 text-sm font-normal text-muted-foreground">
              {completedCount}/{totalSteps}
            </span>
          </h2>
          <div className="space-y-3">
            {projection.instructions.map((step, i) => {
              const isDone = cookingCompletedSteps.has(i);
              return (
                <button
                  key={i}
                  type="button"
                  className={`flex w-full items-start gap-3 rounded-lg border p-4 text-left transition-colors ${
                    isDone
                      ? "border-muted bg-muted/50"
                      : "border-border hover:bg-accent/30"
                  }`}
                  onClick={() => toggleCookingStep(i)}
                >
                  <span
                    className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-sm font-medium transition-colors ${
                      isDone
                        ? "bg-primary text-primary-foreground"
                        : "bg-muted text-muted-foreground"
                    }`}
                  >
                    {isDone ? <Check className="h-4 w-4" /> : i + 1}
                  </span>
                  <p
                    className={`text-base leading-relaxed pt-0.5 ${
                      isDone ? "text-muted-foreground line-through" : ""
                    }`}
                  >
                    {highlightIngredients(step.text, step.highlights)}
                  </p>
                </button>
              );
            })}
          </div>
        </div>

        {/* Done cooking button at bottom */}
        <Button
          className="w-full"
          size="lg"
          onClick={() => setDoneDialogOpen(true)}
        >
          <Flame className="mr-2 h-10 w-10" aria-hidden="true" />
          Done Cooking
        </Button>
      </div>

      {/* Finish cooking confirmation */}
      <AlertDialog open={doneDialogOpen} onOpenChange={setDoneDialogOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Finish cooking?</AlertDialogTitle>
            <AlertDialogDescription>
              This will clear your cooking progress for this recipe.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={handleDone}>Finish</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
