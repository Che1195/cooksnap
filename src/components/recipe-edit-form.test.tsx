import React from "react";
import Link from "next/link";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, expectTypeOf, it, vi } from "vitest";
import { RecipeEditForm } from "./recipe-edit-form";
import type { useRecipeActions } from "@/lib/convex/use-recipes";
import type { Recipe } from "@/types";
const { update, setImage } = vi.hoisted(() => ({ update: vi.fn(), setImage: vi.fn() }));
vi.mock("@/lib/convex/use-recipes", () => ({
  useRecipeActions: () => ({ updateRecipe: update, setRecipeImage: setImage }),
}));
const recipe: Recipe = {
  id: "r1",
  title: "Rice",
  ingredients: ["1 cup rice"],
  instructions: ["Boil rice."],
  sourceUrl: "https://example.com/rice",
  tags: [],
  createdAt: "",
  image: "https://example.com/rice.jpg",
  notes: "Use a lid.",
};
beforeEach(() => {
  update.mockReset().mockResolvedValue(undefined);
  setImage.mockReset().mockResolvedValue(undefined);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
it("submits actual metadata changes without image or source-bearing fields", async () => {
  type Update = ReturnType<typeof useRecipeActions>["updateRecipe"];
  expectTypeOf<Parameters<Update>[1]>().not.toHaveProperty("image");
  expectTypeOf<Parameters<Update>[1]>().not.toHaveProperty("sourceUrl");
  render(
    <RecipeEditForm recipe={recipe} onSave={vi.fn()} onCancel={vi.fn()} />,
  );
  fireEvent.change(screen.getByLabelText("Author"), {
    target: { value: "Chef" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save Changes" }));
  await waitFor(() =>
    expect(update).toHaveBeenCalledWith("r1", { author: "Chef" }),
  );
  expect(setImage).not.toHaveBeenCalled();
});
it("saves image removal and notes through their respective actions", async () => {
  const onSave = vi.fn();
  render(
    <RecipeEditForm recipe={recipe} onSave={onSave} onCancel={vi.fn()} />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Remove image" }));
  fireEvent.change(screen.getByLabelText("Notes"), {
    target: { value: "Use less water." },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save Changes" }));
  await waitFor(() => expect(onSave).toHaveBeenCalledOnce());
  expect(update).toHaveBeenCalledWith("r1", { notes: "Use less water." });
  expect(setImage).toHaveBeenCalledWith("r1", null);
});
it("preserves a background-persisted image when saving metadata edits", async () => {
  const onSave = vi.fn();
  const { rerender } = render(
    <RecipeEditForm recipe={recipe} onSave={onSave} onCancel={vi.fn()} />,
  );
  // Background persist-image updates the live recipe prop while the edit form is open.
  rerender(
    <RecipeEditForm
      recipe={{ ...recipe, image: "https://convex.cloud/storage/persisted.jpg" }}
      onSave={onSave}
      onCancel={vi.fn()}
    />,
  );
  fireEvent.change(screen.getByLabelText("Title"), {
    target: { value: "Jasmine rice" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save Changes" }));
  await waitFor(() => expect(onSave).toHaveBeenCalledOnce());
  expect(update).toHaveBeenCalledWith("r1", { title: "Jasmine rice" });
  expect(setImage).not.toHaveBeenCalled();
});
it("keeps the form open and retries image removal if setRecipeImage fails", async () => {
  const onSave = vi.fn();
  setImage.mockRejectedValueOnce(new Error("network")).mockResolvedValueOnce(undefined);
  render(
    <RecipeEditForm recipe={recipe} onSave={onSave} onCancel={vi.fn()} />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Remove image" }));
  fireEvent.click(screen.getByRole("button", { name: "Save Changes" }));
  await waitFor(() =>
    expect(screen.getByText(/Unable to save this recipe/i)).toBeTruthy(),
  );
  expect(onSave).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Save Changes" }));
  await waitFor(() => expect(onSave).toHaveBeenCalledOnce());
  expect(setImage).toHaveBeenCalledTimes(2);
  expect(setImage).toHaveBeenLastCalledWith("r1", null);
});
it("locks repeated save clicks and prevents cancellation after dispatch", async () => {
  update.mockImplementation(() => new Promise(() => {}));
  render(
    <RecipeEditForm recipe={recipe} onSave={vi.fn()} onCancel={vi.fn()} />,
  );
  fireEvent.change(screen.getByLabelText("Title"), {
    target: { value: "Brown rice" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save Changes" }));
  fireEvent.click(screen.getByRole("button", { name: "Save Changes" }));
  expect(update).toHaveBeenCalledTimes(1);
  expect(
    screen.getByRole("button", { name: "Cancel" }).closest("fieldset")
      ?.disabled,
  ).toBe(true);
});

it("does not render unsafe legacy source links", () => {
  render(
    <RecipeEditForm
      recipe={{ ...recipe, sourceUrl: "javascript:alert(1)" }}
      onSave={vi.fn()}
      onCancel={vi.fn()}
    />,
  );
  expect(
    screen.queryByRole("link", { name: "View original recipe" }),
  ).toBeNull();
});

it("keeps dirty edits when internal navigation is declined", () => {
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  const navigate = vi.fn((event: React.MouseEvent) => event.preventDefault());
  render(
    <>
      <RecipeEditForm recipe={recipe} onSave={vi.fn()} onCancel={vi.fn()} />
      <Link href="/recipes" onClick={navigate}>Recipes</Link>
    </>,
  );
  fireEvent.change(screen.getByLabelText("Title"), {
    target: { value: "Brown rice" },
  });
  expect(fireEvent.click(screen.getByRole("link", { name: "Recipes" }))).toBe(false);
  expect(confirm).toHaveBeenCalledWith("Discard your unsaved recipe changes?");
  expect(navigate).not.toHaveBeenCalled();
  expect((screen.getByLabelText("Title") as HTMLInputElement).value).toBe("Brown rice");
  confirm.mockReturnValue(true);
  fireEvent.click(screen.getByRole("link", { name: "Recipes" }));
  expect(navigate).toHaveBeenCalledOnce();
});


it.each([
  ["P0DT1H30M", "1 hr 30 min", "PT1H30M"],
  ["PT1.5H", "1 hr 30 min", "PT1H30M"],
  ["PT90S", "1 min 30 sec", "PT1M30S"],
])("shows and saves imported duration %s without losing time", async (iso, edit, saved) => {
  render(
    <RecipeEditForm
      recipe={{ ...recipe, prepTime: iso, cookTime: iso, totalTime: iso }}
      onSave={vi.fn()}
      onCancel={vi.fn()}
    />,
  );
  for (const label of ["Prep time", "Cook time", "Total time"]) {
    const input = screen.getByLabelText<HTMLInputElement>(label);
    expect(input.value).toBe(edit);
    // A harmless whitespace edit exercises parsing instead of untouched-value preservation.
    fireEvent.change(input, { target: { value: `${edit} ` } });
  }
  fireEvent.click(screen.getByRole("button", { name: "Save Changes" }));
  await waitFor(() => expect(update).toHaveBeenCalledWith("r1", {
    prepTime: saved, cookTime: saved, totalTime: saved,
  }));
});
