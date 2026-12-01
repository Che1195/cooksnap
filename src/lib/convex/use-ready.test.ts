import { renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { FunctionReturnType } from "convex/server";
import { api } from "@convex/_generated/api";
import { useConvexReady } from "./use-ready";

type CurrentUser = FunctionReturnType<typeof api.users.current>;
const mocks = vi.hoisted(() => ({
  authenticated: false,
  query: vi.fn<() => CurrentUser | undefined>(),
}));

vi.mock("convex/react", () => ({
  useConvexAuth: () => ({ isAuthenticated: mocks.authenticated }),
  useQuery: mocks.query,
}));

it("requires both Convex authentication and a provisioned user", () => {
  const { result, rerender } = renderHook(() => useConvexReady());
  expect(result.current).toBe(false);
  expect(mocks.query).toHaveBeenLastCalledWith(api.users.current, "skip");

  mocks.authenticated = true;
  rerender();
  expect(result.current).toBe(false);
  expect(mocks.query).toHaveBeenLastCalledWith(api.users.current, {});

  mocks.query.mockReturnValue(null);
  rerender();
  expect(result.current).toBe(false);

  mocks.query.mockReturnValue({
    id: "user-1",
    email: "alice@example.com",
    displayName: null,
    avatarUrl: null,
    reviewBeforeSaving: true,
    createdAt: "2026-09-14T00:00:00Z",
    updatedAt: "2026-09-14T00:00:00Z",
  });
  rerender();
  expect(result.current).toBe(true);

  mocks.authenticated = false;
  rerender();
  expect(result.current).toBe(false);
  expect(mocks.query).toHaveBeenLastCalledWith(api.users.current, "skip");
});
