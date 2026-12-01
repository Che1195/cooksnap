import { cleanup, render } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { useRecipeStore } from "@/stores/recipe-store";

const auth = vi.hoisted(() => ({ isSignedIn: undefined as boolean | undefined }));

vi.mock("@clerk/nextjs", () => ({ useAuth: () => auth }));
vi.mock("convex/react", () => ({
  ConvexReactClient: class {},
  useConvexAuth: () => ({ isAuthenticated: false }),
  useMutation: () => undefined,
}));
vi.mock("convex/react-clerk", () => ({
  ConvexProviderWithClerk: ({ children }: { children: ReactNode }) => children,
}));

afterEach(() => {
  cleanup();
  useRecipeStore.getState().clear();
  localStorage.clear();
  vi.unstubAllEnvs();
});

it("clears the cooking session and all CookSnap snapshots on the sign-out transition", async () => {
  vi.stubEnv("NEXT_PUBLIC_CONVEX_URL", "https://cooksnap-test.convex.cloud");
  const { ConvexClientProvider } = await import("./convex-client-provider");
  const snapshotKeys = ["cooksnap:snapshot:alice:recipes", "cooksnap:snapshot:bob:shopping"];

  useRecipeStore.getState().startCooking("rice", 2);
  useRecipeStore.getState().toggleCookingStep(0);
  for (const key of snapshotKeys) localStorage.setItem(key, "[]");
  localStorage.setItem("other-app:settings", "keep");

  const provider = <ConvexClientProvider>{null}</ConvexClientProvider>;
  const { rerender } = render(provider);
  auth.isSignedIn = false;
  rerender(<ConvexClientProvider>{null}</ConvexClientProvider>);
  for (const key of snapshotKeys) expect(localStorage.getItem(key)).toBe("[]");
  expect(useRecipeStore.getState().cookingRecipeId).toBe("rice");

  auth.isSignedIn = true;
  rerender(<ConvexClientProvider>{null}</ConvexClientProvider>);
  auth.isSignedIn = undefined;
  rerender(<ConvexClientProvider>{null}</ConvexClientProvider>);
  expect(localStorage.getItem(snapshotKeys[0])).toBe("[]");

  auth.isSignedIn = false;
  rerender(<ConvexClientProvider>{null}</ConvexClientProvider>);
  expect(useRecipeStore.getState()).toMatchObject({
    cookingRecipeId: null,
    cookingCompletedSteps: new Set(),
    cookingRatio: 1,
  });
  for (const key of [...snapshotKeys, "cooksnap:cooking"]) {
    expect(localStorage.getItem(key)).toBeNull();
  }
  expect(localStorage.getItem("other-app:settings")).toBe("keep");
});
