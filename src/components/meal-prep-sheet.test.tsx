import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MealPrepSheet, sortMealSlotKeys } from "./meal-prep-sheet";
import type { MealPlan, Recipe } from "@/types";

const mocks = vi.hoisted(() => ({
  assignMeal: vi.fn(),
  removeMealFromSlot: vi.fn(),
  mealPlan: {} as MealPlan,
}));

vi.mock("@/lib/convex/use-meal-plan", () => ({
  useMealPlan: () => mocks.mealPlan,
  useMealPlanActions: () => ({
    assignMeal: mocks.assignMeal,
    removeMealFromSlot: mocks.removeMealFromSlot,
  }),
}));
vi.mock("@/lib/convex/use-recipes", () => ({
  useRecipes: () => [],
}));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

const recipe: Recipe = {
  id: "rec-1",
  title: "Chicken Curry",
  image: null,
  ingredients: ["1 lb chicken"],
  instructions: ["Simmer."],
  sourceUrl: "",
  tags: [],
  servings: "4",
  isFavorite: false,
  createdAt: "2026-11-09T00:00:00Z",
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 10, 9, 12)); // Monday Nov 9, 2026
  mocks.mealPlan = {};
  mocks.assignMeal.mockReset().mockResolvedValue(true);
  mocks.removeMealFromSlot.mockReset().mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("sortMealSlotKeys", () => {
  it("sorts by date and then meal order (breakfast -> lunch -> dinner -> snack)", () => {
    const sorted = sortMealSlotKeys([
      "2026-11-10_dinner",
      "2026-11-10_lunch",
      "2026-11-09_snack",
      "2026-11-09_breakfast",
      "2026-11-10_breakfast",
    ]);
    expect(sorted.map((entry) => entry.key)).toEqual([
      "2026-11-09_breakfast",
      "2026-11-09_snack",
      "2026-11-10_breakfast",
      "2026-11-10_lunch",
      "2026-11-10_dinner",
    ]);
  });
});

describe("MealPrepSheet", () => {
  it("marks same-day lunch as fresh and dinner as leftover regardless of click order", async () => {
    const onOpenChange = vi.fn();
    render(<MealPrepSheet recipe={recipe} open onOpenChange={onOpenChange} />);

    // Pick dinner first, then lunch on Monday.
    fireEvent.click(screen.getByRole("button", { name: "Dinner on Mon" }));
    fireEvent.click(screen.getByRole("button", { name: "Lunch on Mon" }));
    fireEvent.click(screen.getByRole("button", { name: /add to 2\/4 slots/i }));

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(mocks.assignMeal).toHaveBeenNthCalledWith(1, "2026-11-09", "lunch", "rec-1", false);
    expect(mocks.assignMeal).toHaveBeenNthCalledWith(2, "2026-11-09", "dinner", "rec-1", true);
  });

  it("removes a pre-selected slot when unticked and confirmed", async () => {
    mocks.mealPlan = {
      "2026-11-09": {
        breakfast: [],
        lunch: [{ recipeId: "rec-1", isLeftover: false, position: 0 }],
        dinner: [],
        snack: [],
      },
    };
    const onOpenChange = vi.fn();
    render(<MealPrepSheet recipe={recipe} open onOpenChange={onOpenChange} />);

    fireEvent.click(screen.getByRole("button", { name: "Lunch on Mon" }));
    fireEvent.click(screen.getByRole("button", { name: /remove from 1 slot/i }));

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(mocks.removeMealFromSlot).toHaveBeenCalledExactlyOnceWith("2026-11-09", "lunch", "rec-1");
    expect(mocks.assignMeal).not.toHaveBeenCalled();
  });
});
