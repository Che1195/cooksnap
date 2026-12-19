import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { serializeRecipeExport } from "@/lib/recipe-export";
import type { ImagePersistResult, useRecipeActions } from "@/lib/convex/use-recipes";
import type { Recipe } from "@/types";
import ProfilePage from "./page";

type RecipeActions = ReturnType<typeof useRecipeActions>;
const actions = vi.hoisted(() => ({
  addRecipe: vi.fn<RecipeActions["addRecipe"]>(),
  updateRecipe: vi.fn<RecipeActions["updateRecipe"]>(),
  setRecipeImage: vi.fn<RecipeActions["setRecipeImage"]>(),
  updateTags: vi.fn<RecipeActions["updateTags"]>(),
  waitForImagePersistence: vi.fn<(recipeId: string) => Promise<ImagePersistResult | null>>(),
}));

const toastSpies = vi.hoisted(() => ({
  success: vi.fn(),
  warning: vi.fn(),
  error: vi.fn(),
}));

vi.mock("@/lib/convex/use-recipes", () => ({
  useRecipes: () => [],
  useRecipeActions: () => actions,
  isPersistableImage: (image: string | null | undefined): image is string =>
    typeof image === "string" && (/^https?:\/\//.test(image) || image.startsWith("data:image/")),
  waitForImagePersistence: (recipeId: string) => actions.waitForImagePersistence(recipeId),
}));
vi.mock("@/lib/convex/use-user", () => ({
  useCurrentUser: () => ({ profile: null }),
}));
vi.mock("convex/react", () => ({
  useMutation: () => vi.fn(),
}));
vi.mock("sonner", () => ({
  toast: toastSpies,
}));

beforeEach(() => {
  vi.clearAllMocks();
  actions.addRecipe.mockResolvedValue("new-recipe");
  actions.updateRecipe.mockResolvedValue(undefined);
  actions.setRecipeImage.mockResolvedValue(undefined);
  actions.updateTags.mockResolvedValue(undefined);
  actions.waitForImagePersistence.mockResolvedValue("persisted");
});

afterEach(() => {
  cleanup();
});

describe("ProfilePage backup export/import", () => {
  it("describes JSON exports as recipe data with image links rather than bundled files", () => {
    render(<ProfilePage />);
    expect(
      screen.getByText(/recipe data with image links rather than bundled image files/i),
    ).toBeTruthy();
  });

  it("passes a backup image to recipe creation and only metadata to updateRecipe", async () => {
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
    await waitFor(() => expect(toastSpies.success).toHaveBeenCalled());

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
    expect(actions.setRecipeImage).not.toHaveBeenCalled();
    expect(toastSpies.warning).not.toHaveBeenCalled();
  });

  it("clears dead storage links and explicitly reports unrecoverable images during restore", async () => {
    actions.waitForImagePersistence.mockResolvedValue("failed");
    const recipe: Recipe = {
      id: "backup-storage-recipe",
      createdAt: "2026-09-14T00:00:00Z",
      title: "Roast Chicken",
      image: "https://example.convex.cloud/api/storage/deleted-blob-id",
      ingredients: ["1 whole chicken"],
      instructions: ["Roast until golden."],
      sourceUrl: "https://example.com/roast-chicken",
      tags: [],
      isFavorite: false,
      prepTime: null,
      cookTime: null,
      totalTime: null,
      servings: null,
      author: null,
      cuisineType: null,
      difficulty: null,
      rating: null,
      notes: null,
    };
    const backup = serializeRecipeExport([recipe]);
    const file = Object.assign(new File([backup], "recipes.json"), {
      text: async () => backup,
    });

    render(<ProfilePage />);
    fireEvent.change(screen.getByLabelText("Import recipes from JSON file"), {
      target: { files: [file] },
    });

    await waitFor(() => expect(toastSpies.warning).toHaveBeenCalled());
    expect(actions.setRecipeImage).toHaveBeenCalledExactlyOnceWith("new-recipe", null);
    expect(toastSpies.warning).toHaveBeenCalledWith(
      "Imported 1 recipe. 1 image could not be recovered (Roast Chicken).",
    );
    expect(
      screen.getByText("Imported 1 recipe. 1 image could not be recovered (Roast Chicken)."),
    ).toBeTruthy();
  });
});
