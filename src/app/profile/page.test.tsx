import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { serializeRecipeExport } from "@/lib/recipe-export";
import type { useRecipeActions } from "@/lib/convex/use-recipes";
import type { Recipe } from "@/types";
import ProfilePage from "./page";

type RecipeActions = ReturnType<typeof useRecipeActions>;
const actions = vi.hoisted(() => ({
  addRecipe: vi.fn<RecipeActions["addRecipe"]>(),
  updateRecipe: vi.fn<RecipeActions["updateRecipe"]>(),
  updateTags: vi.fn<RecipeActions["updateTags"]>(),
}));

vi.mock("@/lib/convex/use-recipes", () => ({
  useRecipes: () => [],
  useRecipeActions: () => actions,
}));
vi.mock("@/lib/convex/use-user", () => ({
  useCurrentUser: () => ({ profile: null }),
}));
vi.mock("convex/react", () => ({
  useMutation: () => vi.fn(),
}));

it("passes a backup image to recipe creation and only metadata to updateRecipe", async () => {
  actions.addRecipe.mockResolvedValue("new-recipe");
  const recipe: Recipe = {
    id: "backup-recipe",
    createdAt: "2026-09-14T00:00:00Z",
    title: "Rice",
    image: "https://example.com/rice.jpg",
    ingredients: ["1 cup rice"],
    instructions: ["Cook the rice."],
    sourceUrl: "https://example.com/rice",
    rating: 4,
    difficulty: "Easy",
    isFavorite: true,
    notes: "Use a lid.",
    tags: ["weeknight"],
  };
  const backup = serializeRecipeExport([recipe]);
  const file = Object.assign(new File([backup], "recipes.json"), {
    text: async () => backup,
  });

  render(<ProfilePage />);
  fireEvent.change(screen.getByLabelText("Import recipes from JSON file"), {
    target: { files: [file] },
  });
  await waitFor(() => expect(screen.getByRole("button", { name: "Import recipes" })).toBeTruthy());

  expect(actions.addRecipe).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ title: recipe.title, image: recipe.image }),
    recipe.sourceUrl,
  );
  expect(actions.updateRecipe).toHaveBeenCalledExactlyOnceWith("new-recipe", {
    rating: 4,
    difficulty: "Easy",
    isFavorite: true,
    notes: "Use a lid.",
  });
  expect(actions.updateTags).toHaveBeenCalledExactlyOnceWith("new-recipe", recipe.tags);
});
