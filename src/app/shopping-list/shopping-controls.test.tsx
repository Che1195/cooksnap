import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Toaster, toast } from "sonner";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import MealPlanPage from "../meal-plan/page";
import ShoppingListPage from "./page";

const actions = vi.hoisted(() => ({
  generateShoppingList: vi.fn<(dates: string[]) => Promise<void>>(),
  clearCheckedItems: vi.fn(),
  clearShoppingList: vi.fn(),
  restoreShoppingItems: vi.fn(),
}));

const listData = vi.hoisted(() => ({
  shopping: [{ id: "visible", text: "Apples", checked: true }],
  grocery: [] as Array<{ id: string; text: string; checked: boolean }>,
}));

vi.mock("@/lib/convex/use-shopping", () => ({
  useShoppingActions: () => actions,
  useShoppingList: () => listData.shopping,
}));
vi.mock("@/lib/convex/use-offline-snapshot", () => ({
  useOfflineSnapshot: (_key: string, data: unknown) => ({ data, offline: false, disconnected: false }),
}));
vi.mock("@/lib/convex/use-grocery", () => ({ useGroceryList: () => listData.grocery, useGroceryActions: () => ({}) }));
vi.mock("@/lib/convex/use-recipes", () => ({ useRecipes: () => [] }));
vi.mock("@/lib/convex/use-meal-plan", () => ({ useMealPlan: () => ({}), useMealPlanActions: () => ({}) }));
vi.mock("@/lib/convex/use-templates", () => ({ useTemplates: () => [], useTemplateActions: () => ({}) }));
vi.mock("convex/react", () => ({ useConvex: () => ({}) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({}), useSearchParams: () => new URLSearchParams() }));
vi.mock("@/components/user-menu", () => ({ UserMenu: () => null }));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 11, 30, 12)); // Wednesday, local time
  listData.shopping = [{ id: "visible", text: "Apples", checked: true }];
  listData.grocery = [];
  actions.generateShoppingList.mockResolvedValue(undefined);
  actions.restoreShoppingItems.mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  toast.dismiss();
  vi.useRealTimers();
  vi.resetAllMocks();
});

it("generates the shopping tab's current Monday through Sunday, across New Year", () => {
  render(<ShoppingListPage />);
  fireEvent.click(screen.getByRole("button", { name: "Generate from this week's meal plan" }));
  expect(actions.generateShoppingList).toHaveBeenCalledExactlyOnceWith([
    "2026-12-28", "2026-12-29", "2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02", "2027-01-03",
  ]);
});

it("generates only the day selected on the shopping tab", () => {
  render(<ShoppingListPage />);
  fireEvent.click(screen.getByRole("button", { name: /^Fri\s*1$/ }));
  expect(actions.generateShoppingList).toHaveBeenCalledExactlyOnceWith(["2027-01-01"]);
});

it("generates the displayed planner week after navigation", () => {
  render(<MealPlanPage />);
  fireEvent.click(screen.getByRole("button", { name: "Next week" }));
  expect(screen.getByText("Jan 4 – Jan 10")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Shopping List" }));
  expect(actions.generateShoppingList).toHaveBeenCalledExactlyOnceWith([
    "2027-01-04", "2027-01-05", "2027-01-06", "2027-01-07", "2027-01-08", "2027-01-09", "2027-01-10",
  ]);
});

it.each([
  { button: "Clear (1)", mutation: "clearCheckedItems", message: "Cleared 2 items" },
  { button: "Clear all", mutation: "clearShoppingList", message: "Cleared all 2 items" },
] as const)("$button offers Undo for the rows returned by the mutation", async ({ button, mutation, message }) => {
  // Another client changed the list after this page rendered.
  const removed = [
    { text: "Apples", checked: true },
    {
      text: "1 cup rice",
      checked: true,
      recipeId: "rice",
      planned: { ingredient: "1 cup rice", servings: ["2027-01-01/dinner/0"] },
    },
  ];
  actions[mutation].mockResolvedValue(removed);
  render(<><ShoppingListPage /><Toaster /></>);
  fireEvent.click(screen.getByRole("button", { name: button }));
  await screen.findByText(message);
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  expect(actions.restoreShoppingItems).toHaveBeenCalledExactlyOnceWith(removed);
  await waitFor(() => expect(screen.queryByRole("button", { name: "Undo" })).toBeNull());
});

it("displays range and decimal quantities as stored without rewriting amounts (CS-09)", () => {
  listData.shopping = [
    { id: "range", text: "1-2 cups rice, rinsed", checked: false },
    { id: "dec", text: "0.3 cup milk", checked: false },
    { id: "beef", text: "1.4 lb beef", checked: false },
  ];
  render(<ShoppingListPage />);
  expect(screen.getByText("1-2 cups rice")).toBeTruthy();
  expect(screen.getByText(", rinsed")).toBeTruthy();
  expect(screen.getByText("0.3 cup milk")).toBeTruthy();
  expect(screen.getByText("1.4 lb beef")).toBeTruthy();
  expect(screen.queryByText("1 cups rice")).toBeNull();
  expect(screen.queryByText("1/4 cup milk")).toBeNull();
});
