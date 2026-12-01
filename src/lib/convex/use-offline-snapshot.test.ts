import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useOfflineSnapshot } from "./use-offline-snapshot";

const mocks = vi.hoisted(() => ({
  userId: "alice" as string | null,
  connected: true,
}));

vi.mock("@clerk/nextjs", () => ({
  useAuth: () => ({ userId: mocks.userId }),
}));
vi.mock("convex/react", () => {
  const client = {
    connectionState: () => ({ isWebSocketConnected: mocks.connected }),
  };
  return { useConvex: () => client };
});

const aliceKey = "cooksnap:snapshot:alice:recipes";
const bobKey = "cooksnap:snapshot:bob:recipes";

beforeEach(() => {
  vi.useFakeTimers();
  mocks.userId = "alice";
  mocks.connected = true;
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  localStorage.clear();
});

it("shows the last live data as a read-only fallback only while disconnected", () => {
  localStorage.setItem(aliceKey, JSON.stringify(["older recipe"]));
  const { result, rerender } = renderHook(
    ({ live }: { live?: string[] }) => useOfflineSnapshot("recipes", live),
    { initialProps: {} },
  );
  expect(result.current).toEqual({ data: undefined, offline: false, disconnected: false });

  const live = ["latest recipe"];
  rerender({ live });
  expect(localStorage.getItem(aliceKey)).toBe(JSON.stringify(live));

  mocks.connected = false;
  act(() => vi.advanceTimersByTime(2000));
  expect(result.current).toEqual({ data: live, offline: false, disconnected: true });

  rerender({});
  expect(result.current).toEqual({ data: live, offline: true, disconnected: true });
  expect(localStorage.getItem(aliceKey)).toBe(JSON.stringify(live));

  mocks.connected = true;
  act(() => vi.advanceTimersByTime(2000));
  expect(result.current).toEqual({ data: undefined, offline: false, disconnected: false });
});

it("reads and writes snapshots for the active user and exposes no snapshot on sign-out", () => {
  localStorage.setItem(aliceKey, JSON.stringify(["Alice's recipe"]));
  localStorage.setItem(bobKey, JSON.stringify(["Bob's recipe"]));
  mocks.connected = false;
  const { result, rerender } = renderHook(
    ({ live }: { live?: string[] }) => useOfflineSnapshot("recipes", live),
    { initialProps: {} },
  );
  expect(result.current.data).toEqual(["Alice's recipe"]);

  mocks.userId = "bob";
  rerender({});
  expect(result.current.data).toEqual(["Bob's recipe"]);
  rerender({ live: ["Bob's new recipe"] });
  expect(localStorage.getItem(bobKey)).toBe(JSON.stringify(["Bob's new recipe"]));
  expect(localStorage.getItem(aliceKey)).toBe(JSON.stringify(["Alice's recipe"]));

  mocks.userId = null;
  rerender({});
  expect(result.current.data).toBeUndefined();
  rerender({ live: ["Signed-out data"] });
  expect(localStorage.length).toBe(2);
  expect(localStorage.getItem(aliceKey)).toBe(JSON.stringify(["Alice's recipe"]));
  expect(localStorage.getItem(bobKey)).toBe(JSON.stringify(["Bob's new recipe"]));
});
