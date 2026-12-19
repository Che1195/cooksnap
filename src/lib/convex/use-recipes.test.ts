import { renderHook } from "@testing-library/react";
import { getFunctionName, type FunctionReference } from "convex/server";
import { afterEach, expect, it, vi } from "vitest";
import { api } from "@convex/_generated/api";
import type { FunctionArgs } from "convex/server";
import { useRecipeActions, waitForImagePersistence } from "./use-recipes";

type SetImageArgs = FunctionArgs<typeof api.images.setRecipeImage>;
type CreateArgs = FunctionArgs<typeof api.recipes.create>;
const { setImage, createRecipe } = vi.hoisted(() => ({
  setImage: vi.fn<(args: SetImageArgs) => Promise<boolean>>(),
  createRecipe: vi.fn<(args: CreateArgs) => Promise<string>>(),
}));

vi.mock("convex/react", () => ({
  useMutation: (mutation: FunctionReference<"mutation">) => {
    if (getFunctionName(mutation) === getFunctionName(api.images.setRecipeImage)) {
      return setImage;
    }
    if (getFunctionName(mutation) === getFunctionName(api.recipes.create)) {
      return createRecipe;
    }
    return vi.fn();
  },
}));

afterEach(() => vi.unstubAllGlobals());

it.each([
  { changed: true, image: "https://example.com/rice.jpg", persists: true },
  { changed: true, image: "data:image/png;base64,AA==", persists: true },
  { changed: false, image: "https://example.com/rice.jpg", persists: false },
  { changed: true, image: null, persists: false },
  { changed: true, image: "blob:preview", persists: false },
])("persists changed images only if supported ($changed, $image)", async ({ changed, image, persists }) => {
  setImage.mockReset().mockResolvedValue(changed);
  const fetchImage = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", fetchImage);
  const { result } = renderHook(() => useRecipeActions());

  await result.current.setRecipeImage("recipe-1", image);

  expect(setImage).toHaveBeenCalledExactlyOnceWith({ id: "recipe-1", image });
  if (persists) {
    expect(fetchImage).toHaveBeenCalledExactlyOnceWith("/api/persist-image", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ recipeId: "recipe-1", imageUrl: image }),
    });
  } else {
    expect(fetchImage).not.toHaveBeenCalled();
  }
});

it.each([
  { response: () => Response.json({ image: "https://convex.cloud/storage/new" }), expected: "persisted" },
  { response: () => Response.json({ skipped: true }), expected: "skipped" },
  { response: () => new Response(null, { status: 502 }), expected: "failed" },
])("tracks background image persistence result ($expected) for addRecipe", async ({ response, expected }) => {
  createRecipe.mockReset().mockResolvedValue("recipe-99");
  const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  const fetchImage = vi.fn<typeof fetch>().mockResolvedValue(response());
  vi.stubGlobal("fetch", fetchImage);
  const { result } = renderHook(() => useRecipeActions());

  const id = await result.current.addRecipe(
    {
      title: "Soup",
      image: "https://example.convex.cloud/api/storage/deleted-blob",
      ingredients: ["water"],
      instructions: ["boil"],
      prepTime: null,
      cookTime: null,
      totalTime: null,
      servings: null,
      author: null,
      cuisineType: null,
    },
    "https://example.com/soup",
  );

  // Allow fast-settling background persistence to complete before awaiting it.
  await Promise.resolve();
  await Promise.resolve();
  expect(await waitForImagePersistence(id)).toBe(expected);
  expect(await waitForImagePersistence(id)).toBeNull();
  errorSpy.mockRestore();
});
