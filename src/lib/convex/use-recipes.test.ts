import { renderHook } from "@testing-library/react";
import { getFunctionName, type FunctionReference } from "convex/server";
import { afterEach, expect, it, vi } from "vitest";
import { api } from "@convex/_generated/api";
import type { FunctionArgs } from "convex/server";
import { useRecipeActions } from "./use-recipes";

type SetImageArgs = FunctionArgs<typeof api.images.setRecipeImage>;
const { setImage } = vi.hoisted(() => ({
  setImage: vi.fn<(args: SetImageArgs) => Promise<boolean>>(),
}));

vi.mock("convex/react", () => ({
  useMutation: (mutation: FunctionReference<"mutation">) =>
    getFunctionName(mutation) === getFunctionName(api.images.setRecipeImage)
      ? setImage
      : vi.fn(),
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
