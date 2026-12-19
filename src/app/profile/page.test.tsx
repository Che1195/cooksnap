import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { serializeRecipeExport } from "@/lib/recipe-export";
import type { ImagePersistResult, useRecipeActions } from "@/lib/convex/use-recipes";
import type { Recipe, RecipeGroup } from "@/types";
import ProfilePage from "./page";

type RecipeActions = ReturnType<typeof useRecipeActions>;
const actions = vi.hoisted(() => ({
  addRecipe: vi.fn<RecipeActions["addRecipe"]>(),
  updateRecipe: vi.fn<RecipeActions["updateRecipe"]>(),
  setRecipeImage: vi.fn<RecipeActions["setRecipeImage"]>(),
  updateTags: vi.fn<RecipeActions["updateTags"]>(),
  waitForImagePersistence: vi.fn<(recipeId: string) => Promise<ImagePersistResult | null>>(),
  addRecipeToGroup: vi.fn<(groupId: string, recipeId: string) => Promise<void>>(),
}));

const state = vi.hoisted(() => ({
  recipes: [] as Recipe[],
  groups: [
    { id: "fav-group", name: "Favorites", sortOrder: 0, isDefault: true, createdAt: "2026-09-14T00:00:00Z" },
  ] as RecipeGroup[],
  groupMembers: {} as Record<string, string[]>,
}));

const toastSpies = vi.hoisted(() => ({
  success: vi.fn(),
  warning: vi.fn(),
  error: vi.fn(),
}));

vi.mock("@/lib/convex/use-recipes", () => ({
  useRecipes: () => state.recipes,
  useRecipeActions: () => actions,
  isPersistableImage: (image: string | null | undefined): image is string =>
    typeof image === "string" && (/^https?:\/\//.test(image) || image.startsWith("data:image/")),
  waitForImagePersistence: (recipeId: string) => actions.waitForImagePersistence(recipeId),
}));
vi.mock("@/lib/convex/use-groups", () => ({
  useGroups: () => state.groups,
  useGroupMembers: () => state.groupMembers,
  useGroupActions: () => ({ addRecipeToGroup: actions.addRecipeToGroup }),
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
  state.recipes = [];
  state.groupMembers = {};
  actions.addRecipe.mockResolvedValue("new-recipe");
  actions.updateRecipe.mockResolvedValue(undefined);
  actions.setRecipeImage.mockResolvedValue(undefined);
  actions.updateTags.mockResolvedValue(undefined);
  actions.addRecipeToGroup.mockResolvedValue(undefined);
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

  it("restores recipe metadata, tags, and favorites atomically and adds favorites to the Favorites group", async () => {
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
      undefined,
      {
        tags: recipe.tags,
        rating: 4,
        difficulty: "Easy",
        isFavorite: true,
        notes: "Use a lid.",
      },
    );
    expect(actions.updateRecipe).not.toHaveBeenCalled();
    expect(actions.updateTags).not.toHaveBeenCalled();
    expect(actions.addRecipeToGroup).toHaveBeenCalledExactlyOnceWith("fav-group", "new-recipe");
    expect(actions.setRecipeImage).not.toHaveBeenCalled();
    expect(toastSpies.warning).not.toHaveBeenCalled();
  });

  it("deduplicates repeated recipes within the same backup file", async () => {
    const recipe: Recipe = {
      id: "dup-1",
      createdAt: "2026-09-14T00:00:00Z",
      title: "Chili",
      image: null,
      ingredients: ["1 lb beans"],
      instructions: ["Simmer."],
      sourceUrl: "https://example.com/chili",
      tags: [],
      isFavorite: false,
    };
    const backup = serializeRecipeExport([recipe, { ...recipe, id: "dup-2", title: "  chili " }]);
    const file = Object.assign(new File([backup], "recipes.json"), {
      text: async () => backup,
    });

    render(<ProfilePage />);
    fireEvent.change(screen.getByLabelText("Import recipes from JSON file"), {
      target: { files: [file] },
    });
    await waitFor(() => expect(toastSpies.success).toHaveBeenCalled());

    expect(actions.addRecipe).toHaveBeenCalledTimes(1);
    expect(toastSpies.success).toHaveBeenCalledWith("Imported 1 recipe, skipped 1 duplicate");
  });

  it("exports recipes with isFavorite derived from the Favorites group", async () => {
    state.recipes = [
      {
        id: "rec-fav",
        createdAt: "2026-09-14T00:00:00Z",
        title: "Favorite Pasta",
        image: null,
        ingredients: ["1 lb pasta"],
        instructions: ["Boil."],
        sourceUrl: "",
        tags: [],
        isFavorite: false,
      },
    ];
    state.groupMembers = { "fav-group": ["rec-fav"] };

    let exportedBlob: Blob | null = null;
    const origCreateObjectURL = URL.createObjectURL;
    const origRevokeObjectURL = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn((blob: Blob | MediaSource) => {
      exportedBlob = blob as Blob;
      return "blob:export";
    });
    URL.revokeObjectURL = vi.fn();
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    try {
      render(<ProfilePage />);
      fireEvent.click(screen.getByRole("button", { name: /export recipes/i }));
      expect(exportedBlob).not.toBeNull();
      const rawJson = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(reader.error);
        reader.readAsText(exportedBlob!);
      });
      const json = JSON.parse(rawJson) as { recipes: Recipe[] };
      expect(json.recipes[0].isFavorite).toBe(true);
    } finally {
      URL.createObjectURL = origCreateObjectURL;
      URL.revokeObjectURL = origRevokeObjectURL;
      clickSpy.mockRestore();
    }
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
