import { Suspense } from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useRecipeStore } from "@/stores/recipe-store";
import type { Recipe } from "@/types";
import CookPage from "./cook/page";
import RecipeDetailPage from "./recipes/[id]/page";

const snapshotState = vi.hoisted(() => ({
  data: undefined as Recipe[] | undefined,
  offline: true,
  disconnected: true,
}));

vi.mock("@/lib/convex/use-offline-snapshot", () => ({
  useOfflineSnapshot: () => snapshotState,
}));
vi.mock("@/lib/convex/use-recipes", () => ({
  useRecipes: () => undefined,
  useRecipeActions: () => ({
    deleteRecipe: vi.fn(),
    updateTags: vi.fn(),
  }),
}));
vi.mock("@/lib/convex/use-checked", () => ({
  useCheckedIngredients: () => ({}),
  useCheckedActions: () => ({
    toggleIngredient: vi.fn(),
    clearCheckedIngredients: vi.fn(),
  }),
}));
vi.mock("@/lib/convex/use-groups", () => ({
  useGroups: () => [{ id: "fav", name: "Favorites", sortOrder: 0, isDefault: true, createdAt: "" }],
  useGroupMembers: () => ({}),
  useGroupActions: () => ({
    addRecipeToGroup: vi.fn(),
    removeRecipeFromGroup: vi.fn(),
    createGroup: vi.fn(),
  }),
}));
vi.mock("@/lib/convex/use-shopping", () => ({
  useShoppingActions: () => ({ addIngredientsToShoppingList: vi.fn() }),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), back: vi.fn() }),
}));
vi.mock("@/components/feedback-button", () => ({
  FeedbackButton: () => null,
}));

const sampleRecipe: Recipe = {
  id: "rec-offline",
  title: "Offline Pasta",
  image: null,
  ingredients: ["1 lb pasta"],
  instructions: ["Boil pasta until tender."],
  sourceUrl: "https://example.com/pasta",
  tags: ["quick"],
  isFavorite: false,
  createdAt: "2026-11-09T00:00:00Z",
};

beforeEach(() => {
  useRecipeStore.getState().clear();
  snapshotState.data = [sampleRecipe];
  snapshotState.offline = true;
  snapshotState.disconnected = true;
});

afterEach(() => {
  cleanup();
  useRecipeStore.getState().clear();
});

describe("Offline snapshot support on recipe detail and cook pages", () => {
  it("renders CookPage from the saved offline snapshot without spinning and disables Convex writes", () => {
    useRecipeStore.getState().startCooking("rec-offline", 1);
    render(<CookPage />);

    expect(screen.getByText("Offline Pasta")).toBeTruthy();
    expect(screen.getByText(/Offline, showing your saved copy/i)).toBeTruthy();
    expect(screen.getByRole("button", { name: /add to list/i }).hasAttribute("disabled")).toBe(true);
  });

  it("renders CookPage fallback message instead of an infinite spinner when offline with no snapshot", () => {
    snapshotState.data = undefined;
    useRecipeStore.getState().startCooking("rec-offline", 1);
    render(<CookPage />);

    expect(screen.queryByText("Loading...")).toBeNull();
    expect(screen.getByText(/not available offline yet/i)).toBeTruthy();
  });

  it("renders RecipeDetailPage from the saved offline snapshot and disables edit/delete actions", async () => {
    const params = Promise.resolve({ id: "rec-offline" });
    await act(async () => {
      render(
        <Suspense fallback={null}>
          <RecipeDetailPage params={params} />
        </Suspense>,
      );
    });

    expect(await screen.findByRole("heading", { name: "Offline Pasta" })).toBeTruthy();
    expect(screen.getByText(/Offline, showing your saved copy/i)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Edit recipe" }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("button", { name: "Delete" }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("button", { name: /schedule/i }).hasAttribute("disabled")).toBe(true);
  });
});
