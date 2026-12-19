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
  vi.restoreAllMocks();
});

it("clears the cooking session, CookSnap snapshots, and user caches on sign-out and expired online sessions", async () => {
  vi.stubEnv("NEXT_PUBLIC_CONVEX_URL", "https://cooksnap-test.convex.cloud");
  const deleteCache = vi.fn().mockResolvedValue(true);
  const keysCache = vi.fn().mockResolvedValue([
    "cooksnap-static-v2",
    "cooksnap-pages-v2",
    "cooksnap-images-v2",
  ]);
  Object.defineProperty(window, "caches", {
    configurable: true,
    value: { keys: keysCache, delete: deleteCache },
  });
  const postMessage = vi.fn();
  Object.defineProperty(navigator, "serviceWorker", {
    configurable: true,
    value: { controller: { postMessage } },
  });
  const onLineSpy = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);

  const { ConvexClientProvider } = await import("./convex-client-provider");
  const snapshotKeys = ["cooksnap:snapshot:alice:recipes", "cooksnap:snapshot:bob:shopping"];

  useRecipeStore.getState().startCooking("rice", 2);
  useRecipeStore.getState().toggleCookingStep(0);
  for (const key of snapshotKeys) localStorage.setItem(key, "[]");
  localStorage.setItem("other-app:settings", "keep");

  // While offline, initial undefined -> false preserves offline snapshots.
  auth.isSignedIn = undefined;
  const { rerender } = render(<ConvexClientProvider>{null}</ConvexClientProvider>);
  auth.isSignedIn = false;
  rerender(<ConvexClientProvider>{null}</ConvexClientProvider>);
  for (const key of snapshotKeys) expect(localStorage.getItem(key)).toBe("[]");
  expect(useRecipeStore.getState().cookingRecipeId).toBe("rice");

  // Explicit sign-out (true -> false) always clears store, snapshots, and SW user caches.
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
  expect(postMessage).toHaveBeenCalledWith({ type: "CLEAR_USER_CACHES" });
  await Promise.resolve();
  expect(deleteCache).toHaveBeenCalledWith("cooksnap-pages-v2");
  expect(deleteCache).toHaveBeenCalledWith("cooksnap-images-v2");
  expect(deleteCache).not.toHaveBeenCalledWith("cooksnap-static-v2");

  // While online, an expired session (initial undefined -> false) also sweeps stale snapshots.
  cleanup();
  onLineSpy.mockReturnValue(true);
  localStorage.setItem(snapshotKeys[0], "[]");
  useRecipeStore.getState().startCooking("soup", 1);
  auth.isSignedIn = undefined;
  const second = render(<ConvexClientProvider>{null}</ConvexClientProvider>);
  auth.isSignedIn = false;
  second.rerender(<ConvexClientProvider>{null}</ConvexClientProvider>);
  expect(localStorage.getItem(snapshotKeys[0])).toBeNull();
  expect(useRecipeStore.getState().cookingRecipeId).toBeNull();
});
